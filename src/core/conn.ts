// 内置核心的连接和账号：启动、接管官方、激活、断开、切换、换地址，都在主窗口里做。
// 该重试还是停下由 conn-state.ts 判断，这里照着做；界面在 components/Core*.tsx。
// 激活码只放在下面的 key 变量里，随 core_prepare 交给核心，上线或被拒后就丢掉，不进设置、不进日志。
import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { control, isCoreMode, isEmbedded, transport } from "../bridge";
import { ask, choose, tell } from "../components/ui";
import { loadOwnMcp, mcpForKernel, coreMcp, prepareMcp } from "../mcp";
import { LOST_WHY, onEndpoint, onStatus, type ConnRec } from "./conn-state";
import { importFromOfficial, officialInfo, openOfficial, quitOfficial } from "./import";
import { altOf, isCardKey, parseKey } from "./invite";
import { PRIVACY_VERSION } from "./privacy-text";
import { readCorePrefs, writeCorePrefs } from "./transport";
import { hasDesktop } from "../paths";

/** 内置核心只有主窗口能管连接 */
export const ownsCore = isCoreMode && isEmbedded;
/** 设置或当前账号变了，store.ts 据此重新载入 */
export const PREFS_EVENT = "c2desk-core-prefs";

export interface KeyForm {
  kind: "first" | "add";
  code: string;
  why: string;
}
interface Conn {
  /** 正在做的事，空的表示可以操作 */
  busy: string;
  /** 停着或一直重试的原因 */
  why: string;
  /** 核心开着（在线，或者在重试） */
  running: boolean;
  /** 官方 C2 Cloud 开着，占着同一个设备身份 */
  official: boolean;
  /** 要先同意隐私条款 */
  privacy: boolean;
  key: KeyForm | null;
  phone: { svg: string; url: string; until: string } | null;
  /** 刚换的登录码，弹窗关掉就丢，不存 */
  loginCode: string | null;
  /** 打开设置里的连接那一页，界面处理完清掉 */
  openConn: boolean;
}
export const useConn = create<Conn>(() => ({
  busy: "",
  why: "",
  running: false,
  official: false,
  privacy: false,
  key: null,
  phone: null,
  loginCode: null,
  openConn: false,
}));
const set = useConn.setState,
  get = useConn.getState;

type Obj = Record<string, any>;
const prefs = (): Obj => readCorePrefs() || {};
const conns = (): ConnRec[] => (Array.isArray(prefs().connections) ? prefs().connections : []);
export const activeConn = (): ConnRec | undefined => conns().find((c) => c.id === prefs().active);
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function save(patch: Obj) {
  await writeCorePrefs(patch);
  window.dispatchEvent(new Event(PREFS_EVENT));
}
// Serialize every connection-list read/modify/write, including add/remove operations.
let connWrites: Promise<unknown> = Promise.resolve();
function changeConnPrefs(fn: (current: Obj) => Obj) {
  const write = connWrites.then(() => save(fn(prefs())));
  connWrites = write.catch(() => {});
  return write;
}
const changeConns = (fn: (current: ConnRec[]) => ConnRec[], extra?: (current: Obj, next: ConnRec[]) => Obj) =>
  changeConnPrefs((current) => {
    const next = fn(Array.isArray(current.connections) ? current.connections : []);
    return { connections: next, ...(extra?.(current, next) || {}) };
  });
/** 改一条连接；值是 undefined 的键删掉 */
const patchConn = (id: string, patch: Partial<ConnRec>) =>
  changeConns((current) => current.map((c) => (c.id === id ? JSON.parse(JSON.stringify({ ...c, ...patch })) : c)));

let key: { conn: string; code: string } | null = null;
let proxyFails = 0;
/** 正在停下或换连接：旧连接还会再报几次同样的错，不重复处理 */
let turning = false;
/** 这次打开后问过 account 没有（模型版本号在里面） */
let askedAccount = false;

// ---- 一次只做一件 ----
let chain: Promise<unknown> = Promise.resolve();
function job<T>(label: string, fn: () => Promise<T>): Promise<T | undefined> {
  const run = chain.then(async () => {
    set({ busy: label });
    try {
      return await fn();
    } catch (e) {
      set({ why: msg(e) });
      return undefined;
    } finally {
      set({ busy: "" });
    }
  });
  chain = run;
  return run;
}

