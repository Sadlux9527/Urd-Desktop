// 壳的冒烟测试：在 Tauri 壳里直接调原生能力（hello / fs / proc / pty / 终端模块 / 弹出窗口 / 截图），
// 结果写到数据目录 test/smoke.json。开法：C2DESK_START=tests/smoke/index.html pnpm tauri dev
import * as native from "../../src/native";
import { useC2 } from "../../src/store";
import { closeTerminal, initTerminals, mountTerminal, newTerminal, terminalDebug } from "../../src/terminal";
import { askPopoutPreview, dock, popOut } from "../../src/popout";
import { decode } from "../../src/popout-link";
import { IS_WIN, joinPath } from "../../src/paths";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { devServerSnapshot, initDevServers, loadLaunch, portOwner, startServer, stopServer } from "../../src/devserver";
import { activeTab, closePreview } from "../../src/preview";
import { runSelfCheck } from "../../src/selfcheck";
import { saveFile } from "../../src/file-save";
import { applyWorktreeInclude } from "../../src/worktree";
import { previewRestore, restoreToSnapshot, takeSnapshot } from "../../src/rewind";

const logEl = document.getElementById("log")!;
const log = (s: string) => {
  logEl.textContent += s + "\n";
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errStr = (e: unknown) => (e instanceof Error ? e.message : String(e));
async function until<T>(f: () => T | Promise<T>, ms: number, step = 60): Promise<T | null> {
  const end = performance.now() + ms;
  for (;;) {
    const v = await f();
    if (v) return v;
    if (performance.now() > end) return null;
    await sleep(step);
  }
}
const call = (op: string, a: Record<string, unknown>) => native.call<{ width: number; height: number }>(op, a);
const dec = (b64: string) => new TextDecoder().decode(native.b64ToBytes(b64));

/** 刷新页面前把已有结果和开发服务的信息存在这里，刷新后接着跑 */
const RESUME = "c2desk-smoke-resume";
interface Resume {
  R: Record<string, unknown>;
  dir: string;
  id: string;
  term: string;
  pid: number;
}
const resume: Resume | null = JSON.parse(sessionStorage.getItem(RESUME) || "null");
const DEV_PORT = 5987;
const R: Record<string, unknown> = resume?.R ?? {};
const step = async (name: string, f: () => Promise<unknown>) => {
  try {
    // 卡住的一步记成超时，后面的照跑
    R[name] = await Promise.race([
      f(),
      sleep(60_000).then(() => {
        throw new Error("60 秒没跑完");
      }),
    ]);
  } catch (e) {
    R[name] = { error: errStr(e) };
  }
  await native.writeData("test/smoke.json", JSON.stringify(R, null, 2)).catch(() => {}); // 每步都写，中途崩了也知道到哪了
  log(`${name}: ${JSON.stringify(R[name])}`);
};

(async () => {
  const h = await native.hello();
  const home = (await native.stat("~")).path;
  const tmp = IS_WIN ? `${home}/AppData/Local/Temp` : "/tmp";
  const work = `${tmp}/c2desk-smoke`;
  if (resume) {
    sessionStorage.removeItem(RESUME);
    await afterReload(resume);
    return;
  }

  await step("hello", async () => ({
    ok: !!h,
    version: h?.version,
    os: (h as any)?.os,
    nOps: h?.ops.length,
    win: h?.win,
  }));

  await step("fs", async () => {
    const w = await native.writeData("test/smoke-a.txt", "你好 smoke");
    const st = await native.stat(w.path);
    const txt = await native.readText(w.path);
    const abs = await native.call<{ path: string }>("fs.write", { path: `${work}/sub/x.txt`, text: "abs" });
    const ls = await native.call<{ entries: { name: string; type: string }[] }>("fs.list", { path: `${work}/sub` });
    const rm = await native.call("fs.remove", { path: work, recursive: true });
    const gone = await native.stat(`${work}/sub/x.txt`);
    return {
      wrote: w.length,
      st: st.exists && (st as any).type,
      same: txt === "你好 smoke",
      abs: abs.path,
      ls: ls.entries.map((e) => e.name),
      rm,
      gone: !gone.exists,
    };
  });

  await step("proc", async () => {
    const g = await native.runGit(["--version"]);
    const t0 = performance.now();
    // 超时要连子进程一起收掉：sh / cmd 下面再起一个睡 5 秒的
    const t = IS_WIN
      ? await native.runProc("cmd.exe", ["/d", "/c", "ping -n 6 127.0.0.1 & exit"], { timeoutMs: 300 })
      : await native.runProc("/bin/sh", ["-c", "/bin/sleep 5; exit"], { timeoutMs: 300 });
    const killMs = Math.round(performance.now() - t0);
    const stdin = IS_WIN
      ? await native.runGit(["hash-object", "--stdin"], { stdin: "管道" })
      : await native.runProc("/bin/cat", [], { stdin: "管道" });
    const cwd = IS_WIN
      ? await native.runProc("cmd.exe", ["/d", "/c", "cd"], { cwd: "~" })
      : await native.runProc("/bin/pwd", [], { cwd: "~" });
    return {
      git: g.stdout.trim(),
      timedOut: t.timedOut,
      killFast: killMs < 3000,
      stdin: stdin.stdout.trim(),
      cwdHome: cwd.stdout.trim().replace(/\\/g, "/") === home,
      node: await native.findNode(),
    };
  });

  await step("tree", async () => {
    const w = (rel: string, text: string) => native.call("fs.write", { path: `${work}/${rel}`, text });
    await w("a/b/c.txt", "c");
    await w("big.bin", "x".repeat(5000));
    await w(".git/huge", "x".repeat(9000));
    const u = await native.call<{ freeBytes: number; sizeBytes: number }>("fs.usage", { path: work, sizeOf: work });
    const l = await native.call<{ files: { path: string; size: number }[] }>("fs.large", {
      path: work,
      minBytes: 1000,
    });
    const c = await native.call<Record<string, unknown>>("fs.copyFiles", {
      from: work,
      to: `${work}/a`,
      files: ["big.bin", "b/none.txt"],
    });
    await native.call("fs.remove", { path: `${work}/a/b/c.txt` });
    const p = await native.call("fs.pruneDirs", { path: work, files: ["a/b/c.txt"] });
    const left = (await native.stat(`${work}/a/b`)).exists;
    await native.call("fs.remove", { path: work, recursive: true });
    return { free: u.freeBytes > 1e6, size: u.sizeBytes, large: l.files, copy: c, prune: p, emptyDirLeft: left };
  });

  // 快照、恢复、.worktreeinclude、文件窗格保存：都在一个临时 git 项目里跑
  await step("project", async () => {
    const root = `${work}/项目 一`,
      wt = `${work}/wt`;
    const w = (rel: string, text: string) => native.call("fs.write", { path: joinPath(root, rel), text });
    const rd = (rel: string) => native.readText(joinPath(root, rel)).catch(() => null);
    await w("a.txt", "一\n二\n");
    await w("crlf.txt", "1\r\n2\r\n");
    await w(".gitignore", ".env\n");
    await w(".env", "K=1");
    await w(".worktreeinclude", ".env\n");
    const init = await native.runGit(["init", "-q"], { cwd: root });
    await native.call("fs.write", { path: `${wt}/x.txt`, text: "x" });
    const inc = await applyWorktreeInclude(root, wt);
    const snap = await takeSnapshot(root, { session: "smoke" });
    await w("a.txt", "改了\n");
    await w("new/deep/n.txt", "新增");
    await native.call("fs.remove", { path: joinPath(root, "crlf.txt") });
    const pv = await previewRestore(root, snap.id);
    const rs = await restoreToSnapshot(root, snap.id);
    const out = {
      init: init.code,
      include: [inc.copied, inc.failed, inc.error],
      files: snap.fileCount,
      diffs: pv.diffs.map((d) => d.status + " " + d.path).sort(),
      restore: [rs.ok, rs.error, rs.removedCount],
      lf: (await rd("a.txt")) === "一\n二\n",
      crlf: (await rd("crlf.txt")) === "1\r\n2\r\n",
      newGone: !(await native.stat(joinPath(root, "new"))).exists,
      envKept: (await rd(".env")) === "K=1",
    };
    // macOS 上保存走内核的 run_shell，内核只认加进来的项目文件夹，临时目录会被拒，所以只在 Windows 上测
    if (IS_WIN)
      await saveFile(root, "a.txt", "保存\n", "", true).then(
        async () => Object.assign(out, { saved: (await rd("a.txt")) === "保存\n" }),
        (e) => Object.assign(out, { saved: errStr(e) }),
      );
    await native.call("fs.remove", { path: work, recursive: true });
    await native.call("fs.remove", { path: `snapshots/${snap.projectId}.git`, recursive: true });
    await native.call("fs.remove", { path: `snapshots/${snap.projectId}.meta.json` });
    return out;
  });

  await step("port", async () => {
    const o = await portOwner(5198); // pnpm tauri dev 的前端就在这个端口
    return { pid: !!o?.pid, cmd: !!o?.command, none: await portOwner(1) };
  });

  await step("pty", async () => {
    let out = "";
    let exited: unknown = null;
    const offD = native.on("pty.data", (ev: any) => {
      out += dec(ev.b64 ?? ev.data ?? "");
    });
    const offE = native.on("pty.exit", (ev: any) => {
      exited = ev;
    });
    const r = await native.call<{ id: number; pid: number }>("pty.open", {
      argv: IS_WIN
        ? [
            "powershell.exe",
            "-NoProfile",
            "-Command",
            '"PTY-$(40+2)"; "$($Host.UI.RawUI.WindowSize.Height) $($Host.UI.RawUI.WindowSize.Width)"; $x = Read-Host; "GOT-$x"; Start-Sleep 30',
          ]
        : ["/bin/sh", "-c", "echo PTY-$((40+2)); stty size; read x; echo GOT-$x; sleep 30"],
      rows: 30,
      cols: 100,
    });
    const echo = !!(await until(() => out.includes("PTY-42"), 15000));
    const size = !!(await until(() => out.includes("30 100"), 3000));
    await native.call("pty.write", { id: r.id, text: "abc\r" });
    const input = !!(await until(() => out.includes("GOT-abc"), 3000));
    await native.call("pty.resize", { id: r.id, rows: 40, cols: 120 });
    const list = await native.call<{ id: number }[]>("pty.list");
    const att = await native.call<any>("pty.attach", { id: r.id });
    await native.call("pty.kill", { id: r.id });
    const exit = !!(await until(() => exited, 5000));
    offD();
    offE();
    // 自己退出的也要收到事件和退出码
    const codes: Record<number, number> = {};
    const off = native.on("pty.exit", (ev) => {
      codes[ev.id] = ev.code;
    });
    const t0 = performance.now();
    const q = await native.call<{ id: number }>("pty.open", {
      argv: IS_WIN ? ["cmd.exe", "/d", "/c", "exit 7"] : ["/bin/sh", "-c", "exit 7"],
    });
    await until(() => q.id in codes, 8000);
    const selfExitMs = Math.round(performance.now() - t0);
    off();
    return {
      selfExit: codes[q.id] ?? null,
      selfExitMs,
      id: r.id,
      pid: r.pid,
      echo,
      size,
      input,
      listed: list.some((p) => p.id === r.id),
      replay: dec(att?.b64 ?? att?.replay ?? "").includes("PTY-42"),
      exit,
    };
  });

  await step("terminal", async () => {
    await initTerminals();
    const box = document.createElement("div");
    box.className = "box";
    document.getElementById("boxes")!.appendChild(box);
    const k = await newTerminal(home);
    const un = mountTerminal(k, box);
    const live = !!(await until(() => terminalDebug(k)?.status === "live", 8000));
    const t = terminalDebug(k)!.term!;
    t.input(IS_WIN ? "echo TERM-$(20+3)\r" : "echo TERM-$((20+3))\r", true);
    const screen = () => {
      const b = t.buffer.normal;
      let s = "";
      for (let i = 0; i < b.length; i++) s += (b.getLine(i)?.translateToString(true) ?? "") + "\n";
      return s;
    };
    const seen = !!(await until(() => screen().includes("TERM-23"), 10000));
    un();
    closeTerminal(k);
    return { live, seen };
  });

  // 自检：没有 xterm，直接读 PTY 的输出和退出码
  await step("selfcheck", async () => {
    const r = await runSelfCheck(home, {
      postToChat: false,
      session: null,
      defs: [
        {
          name: "t",
          command: 'node -e "console.log(6*7);process.exit(3)"',
          cwd: home,
          source: "launch.json",
          engine: undefined,
        } as never,
      ],
    });
    return r?.steps.map((s) => ({ ...s }));
  });

  await step("popout", async () => {
    const ready: number[] = [];
    const closed: number[] = [];
    native.on("win.message", (ev: any) => {
      const m = decode(ev.msg);
      if (m?.t === "ready") ready.push(ev.from);
    });
    native.on("win.closed", (ev: any) => {
      closed.push(ev.id);
    });
    useC2.setState({ current: null, folder: home, panelOpen: true, panelTab: "files", panelFile: null } as never);
    await Promise.all([popOut("files"), popOut("files")]);
    const snap = () =>
      JSON.parse(sessionStorage.getItem("c2-refresh-popouts") || "[]") as { id: number; tab: string }[];
    const id = snap().find((p) => p.tab === "files")?.id;
    const gotReady = !!(await until(() => id != null && ready.includes(id), 15000));
    const onlyOne = snap().filter((p) => p.tab === "files").length === 1;
    await sleep(800);
    let previewError = "";
    const previewPending =
      id == null
        ? Promise.resolve(null)
        : askPopoutPreview(id, "smoke-unanswered", {}).catch((e) => {
            previewError = errStr(e);
            return null;
          });
    dock("files");
    const gotClosed = !!(await until(() => id != null && closed.includes(id), 5000));
    await previewPending;
    return { id, gotReady, gotClosed, onlyOne, previewRejectedOnClose: /已关闭/.test(previewError) };
  });

  await step("snapshot", async () => {
    const s = await native.snapshot({ maxWidth: 800 });
    // 局部截图：放一块红的，按它的 CSS 位置截，四角和中间都得是红的（位置和 DPI 换算对了才会这样）
    const box = document.createElement("div");
    box.style.cssText = "position:fixed;left:41px;top:63px;width:120px;height:80px;background:#f00;z-index:99999";
    document.body.append(box);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    await sleep(100);
    const rect = { x: 41, y: 63, width: 120, height: 80 };
    const full = await native.snapshot({ rect });
    const small = await native.snapshot({ rect, maxWidth: 64 });
    box.remove();
    const red = async (p: string) => {
      const bmp = await createImageBitmap(new Blob([native.b64ToBytes(p) as BlobPart], { type: "image/png" }));
      const c = new OffscreenCanvas(bmp.width, bmp.height).getContext("2d")!;
      c.drawImage(bmp, 0, 0);
      const at = (x: number, y: number) => {
        const d = c.getImageData(x, y, 1, 1).data;
        return d[0] > 200 && d[1] < 80 && d[2] < 80;
      };
      const [x1, y1] = [bmp.width - 2, bmp.height - 2];
      return at(1, 1) && at(x1, 1) && at(1, y1) && at(x1, y1) && at(x1 >> 1, y1 >> 1);
    };
    return {
      w: s.width,
      h: s.height,
      bytes: s.bytes,
      png: s.png.startsWith("iVBOR"),
      dpr: devicePixelRatio,
      rect: [full.width, full.height, await red(full.png)],
      small: [small.width, small.height, await red(small.png)],
    };
  });

  // PDF / OCR：样件用 /tmp/c2doc/mk.swift 生成（text.pdf 两页有文字层，scan.pdf 是同一页的图片）
  const docDir = `${tmp}/c2doc`;
  await step("doc.ops", async () => {
    const root = document.baseURI.replace(/tests\/smoke\/.*$/, "");
    const get = async (p: string) => {
      const res = await fetch(root + "pdfjs/" + p);
      return (await res.arrayBuffer()).byteLength;
    };
    return {
      pdf: await native.has("doc.pdf"),
      render: await native.has("doc.render"),
      ocr: await native.has("doc.ocr"),
      cmap: await get("cmaps/UniGB-UCS2-H.bcmap").catch(errStr),
      font: await get("standard_fonts/FoxitDingbats.pfb").catch(errStr),
      wasm: await get("wasm/openjpeg.wasm").catch(errStr),
    };
  });
  await step("doc.pdf", async () => {
    const t0 = performance.now();
    const i = await native.pdfInfo(`${docDir}/text.pdf`, { text: true });
    return { n: i.pageCount, enc: i.encrypted, p1: i.pages[0], ms: Math.round(performance.now() - t0) };
  });
  await step("doc.pdf.scan", async () => {
    const i = await native.pdfInfo(`${docDir}/scan.pdf`, { text: true });
    return { n: i.pageCount, chars: i.pages.map((p) => p.chars) };
  });
  await step("doc.pdf.cmap", async () => {
    const i = await native.pdfInfo(`${docDir}/cmap.pdf`, { text: true });
    const r = await native.renderPage(`${docDir}/cmap.pdf`, 1, 1);
    return { text: i.pages[0].text, rendered: r.png.length > 1000 };
  });
  await step("doc.render", async () => {
    const r = await native.renderPage(`${docDir}/text.pdf`, 2, 1.5);
    const big = await call("doc.render", { path: `${docDir}/text.pdf`, page: 1, scale: 10 });
    return {
      page: r.page,
      pageCount: r.pageCount,
      w: r.width,
      h: r.height,
      png: r.png.startsWith("iVBOR"),
      bigW: big.width,
      bigH: big.height,
    };
  });
  await step("doc.render.bad", async () =>
    native.renderPage(`${docDir}/text.pdf`, 9).then(
      () => "no error?",
      (e) => errStr(e),
    ),
  );
  await step("doc.ocr.pdf", async () => {
    const o = await native.ocr(`${docDir}/scan.pdf`, 1);
    return {
      text: o.text,
      avg: +o.avgConfidence.toFixed(2),
      w: o.width,
      h: o.height,
      page: o.page,
      ms: o.ms,
      line0: o.lines[0],
    };
  });
  // 两页扫描件的第 2 页：字画在已知位置（tests/smoke/mk-scan2.swift 打印的就是这两个框），行框差不到 2% 才算对
  await step("doc.ocr.page2", async () => {
    const o = await native.ocr(`${docDir}/scan2.pdf`, 2);
    const want: [string, number[]][] = [
      ["SECOND PAGE 42", [0.101, 0.475, 0.407, 0.025]],
      ["第二页右下角的字", [0.504, 0.831, 0.372, 0.031]],
    ];
    return {
      page: o.page,
      n: o.lines.length,
      lines: want.map(([t, b]) => {
        const l = o.lines.find((x) => x.text.replace(/\s/g, "") === t.replace(/\s/g, ""));
        return {
          t,
          found: !!l,
          off: l ? Math.max(...l.box.map((v, i) => Math.abs(v - b[i]))).toFixed(3) : null,
          ok: !!l && l.box.every((v, i) => Math.abs(v - b[i]) < 0.02),
        };
      }),
    };
  });
  await step("doc.ocr.png", async () => {
    const o = await native.ocr(`${docDir}/text.png`);
    return { n: o.lines.length, w: o.width, h: o.height, page: o.page, line1: o.lines[1] };
  });
  await step("doc.extract", async () => {
    const { extract } = await import("../../src/attach/extract");
    const a = await extract({ id: "t1", kind: "pdf", name: "scan.pdf" } as never, { path: `${docDir}/scan.pdf` });
    const b = await extract({ id: "t2", kind: "pdf", name: "text.pdf" } as never, { path: `${docDir}/text.pdf` });
    return { scan: [a.status, a.notes, a.error], text: [b.status, b.pageCount, b.error] };
  });

  // 启动开发服务 → 刷新界面 → 接回同一个终端、打开预览（后半在 afterReload）
  let next: Resume | null = null;
  await step("dev.start", async () => {
    const dir = `${tmp}/c2desk-dev 项目`;
    const w = (rel: string, text: string) => native.call("fs.write", { path: `${dir}/${rel}`, text });
    await w("package.json", JSON.stringify({ name: "smoke-dev", scripts: { dev: "node server.js" } }));
    await w(
      "server.js",
      `require("http").createServer((q,s)=>{s.setHeader("content-type","text/html");s.end("<title>smoke</title><body style='margin:0;background:#0f0'>")}).listen(${DEV_PORT},()=>console.log("  Local:   http://localhost:${DEV_PORT}/"))`,
    );
    const launch = await loadLaunch(dir);
    const r = await startServer(dir, launch.configs[0]);
    if (!("ok" in r)) return { start: r, launch };
    const cur = () => devServerSnapshot().find((s) => s.id === r.ok);
    const up = !!(await until(() => cur()?.state === "running", 40000, 200));
    const s = cur()!,
      pid = terminalDebug(s.term)?.pid ?? 0;
    const owner = await portOwner(DEV_PORT);
    if (up) next = { R, dir, id: r.ok, term: s.term, pid };
    return {
      up,
      command: s.command,
      url: s.url,
      preview: activeTab(dir)?.url,
      shell: pid > 0,
      owner: !!owner?.pid && /server\.js/.test(owner.command),
      log: up ? undefined : terminalText(s.term),
    };
  });
  if (next) {
    sessionStorage.setItem(RESUME, JSON.stringify(next));
    location.reload();
    return;
  }
  await finish();
})();

function terminalText(k: string) {
  const b = terminalDebug(k)?.term?.buffer.normal;
  let s = "";
  for (let i = 0; b && i < b.length; i++) s += (b.getLine(i)?.translateToString(true) ?? "") + "\n";
  return s.trim();
}
async function finish() {
  await native.writeData("test/smoke.json", JSON.stringify({ ...R, done: true }, null, 2));
  log("DONE");
}
async function afterReload(m: Resume) {
  await step("dev.reload", async () => {
    await initDevServers();
    const s = devServerSnapshot().find((x) => x.id === m.id);
    const t = terminalDebug(m.term);
    // 真的预览组件：iframe 里是全绿的页面，从窗口截图里能看到绿色才算打开了
    const box = document.createElement("div");
    document.getElementById("boxes")!.append(box);
    const { PreviewTab } = await import("../../src/components/Preview");
    const root = createRoot(box);
    root.render(createElement(PreviewTab, { root: m.dir, outputs: [] }));
    const green = !!(await until(
      async () => {
        const f = box.querySelector("iframe");
        if (!f) return false;
        f.scrollIntoView({ block: "center" });
        const r = f.getBoundingClientRect();
        const p = await native.snapshot({
          rect: {
            x: Math.round(r.x + r.width / 2) - 10,
            y: Math.round(r.y + r.height / 2) - 10,
            width: 20,
            height: 20,
          },
        });
        const bmp = await createImageBitmap(new Blob([native.b64ToBytes(p.png) as BlobPart], { type: "image/png" }));
        const c = new OffscreenCanvas(bmp.width, bmp.height).getContext("2d")!;
        c.drawImage(bmp, 0, 0);
        const d = c.getImageData(bmp.width >> 1, bmp.height >> 1, 1, 1).data;
        return d[1] > 200 && d[0] < 120 && d[2] < 120;
      },
      15000,
      300,
    ));
    // 接回的终端要还能用：停掉服务（Ctrl+C），端口空出来，同一个 shell 还能执行命令
    const un = mountTerminal(
      m.term,
      document.getElementById("boxes")!.appendChild(Object.assign(document.createElement("div"), { className: "box" })),
    );
    stopServer(m.id);
    const freed = !!(await until(async () => !(await portOwner(DEV_PORT)), 15000, 500));
    await sleep(500);
    terminalDebug(m.term)?.term?.input(IS_WIN ? "echo AGAIN-$(20+3)\r" : "echo AGAIN-$((20+3))\r", true);
    const again = !!(await until(() => terminalText(m.term).includes("AGAIN-23"), 10000));
    const out = {
      server: s?.state,
      sameShell: !!m.pid && t?.pid === m.pid,
      status: t?.status,
      green,
      freed,
      again,
      text: again ? undefined : terminalText(m.term),
    };
    un();
    root.unmount();
    const tab = activeTab(m.dir);
    if (tab) closePreview(tab.id);
    closeTerminal(m.term);
    await sleep(2500);
    await native.call("fs.remove", { path: m.dir, recursive: true }).catch(() => {});
    return out;
  });
  await finish();
}
