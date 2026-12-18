#!/usr/bin/env node
// C2 预览 MCP（c2-preview）：通过 stdio 与 C2 / Claude Code 通信，通过 127.0.0.1 WebSocket + 一次性口令连到 C2 界面。
// 零外部依赖（RFC 6455 WebSocket 服务端：强制客户端掩码、限制单帧与分片累计总长 16 MiB、限制并发、断连立即拒绝挂起请求）。
// 工具：只读的 preview_tabs、preview_console、preview_snapshot、preview_text；
// 动作（自用放宽 12-01）：preview_click、preview_fill、preview_eval，经页面里的桥接脚本执行。
// 多实例发现文件：在 preview-bus.json 里维护活跃实例列表，退出时只移除自己并保留仍在运行的旧实例。
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

// 脚本在 <数据目录>/c2-preview-mcp/ 里
const DATA_DIR = process.env.C2_REFRESH_DIR || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BUS_FILE = path.join(DATA_DIR, "preview-bus.json");
const TOKEN = crypto.randomBytes(24).toString("hex");
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_MSG_BYTES = 16 * 1024 * 1024;
const MAX_FRAGS = 1024;
const MAX_INFLIGHT = 16;

const READONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const ACTION_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};

const TOOLS = [
  {
    name: "preview_tabs",
    description:
      "列出 C2 预览面板里当前打开的所有本机预览标签（地址、标题、所属项目、桥接状态、对应开发服务器状态）。只读。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: READONLY_ANNOTATIONS,
  },
  {
    name: "preview_console",
    description:
      "读取某个预览标签最近的控制台报错和警告（最多 200 条，含时间和来源行）、未捕获异常、加载失败的请求。只读。",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "string", description: "预览标签 ID（从 preview_tabs 获取；省略时优先取当前项目激活标签）" },
        limit: { type: "number", description: "最多返回条数（1–200，默认 100）" },
      },
      additionalProperties: false,
    },
    annotations: READONLY_ANNOTATIONS,
  },
  {
    name: "preview_snapshot",
    description:
      "截取某个预览标签的 PNG 画面（宽度上限 1600 px），可选通过 CSS 选择器只截某个元素；元素不在视口里会先把页面滚过去。不切换 C2 的预览标签；预览被 C2 弹窗遮挡时会报错。",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "string", description: "预览标签 ID（省略时优先取当前项目激活标签）" },
        selector: { type: "string", description: "可选 CSS 选择器，只截取该元素所在区域（需页面已注入桥接脚本）" },
        maxWidth: { type: "number", description: "截图最大像素宽度（默认 1600，上限 1600）" },
      },
      additionalProperties: false,
    },
    annotations: READONLY_ANNOTATIONS,
  },
  {
    name: "preview_text",
    description: "读取某个预览标签的页面可见文字和标题（h1–h6）结构，带长度上限。只读。",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "string", description: "预览标签 ID（省略时优先取当前项目激活标签）" },
        maxChars: { type: "number", description: "正文字符上限（默认 12000，上限 40000）" },
      },
      additionalProperties: false,
    },
    annotations: READONLY_ANNOTATIONS,
  },
  {
    name: "preview_click",
    description:
      "在预览页里点击一个元素（按 CSS 选择器找第一个；不在视口里会先滚过去，依次发 pointer/mouse 事件和 click）。返回被点元素的描述和当前地址。需要页面已注入桥接脚本。",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "string", description: "预览标签 ID（省略时优先取当前项目激活标签）" },
        selector: { type: "string", description: "CSS 选择器" },
      },
      required: ["selector"],
      additionalProperties: false,
    },
    annotations: ACTION_ANNOTATIONS,
  },
  {
    name: "preview_fill",
    description:
      "在预览页里填写输入框 / 文本域 / 下拉框（可按选项文字选）/ 勾选框 / contenteditable，并触发 input 和 change（React、Vue 受控组件也认）。submit=true 时接着提交所在表单。需要页面已注入桥接脚本。",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "string", description: "预览标签 ID（省略时优先取当前项目激活标签）" },
        selector: { type: "string", description: "CSS 选择器" },
        value: { type: ["string", "number", "boolean"], description: "要填的值；勾选框用 true / false" },
        submit: { type: "boolean", description: "填完后提交所在表单（没有表单时发 Enter）" },
      },
      required: ["selector", "value"],
      additionalProperties: false,
    },
    annotations: ACTION_ANNOTATIONS,
  },
  {
    name: "preview_eval",
    description:
      "在预览页里执行一段 JavaScript 并返回结果。可以写表达式（如 document.title），也可以写多条语句并用 return 返回；支持 await。结果转成字符串（对象用 JSON）。需要页面已注入桥接脚本。",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "string", description: "预览标签 ID（省略时优先取当前项目激活标签）" },
        code: { type: "string", description: "要执行的 JavaScript" },
        timeoutMs: { type: "number", description: "超时（默认 10000，上限 60000）" },
        maxChars: { type: "number", description: "结果字符上限（默认 20000，上限 100000）" },
      },
      required: ["code"],
      additionalProperties: false,
    },
    annotations: ACTION_ANNOTATIONS,
  },
];