// ---- 开和停 ----
async function pushLocal(background = false) {
  const p = prefs();
  await invoke("set_keep_running", { on: !!p.keepRunning });
  await invoke("set_hooks", { on: !!p.hooks });
  await invoke("set_desktop", { on: hasDesktop() && p.desktop !== false });
  await loadOwnMcp().catch((e) => {
    void tell({ title: "MCP 设置未载入", body: msg(e) });
  });
  const list = coreMcp();
  await prepareMcp(list).catch((e) => console.warn("[core] MCP 脚本", e));
  await invoke("set_mcp", { servers: mcpForKernel(list), background }).catch((e) => console.warn("[core] set_mcp", e));
}

async function halt() {
  // 连接任务退出时出了错，stop 会报错，但连接确实已经停了
  try {
    await invoke("stop");
  } finally {
    proxyFails = 0;
    set({ running: false });
  }
}

async function launch() {
  const p = prefs(),
    c = activeConn();
  if (!c) {
    askKey("first");
    return;
  }
  const code = key?.conn === c.id ? key.code : null;
  if (!code && (c.needInvite || !c.joined)) {
    askKey("first", c.needInvite && c.joined ? LOST_WHY : "");
    return;
  }
  if (get().running) await halt();
  await invoke("core_prepare", {
    connection: {
      url: c.url,
      pin: c.pin || "",
      root: c.root || "",
      profile: c.profile || "",
      alt: altOf(c) || null,
      proxy: p.proxy || null,
      wait: Number(p.wait) || 15,
      folders: p.folders || [],
      consent: p.consent || "skip",
      net: p.net !== false,
      denyAsk: !!p.denyAsk,
      writesInFolder: !!p.writesInFolder,
      invite: code,
    },
  });
  if (code && isCardKey(code)) await invoke("set_member_name", { name: (c.joinName || "").slice(0, 40) });
  // 从现在起试新地址；旧地址留到新地址成功一次
  if (c.prevUrl && c.newFails === undefined) await patchConn(c.id, { newFails: 0 });
  proxyFails = 0;
  set({ why: "", official: false, running: true });
  try {
    await invoke("start");
  } catch (e) {
    set({ running: false });
    throw e;
  }
  if (!p.connected) await save({ connected: true });
}

const pairing = () => set({ busy: "请在 C2 Cloud 的窗口里点「允许」，让 Urd 读取设置（2 分钟内）…" });

/** 官方开着就先问；同意后（first：先导入设置）等它真的退出。返回 false 表示不接管。 */
async function takeOver(sure: boolean, first = !conns().length): Promise<boolean> {
  if (!(await officialInfo()).running) {
    set({ official: false });
    return true;
  }
  set({ official: true });
  if (
    !sure &&
    !(await ask({
      title: "退出官方 C2 Cloud，由 Urd 接管？",
      body:
        (first ? "会先把官方里的账号、权限、文件夹、MCP、定时任务等设置导入过来，再让它退出。\n" : "") +
        "官方和 Urd 共用这台电脑的登录，接管后由 Urd 连接，官方里正在运行的命令会中断。",
      ok: first ? "导入并接管" : "接管",
      cancel: "先不接管",
    }))
  )
    return false;
  if (first) {
    set({ busy: "正在导入官方的设置…" });
    await importFromOfficial(5000, pairing);
    await pushLocal();
  }
  set({ busy: "正在等官方 C2 Cloud 退出…" });
  await quitOfficial();
  set({ official: false });
  window.dispatchEvent(new Event(PREFS_EVENT));
  if (first) importedNote();
  return true;
}

const importedNote = () =>
  void tell({
    title: "官方里的设置已导入",
    body: "以后的改动存在 Urd 里，不会写回官方 C2 Cloud。\n\n要卸载官方程序的话，Windows 的卸载界面里千万别勾「删除应用数据」：登录身份和存在本机的对话是两边共用的，删了就没了。",
    ok: "知道了",
  });

/** 用户点的连接。sure：按钮上已经写明会接管，不再问一遍 */
export const connect = (sure = false) =>
  job("正在连接…", async () => {
    if (!conns().length && !(await officialInfo()).running) {
      await firstTime();
      return;
    }
    if (await takeOver(sure)) await launch();
  });