const ALLOWED_TOOLS = new Set(TOOLS.map((t) => t.name));

// ---------------------------------------------------------------------------
// 加固 RFC 6455 WebSocket 服务端（只听 127.0.0.1，强校验掩码、分片总长与协议帧）
// ---------------------------------------------------------------------------

function wsEncode(opcode, payloadBuf) {
  const len = payloadBuf.length;
  let head;
  if (len < 126) {
    head = Buffer.from([0x80 | opcode, len]);
  } else if (len < 65536) {
    head = Buffer.alloc(4);
    head[0] = 0x80 | opcode;
    head[1] = 126;
    head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = 0x80 | opcode;
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([head, payloadBuf]);
}

function closeFrame(code) {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(code, 0);
  return wsEncode(0x8, b);
}

class WsClient {
  constructor(socket, gen, onMessage, onClose) {
    this.socket = socket;
    this.gen = gen;
    this.onMessage = onMessage;
    this.onClose = onClose;
    this.buf = Buffer.alloc(0);
    this.closed = false;
    this.fragOp = 0;
    this.fragParts = [];
    this.fragBytes = 0;
    socket.on("data", (chunk) => this._onData(chunk));
    socket.on("close", () => this._close());
    socket.on("error", () => this._close());
  }
  sendText(str) {
    if (this.closed) return;
    try {
      this.socket.write(wsEncode(0x1, Buffer.from(str, "utf8")));
    } catch {
      this._close();
    }
  }
  close(code = 1000) {
    if (this.closed) return;
    try {
      this.socket.write(closeFrame(code));
    } catch {
      /* */
    }
    try {
      this.socket.end();
    } catch {
      /* */
    }
    this._close();
  }
  _close() {
    if (this.closed) return;
    this.closed = true;
    this.fragParts = [];
    this.fragBytes = 0;
    this.buf = Buffer.alloc(0);
    this.onClose(this.gen);
  }
  _onData(chunk) {
    if (this.closed) return;
    if (this.buf.length + chunk.length > MAX_MSG_BYTES + 1024) {
      this.close(1009);
      return;
    }
    this.buf = Buffer.concat([this.buf, chunk]);
    while (this.buf.length >= 2) {
      const b0 = this.buf[0];
      const b1 = this.buf[1];
      const rsv = b0 & 0x70;
      const fin = (b0 & 0x80) !== 0;
      const op = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      // RFC 6455 §5.1/§5.2：客户端帧必须带掩码，RSV 必须为 0
      if (!masked || rsv !== 0) {
        this.close(1002);
        return;
      }
      const isCtrl = (op & 0x08) !== 0;
      if (isCtrl && (!fin || op > 0x0a)) {
        this.close(1002);
        return;
      }
      if (!isCtrl && op !== 0x0 && op !== 0x1 && op !== 0x2) {
        this.close(1002);
        return;
      }

      let len = b1 & 0x7f;
      let off = 2;
      if (isCtrl && len > 125) {
        this.close(1002);
        return;
      }
      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) return;
        const big = this.buf.readBigUInt64BE(2);
        if (big > BigInt(MAX_MSG_BYTES)) {
          this.close(1009);
          return;
        }
        len = Number(big);
        off = 10;
      }
      if (len > MAX_MSG_BYTES) {
        this.close(1009);
        return;
      }
      if (this.buf.length < off + 4 + len) return;
      const mask = this.buf.subarray(off, off + 4);
      const payload = Buffer.from(this.buf.subarray(off + 4, off + 4 + len));
      this.buf = this.buf.subarray(off + 4 + len);
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];

      if (op === 0x8) {
        this.close(1000);
        return;
      }
      if (op === 0x9) {
        try {
          this.socket.write(wsEncode(0xa, payload));
        } catch {
          /* */
        }
        continue;
      }
      if (op === 0xa) continue;
      if (op === 0x0) {
        if (!this.fragOp) {
          this.close(1002);
          return;
        }
        this.fragBytes += payload.length;
        if (this.fragBytes > MAX_MSG_BYTES || this.fragParts.length >= MAX_FRAGS) {
          this.close(1009);
          return;
        }
        this.fragParts.push(payload);
        if (fin) {
          const full = Buffer.concat(this.fragParts);
          const fop = this.fragOp;
          this.fragParts = [];
          this.fragBytes = 0;
          this.fragOp = 0;
          if (fop === 0x1) this.onMessage(this.gen, full.toString("utf8"));
        }
      } else if (op === 0x1 || op === 0x2) {
        if (this.fragOp) {
          this.close(1002);
          return;
        }
        if (fin) {
          if (op === 0x1) this.onMessage(this.gen, payload.toString("utf8"));
        } else {
          this.fragOp = op;
          this.fragParts = [payload];
          this.fragBytes = payload.length;
        }
      }
    }
  }
}