export const disconnect = () =>
  job("正在断开…", async () => {
    await halt();
    key = null;
    set({ why: "" });
    await save({ connected: false });
  });

// ---- 激活码 ----
export function askKey(kind: KeyForm["kind"], why = "", code = "") {
  set({ key: { kind, why, code } });
}
export const closeKey = () => set({ key: null });

/** 交激活码。返回 { field, text } 是没通过检查，照着提示改；null 是已经在连了。 */
export function submitKey(
  kind: KeyForm["kind"],
  text: string,
  name: string,
): { field: "code" | "name"; text: string } | null {
  const v = parseKey(text),
    who = name.trim();
  if (!v) return { field: "code", text: "这不像激活码或加入码，请核对邮件里的那一串。" };
  if (v.card && !who) return { field: "name", text: "用 16 位激活码入住，要填上你的名字。" };
  const server = { url: v.u, pin: v.p, alt: v.a || undefined, ...(v.card ? { joinName: who } : {}) };
  set({ key: null });
  void job("正在激活…", async () => {
    const cur = activeConn();
    if (!(await takeOver(false, false))) return;
    if (kind === "add" && cur) {
      const at = Date.now(),
        id = `c${at}`;
      if (get().running) await halt();
      key = { conn: id, code: v.c };
      await changeConns(
        (current) =>
          current.concat({
            id,
            name: who || `账号 ${current.length + 1}`,
            ...server,
            root: cur.root || "",
            profile: `p${at}`,
            from: cur.id,
          }),
        () => ({ active: id }),
      );
    } else if (cur) {
      // 新码用新身份登记：账号换过电脑的话，这台的旧身份已被停用，带什么码都登记不回来。
      // 旧的留在 prevProfile，新身份被拒就换回去（对照官方 b389cc6 apps/desktop/ui/app.js:3340）
      key = { conn: cur.id, code: v.c };
      await patchConn(cur.id, {
        ...server,
        prevUrl: undefined,
        prevPin: undefined,
        newFails: undefined,
        profile: `p${Date.now()}`,
        prevProfile: cur.prevProfile ?? cur.profile ?? "",
      });
    } else {
      // 装过官方、又没导入它的账号：另起一个身份，不碰官方在用的那个
      const profile = (await officialInfo()).found ? `p${Date.now()}` : "";
      key = { conn: "c1", code: v.c };
      await changeConns(
        () => [{ id: "c1", name: who || "C2 Cloud", ...server, root: "", profile }],
        () => ({ active: "c1" }),
      );
    }
    await launch();
  });
  return null;
}

// ---- 账号 ----
export const switchTo = (id: string) =>
  job("正在切换账号…", async () => {
    if (id === prefs().active || !conns().some((c) => c.id === id)) return;
    if (!(await takeOver(false))) return;
    if (get().running) await halt();
    key = null;
    await save({ active: id });
    await launch();
  });

/** 只从这台电脑的列表里去掉，服务器上的账号和本机存的对话都不动 */
export const removeAccount = (id: string) =>
  job("正在删除账号…", async () => {
    const active = id === prefs().active,
      was = get().running;
    if (conns().filter((c) => c.id !== id).length === 0) return;
    if (active && was) await halt();
    await changeConns(
      (current) => {
        return current.filter((c) => c.id !== id);
      },
      (current, rest) => (current.active === id ? { active: rest[0]?.id || "" } : {}),
    );
    if (active && was) await launch();
  });

// ---- 连接设置 ----
/** 改代理或等待时间。正连着就用新的重连 */
export const saveLink = (o: { proxy?: string; wait?: number; autoConnect?: boolean }) =>
  job("正在保存…", async () => {
    const patch: Obj = { ...o };
    if (o.proxy !== undefined) patch.proxy = (await invoke<string>("core_proxy", { proxy: o.proxy.trim() })) || null;
    await save(patch);
    if (o.autoConnect === undefined && get().running) {
      await halt();
      await launch();
    }
  });

/** 手机上打开：服务器回 mobile_pair 事件，里面是二维码 */
export const pairPhone = () => control({ t: "mobile_pair" });

/** 旧登录码可能漏了：服务器发一个新的（login_code 事件），旧的立刻作废，这台电脑保持登录（官方 0.1.51） */
export async function newLoginCode() {
  if (
    !(await ask({
      title: "换一个新的登录码？",
      body: "旧码马上作废，谁拿着都登不了。这台电脑保持登录。",
      ok: "换新码",
    }))
  )
    return;
  await control({ t: "login_code_new" });
}

// ---- 核心来的消息 ----
async function act(step: ReturnType<typeof onStatus>, c: ConnRec) {
  turning = true;
  const landing = await job(step.act === "stop" ? "正在断开…" : "正在重新连接…", async () => {
    if (prefs().active !== c.id) return undefined;
    await halt();
    if (step.forget) key = null;
    let expected = c.id;
    if (step.act === "drop") {
      await changeConns(
        (list) => list.filter((x) => x.id !== c.id),
        (_current, rest) => {
          expected = c.from && rest.some((x) => x.id === c.from) ? c.from : rest[0]?.id || "";
          return { active: expected };
        },
      );
      await launch();
    } else {
      if (step.patch) await patchConn(c.id, step.patch);
      if (step.invite) key = { conn: c.id, code: step.invite.c };
      if (step.act === "again") await launch();
      else if (!step.back) await save({ connected: false }); // 下次打开不自动连，等用户处理
    }
    return expected;
  });
  turning = false;
  if (!landing || prefs().active !== landing) return;
  if (step.why && (step.act !== "again" || get().running)) set({ why: step.why });
  if (step.open === "key") askKey("first", step.why || "");
  if (step.open === "conn") set({ openConn: true });
  if (step.tell)
    void tell({ title: step.act === "drop" ? "没能添加账号" : "已停止连接", body: step.tell, ok: "知道了" });
  if (step.back) {
    const ok = await ask({
      title: "换到另一台电脑上用了",
      body: "这个账号现在在你的另一台电脑上用着。这台已断开连接，仍保持登录。想回到这台用，点下面的按钮，那台也一样保持登录。",
      ok: "在这台电脑继续",
      cancel: "先不用",
    });
    if (ok && !get().running && prefs().active === landing) await connect();
  }
}

async function status(raw: string) {
  const c = activeConn(),
    state = raw.split("|")[0];
  if (state === "stopped") {
    const why = raw.slice("stopped|".length);
    set({ running: false, ...(why ? { why } : {}) });
    return;
  }
  if (!c || (turning && state === "error")) return;
  if (state === "online") set({ running: true, official: false });
  const step = onStatus(raw, c, proxyFails, key?.conn === c.id && !!key.code);
  proxyFails = step.proxyFails;
  if (step.act) {
    await act(step, c);
    return;
  }
  if (step.why !== undefined) set({ why: step.why });
  if (step.forget) key = null;
  if (step.patch && Object.keys(step.patch).length) await patchConn(c.id, step.patch);
  if (state !== "online") return;
  // Claude 登录还剩几天（一天一次），模型是哪一版（每次打开问一次，服务器可能换了 Claude Code）；订阅和工单由主窗口的 store 订阅查询。
  const day = new Date().toDateString();
  if (!askedAccount || !c.joined || localStorage.getItem("c2desk-login-day") !== day) {
    askedAccount = true;
    localStorage.setItem("c2desk-login-day", day);
    control({ t: "account_get" }).catch(() => {});
  }
}