let activeClient = null;
let connGen = 0;
const pendingBus = new Map();
let busSeq = 0;

function rejectPendingForGen(gen, reason) {
  for (const [id, p] of pendingBus.entries()) {
    if (p.gen !== gen) continue;
    pendingBus.delete(id);
    clearTimeout(p.timer);
    p.reject(new Error(reason));
  }
}

function onBusMessage(gen, raw) {
  if (!activeClient || activeClient.gen !== gen) return;
  let msg;
  try {
    msg = JSON.parse(raw);
  } catch {
    return;
  }
  if (!msg || typeof msg.id !== "string") return;
  const p = pendingBus.get(msg.id);
  if (!p || p.gen !== gen) return;
  pendingBus.delete(msg.id);
  clearTimeout(p.timer);
  if (msg.ok) p.resolve(msg.result);
  else p.reject(new Error(msg.error || "预览界面返回错误"));
}

function callUi(op, args, timeoutMs = 15000) {
  if (!activeClient || activeClient.closed) {
    return Promise.reject(new Error("C2 预览界面当前未连接到 c2-preview，请确认 C2 主窗口已打开。"));
  }
  if (pendingBus.size >= MAX_INFLIGHT) {
    return Promise.reject(new Error("预览请求过多，请稍后重试。"));
  }
  const id = `r${++busSeq}`;
  const gen = activeClient.gen;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingBus.delete(id);
      reject(new Error(`读取预览超时（${op}）`));
    }, timeoutMs);
    pendingBus.set(id, { gen, resolve, reject, timer });
    activeClient.sendText(JSON.stringify({ id, op, args: args || {} }));
  });
}

const server = http.createServer((_req, res) => {
  res.writeHead(404);
  res.end();
});

server.on("upgrade", (req, socket) => {
  try {
    const u = new URL(req.url || "/", "http://127.0.0.1");
    const k = u.searchParams.get("token") || u.searchParams.get("k") || "";
    const key = req.headers["sec-websocket-key"];
    if (!key || k.length !== TOKEN.length || !crypto.timingSafeEqual(Buffer.from(k), Buffer.from(TOKEN))) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    if (activeClient && !activeClient.closed) {
      socket.write("HTTP/1.1 409 Conflict\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const accept = crypto
      .createHash("sha1")
      .update(key + WS_GUID)
      .digest("base64");
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\n" +
        "Upgrade: websocket\r\n" +
        "Connection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    const gen = ++connGen;
    const client = new WsClient(socket, gen, onBusMessage, (closedGen) => {
      if (activeClient && activeClient.gen === closedGen) activeClient = null;
      rejectPendingForGen(closedGen, "C2 预览界面连接已断开");
    });
    activeClient = client;
  } catch {
    socket.destroy();
  }
});

// ---- 多实例感知的 preview-bus.json：退出时只移走自己，保留仍在运行的旧实例 ----

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function readInstances() {
  try {
    const j = JSON.parse(fs.readFileSync(BUS_FILE, "utf8"));
    const list = Array.isArray(j?.instances)
      ? j.instances
      : j && typeof j.port === "number" && typeof j.token === "string"
        ? [j]
        : [];
    return list.filter((x) => x && typeof x.port === "number" && typeof x.token === "string" && pidAlive(x.pid));
  } catch {
    return [];
  }
}

function writeBusInstances(list) {
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  if (!list.length) {
    try {
      fs.unlinkSync(BUS_FILE);
    } catch {
      /* */
    }
    return;
  }
  const latest = list[list.length - 1];
  const payload = {
    port: latest.port,
    token: latest.token,
    pid: latest.pid,
    startedAt: latest.startedAt,
    instances: list,
  };
  const tmp = `${BUS_FILE}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(payload), { mode: 0o600 });
  fs.renameSync(tmp, BUS_FILE);
}

function registerSelf(port) {
  const others = readInstances().filter((x) => x.pid !== process.pid);
  others.push({ port, token: TOKEN, pid: process.pid, startedAt: Date.now() });
  writeBusInstances(others);
}

function cleanupSelf() {
  try {
    const remaining = readInstances().filter((x) => x.pid !== process.pid);
    writeBusInstances(remaining);
  } catch {
    /* */
  }
}

process.on("exit", cleanupSelf);
process.on("SIGTERM", () => {
  cleanupSelf();
  process.exit(0);
});
process.on("SIGINT", () => {
  cleanupSelf();
  process.exit(0);
});

// ---------------------------------------------------------------------------
// MCP JSON-RPC 2.0 over stdio
// ---------------------------------------------------------------------------

function sendRpc(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

async function handleToolCall(name, args) {
  if (!ALLOWED_TOOLS.has(name)) {
    return { isError: true, content: [{ type: "text", text: `未知的工具：${name}` }] };
  }
  try {
    const evalMs = name === "preview_eval" ? Math.min(Math.max(Number(args?.timeoutMs) || 10_000, 200), 60_000) : 0;
    const r = await callUi(name, args || {}, evalMs ? evalMs + 5000 : 15000);
    if (name === "preview_click" || name === "preview_fill" || name === "preview_eval") {
      if (r.error) return { isError: true, content: [{ type: "text", text: r.error }] };
      if (name === "preview_eval" && typeof r.result === "string") {
        const { result, ...meta } = r;
        return {
          content: [
            { type: "text", text: result },
            { type: "text", text: JSON.stringify(meta, null, 2) },
          ],
        };
      }
      return { content: [{ type: "text", text: JSON.stringify(r, null, 2) }] };
    }
    if (name === "preview_tabs" || name === "preview_console" || name === "preview_text") {
      return { content: [{ type: "text", text: JSON.stringify(r, null, 2) }] };
    }
    if (name === "preview_snapshot") {
      if (r.error) return { isError: true, content: [{ type: "text", text: r.error }] };
      const meta = {
        tab: r.tab,
        width: r.width,
        height: r.height,
        ...(r.selector ? { selector: r.selector } : {}),
        ...(r.note ? { note: r.note } : {}),
      };
      const content = [{ type: "text", text: JSON.stringify(meta, null, 2) }];
      if (r.png) content.push({ type: "image", data: r.png, mimeType: "image/png" });
      return { content };
    }
    return { isError: true, content: [{ type: "text", text: "不支持的操作" }] };
  } catch (e) {
    return { isError: true, content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }] };
  }
}

async function handleRpc(req) {
  if (!req || typeof req !== "object") return;
  const { id, method, params } = req;
  if (id === undefined || id === null) return;
  try {
    if (method === "initialize") {
      return sendRpc({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: params && typeof params.protocolVersion === "string" ? params.protocolVersion : "2024-11-05",
          serverInfo: { name: "c2-preview", version: "1.0.0" },
          capabilities: { tools: {} },
        },
      });
    }
    if (method === "ping") return sendRpc({ jsonrpc: "2.0", id, result: {} });
    if (method === "tools/list") return sendRpc({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
    if (method === "tools/call") {
      const name = params && typeof params.name === "string" ? params.name : "";
      const args = params && typeof params.arguments === "object" && params.arguments ? params.arguments : {};
      return sendRpc({ jsonrpc: "2.0", id, result: await handleToolCall(name, args) });
    }
    return sendRpc({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
  } catch (e) {
    return sendRpc({
      jsonrpc: "2.0",
      id,
      error: { code: -32603, message: e instanceof Error ? e.message : String(e) },
    });
  }
}

let inBuf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  inBuf += chunk;
  for (;;) {
    if (/^Content-Length:\s*(\d+)/i.test(inBuf)) {
      const sep = inBuf.indexOf("\r\n\r\n");
      if (sep < 0) break;
      const m = inBuf.slice(0, sep).match(/Content-Length:\s*(\d+)/i);
      const n = m ? Number(m[1]) : 0;
      const bodyStart = sep + 4;
      if (Buffer.byteLength(inBuf.slice(bodyStart), "utf8") < n) break;
      const raw = Buffer.from(inBuf.slice(bodyStart), "utf8").subarray(0, n).toString("utf8");
      inBuf = Buffer.from(inBuf.slice(bodyStart), "utf8").subarray(n).toString("utf8");
      try {
        void handleRpc(JSON.parse(raw));
      } catch {
        /* */
      }
      continue;
    }
    const nl = inBuf.indexOf("\n");
    if (nl < 0) break;
    const line = inBuf.slice(0, nl).trim();
    inBuf = inBuf.slice(nl + 1);
    if (!line) continue;
    try {
      void handleRpc(JSON.parse(line));
    } catch {
      /* */
    }
  }
});
process.stdin.on("end", () => {
  try {
    server.close();
  } catch {
    /* */
  }
  cleanupSelf();
  process.exit(0);
});

server.listen(0, "127.0.0.1", () => {
  const addr = server.address();
  if (addr && typeof addr === "object") registerSelf(addr.port);
});