function listen() {
  transport.on("c2ly-status", (p) => void status(String(p || "")));
  transport.on("c2ly-endpoint", (v: any) => {
    const c = activeConn(),
      patch = c && onEndpoint(v || {}, c);
    if (c && patch) void patchConn(c.id, patch);
  });
  transport.on("c2ly-member", (v: any) => {
    const c = activeConn();
    if (c && v?.name && v.name !== c.name) void patchConn(c.id, { name: String(v.name) });
  });
  transport.on("c2ly-usage", (v: any) => {
    const { me, active } = prefs();
    if (active && v?.me && me?.[active] !== v.me) void save({ me: { ...me, [active]: String(v.me) } });
  });
  transport.on("c2ly-official", () => set({ official: true, running: false, why: "" }));
  transport.on("c2ly-chat", (v: any) => {
    if (v?.t !== "event") return;
    if (v.kind === "login_code") {
      let p: any = {};
      try {
        p = JSON.parse(v.text);
      } catch {
        return;
      }
      if (p.code) set({ loginCode: String(p.code) });
      return;
    }
    if (v.kind !== "mobile_pair") return;
    let p: any = {};
    try {
      p = JSON.parse(v.text);
    } catch {
      return;
    }
    const until = p.expires_at
      ? new Date(p.expires_at * 1000).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })
      : "";
    set({ phone: { svg: String(p.svg || ""), url: String(p.url || ""), until } });
  });
  // 官方自己退出后，把「官方占着」去掉
  setInterval(() => {
    if (get().official && !get().busy)
      officialInfo()
        .then((k) => {
          if (!k.running) set({ official: false });
        })
        .catch(() => {});
  }, 5000);
}

// ---- 启动 ----
let agree: (() => void) | null = null;
export async function agreePrivacy() {
  await writeCorePrefs({ privacy: PRIVACY_VERSION, privacyAt: new Date().toISOString() });
  set({ privacy: false });
  agree?.();
}

/** 还没有任何账号，官方也没在跑 */
async function firstTime() {
  const code = (await invoke<string | null>("installer_code").catch(() => null)) || "";
  const k = await officialInfo();
  if (k.found && !code) {
    const what = await choose({
      title: "这台电脑上用过官方 C2 Cloud",
      body: "可以打开它，把账号和设置导入过来，不用重新激活；导入后它会退出，由 Urd 连接。",
      ok: "打开官方并导入",
      extra: "输入激活码",
      cancel: "以后再说",
    });
    if (what === "cancel") return;
    if (what === "ok") {
      await bringIn();
      return;
    }
  }
  askKey("first", "", code);
}

/** 打开官方（已经开着就不动它）→ 导入 → 让它退出 → 连接 */
async function bringIn() {
  if (!(await officialInfo()).running) {
    set({ busy: "正在打开官方 C2 Cloud…" });
    await openOfficial();
  }
  set({ busy: "正在导入官方的设置…" });
  await importFromOfficial(60_000, pairing);
  await pushLocal();
  await takeOver(true, false);
  importedNote();
  await launch();
}
export const importNow = () => job("正在导入官方的设置…", bringIn);

/** 主窗口启动时调一次。agreed：同意隐私条款之后才能做的联网的事（查更新）。 */
export async function initCore(agreed: () => void) {
  listen(); // 刷新窗口时，快照里的状态在 ready 之后马上就来
  await new Promise<void>((resolve) => {
    const off = transport.onConn((s) => {
      if (s === "ready") {
        resolve();
        setTimeout(() => off());
      }
    });
  });
  if (prefs().privacy !== PRIVACY_VERSION) {
    set({ privacy: true });
    await new Promise<void>((resolve) => {
      agree = resolve;
    });
  }
  agreed();
  const running = await invoke<boolean>("is_running");
  set({ running });
  if (running) return; // 只是刷新了窗口
  // 上次添加账号没走完（激活码只在内存里，已经没了）：去掉它，回到原来的账号
  const left = conns().filter((c) => c.from !== undefined && !c.joined);
  if (left.length) {
    const cur = activeConn();
    await changeConns(
      (current) => current.filter((c) => !left.some((x) => x.id === c.id)),
      (current, rest) => ({
        active: rest.some((c) => c.id === current.active)
          ? current.active
          : rest.find((c) => c.id === cur?.from)?.id || rest[0]?.id || "",
      }),
    );
  }
  // 上次重新激活没走完：码已经没了，新身份登记不上，换回原来的身份
  for (const c of conns().filter((x) => x.prevProfile !== undefined))
    await patchConn(c.id, { profile: c.prevProfile, prevProfile: undefined });
  // 登录 shell 的 PATH 可能尚未就绪，不让 MCP 卡住连接和发送。
  await pushLocal(true);
  const p = prefs(),
    c = activeConn();
  if (!conns().length) {
    await connect();
    return;
  }
  if (!c?.joined || (p.connected && p.autoConnect !== false)) await connect();
  else if (c.needInvite) set({ why: LOST_WHY });
}
