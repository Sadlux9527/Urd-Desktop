// 把成品的某一版装成一个真正的 Mac App（阶段 6）。
//   ~/Applications/C2 成品/<名字>.app
//     Contents/MacOS/C2Artifact        app-host.swift 编译出来的小外壳（WKWebView），按源码哈希缓存在 C2Refresh/app-host/<哈希>/
//     Contents/Resources/index.html    这一版的页面（app 模式：c2.* 交给外壳）
//     Contents/Resources/app.json      { id, title, version, bundleId }
//     Contents/Resources/AppIcon.icns  按成品 id 定颜色、按名字首字画的图标：同一成品换版本重装，图标一样
//   ~/Library/Application Support/C2Artifacts/<id>/data.json   App 自己的数据，不在 .app 里
// bundle id 固定 com.c2ly.artifact.<id>：换版本重装是同一个 App（Dock 里固定的图标、窗口位置都还在）。
// 只做 ad-hoc 签名，自己用；不做公证。
import { invoke } from "@tauri-apps/api/core";
import * as native from "../native";
import { buildPage, newToken } from "./build";
import * as A from "./store";
import hostSwift from "./app-host.swift?raw";
import installSh from "./app-install.sh?raw";

const LSREGISTER =
  "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
export const APPS_SUBDIR = "Applications/C2 成品";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

let homeP: Promise<string> | null = null;
export function home(): Promise<string> {
  return (homeP ??= native
    .runProc("/bin/sh", ["-c", 'printf %s "$HOME"'])
    .then((r) => {
      if (r.code !== 0 || !r.stdout.startsWith("/")) throw new Error("读不到家目录");
      return r.stdout;
    })
    .catch((e) => {
      homeP = null;
      throw e;
    }));
}

export const bundleIdOf = (id: string) => "com.c2ly.artifact." + id;
export async function dataDirOf(id: string): Promise<string> {
  return `${await home()}/Library/Application Support/C2Artifacts/${id}`;
}

/** 按 id 定一个颜色（同一成品永远一样）。 */
export function colorOf(id: string): string {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const hue = (h >>> 0) % 360,
    s = 0.55,
    l = 0.47;
  const k = (n: number) => (n + hue / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))));
  return "#" + [f(0), f(8), f(4)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

async function sha12(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d).slice(0, 6), (b) => b.toString(16).padStart(2, "0")).join("");
}

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function infoPlist(o: { title: string; bundleId: string; n: number }): string {
  const kv = (k: string, v: string) => `\t<key>${k}</key>\n\t<string>${xml(v)}</string>\n`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${kv("CFBundleDevelopmentRegion", "zh_CN")}${kv("CFBundleDisplayName", o.title)}${kv("CFBundleName", o.title)}${kv("CFBundleExecutable", "C2Artifact")}${kv("CFBundleIconFile", "AppIcon")}${kv("CFBundleIdentifier", o.bundleId)}${kv("CFBundleInfoDictionaryVersion", "6.0")}${kv("CFBundlePackageType", "APPL")}${kv("CFBundleShortVersionString", "v" + o.n)}${kv("CFBundleVersion", String(o.n))}${kv("LSMinimumSystemVersion", "13.0")}${kv("LSApplicationCategoryType", "public.app-category.productivity")}${kv("NSPrincipalClass", "NSApplication")}\t<key>NSHighResolutionCapable</key>
\t<true/>
</dict>
</plist>
`;
}

/** 外壳程序：没编过就编一次（swiftc，十秒上下），之后按源码哈希直接用。 */
export async function hostBinary(step?: (s: string) => void): Promise<{ path: string; compiled: boolean }> {
  const h = await native.hello();
  if (!h) throw new Error("原生通道不可用");
  const machine = await native.runProc("/usr/bin/uname", ["-m"]);
  const arch = machine.stdout.trim();
  if (machine.code !== 0 || (arch !== "arm64" && arch !== "x86_64")) throw new Error("无法识别这台 Mac 的处理器架构");
  const target = `${arch}-apple-macos13.0`;
  const key = await sha12(`${target}\n${hostSwift}`);
  const dir = `${h.dataDir}/app-host/${key}`;
  const bin = `${dir}/C2Artifact`;
  const st = await native.stat(bin);
  if (st.exists && (st.size ?? 0) > 0) return { path: bin, compiled: false };
  if (!(await native.stat("/usr/bin/swiftc")).exists)
    throw new Error("没找到 swiftc：先在终端跑 xcode-select --install 装命令行工具");
  step?.("第一次装 App，正在编译外壳（十几秒）…");
  await native.writeData(`app-host/${key}/main.swift`, hostSwift);
  const r = await native.runProc(
    "/usr/bin/swiftc",
    ["-O", "-swift-version", "5", "-target", target, "main.swift", "-o", "C2Artifact.tmp"],
    { cwd: dir, timeoutMs: 300_000 },
  );
  if (r.code !== 0) throw new Error("编译外壳失败：" + (r.stderr || r.stdout).slice(-1500));
  const mv = await native.runProc("/bin/mv", ["-f", `${dir}/C2Artifact.tmp`, bin]);
  if (mv.code !== 0) throw new Error("编译外壳失败：" + mv.stderr);
  return { path: bin, compiled: true };
}

async function bundleIdAt(app: string): Promise<string | null> {
  try {
    const t = await native.readText(app + "/Contents/Info.plist", 256 * 1024);
    return /<key>CFBundleIdentifier<\/key>\s*<string>([^<]*)<\/string>/.exec(t)?.[1] ?? null;
  } catch {
    return null;
  }
}

/** 装到哪：按成品名字；同名的位置被别的 App 占了就加编号。 */
async function pickTarget(meta: A.ArtMeta, dir: string): Promise<string> {
  const base = A.safeName(meta.title);
  const mine = bundleIdOf(meta.id);
  for (let i = 1; i < 50; i++) {
    const p = `${dir}/${base}${i > 1 ? " " + i : ""}.app`;
    const st = await native.stat(p);
    if (!st.exists) return p;
    if ((await bundleIdAt(p)) === mine) return p;
  }
  throw new Error("装 App 的文件夹里同名的太多了");
}

export interface InstallResult {
  meta: A.ArtMeta;
  path: string;
  seeded: boolean;
  running: boolean;
  compiled: boolean;
  moved: string | null;
  ms: number;
}

/**
 * 把第 n 版（默认当前版）装成 App。重复装是覆盖同一个 App（同一个 bundle id、同一份数据）。
 * dir 只给测试用：默认 ~/Applications/C2 成品。
 */
export async function install(
  meta: A.ArtMeta,
  o: { n?: number; dir?: string; design?: { css: string; v: number } | null; step?: (s: string) => void } = {},
): Promise<InstallResult> {
  const t0 = Date.now();
  const n = o.n ?? meta.current;
  const v = meta.versions.find((x) => x.n === n);
  if (!v) throw new Error("没有这一版");
  const h = await native.hello();
  if (!h) throw new Error("原生通道不可用");
  if (!(await native.has("proc.run"))) throw new Error("这个窗口不能在本机跑命令，装不了 App");

  const bin = await hostBinary(o.step);
  o.step?.("正在生成页面…");
  const bundleId = bundleIdOf(meta.id);
  const html = await buildPage(v.kind, await A.readSource(meta, n), {
    token: newToken(),
    id: meta.id,
    title: meta.title,
    version: n,
    app: true,
    design: o.design ?? null,
  });

  const dir = o.dir ?? `${await home()}/${APPS_SUBDIR}`;
  const target = await pickTarget(meta, dir);
  const stageRel = `app-build/${meta.id}-${Date.now().toString(36)}`;
  const appRel = `${stageRel}/${A.safeName(meta.title)}.app`;
  await native.writeData(`${appRel}/Contents/Info.plist`, infoPlist({ title: meta.title, bundleId, n }));
  await native.writeData(`${appRel}/Contents/Resources/index.html`, html);
  await native.writeData(
    `${appRel}/Contents/Resources/app.json`,
    JSON.stringify({ id: meta.id, title: meta.title, version: n, bundleId }),
  );
  await native.writeData("app-host/install.sh", installSh);

  const seed = `${h.dataDir}/artifacts/${meta.id}/data.json`;
  o.step?.("正在签名、安装…");
  let out: native.ProcResult;
  try {
    out = await native.runProc(
      "/bin/sh",
      [
        `${h.dataDir}/app-host/install.sh`,
        `${h.dataDir}/${appRel}`,
        target,
        bin.path,
        meta.title,
        colorOf(meta.id),
        meta.id,
        (await native.stat(seed)).exists ? seed : "",
      ],
      { timeoutMs: 120_000 },
    );
  } finally {
    native.call("fs.remove", { path: stageRel, recursive: true }).catch(() => undefined);
  }
  if (out.code !== 0) throw new Error("装 App 没成功：" + (out.stderr || out.stdout).slice(-1500));
  const kv = Object.fromEntries(
    out.stdout
      .split("\n")
      .map((l) => l.split("="))
      .filter((p) => p.length >= 2)
      .map(([k, ...r]) => [k.trim(), r.join("=").trim()]),
  );

  // 改过名：新名字装好了，旧名字的 App 挪进废纸篓
  let moved: string | null = null;
  const old = meta.app?.path;
  if (old && old !== target && (await native.stat(old)).exists && (await bundleIdAt(old)) === bundleId) {
    const r = await native.runProc("/usr/bin/trash", [old]).catch(() => null);
    if (r && r.code === 0) moved = old;
  }
  const next = await A.setApp(meta.id, { path: target, n, at: Date.now(), bundleId });
  return {
    meta: next,
    path: target,
    seeded: kv.seeded === "1",
    running: kv.running === "1",
    compiled: bin.compiled,
    moved,
    ms: Date.now() - t0,
  };
}

export interface UninstallInfo {
  appPath: string | null;
  appExists: boolean;
  running: boolean;
  dataPath: string;
  dataExists: boolean;
  dataBytes: number;
}

/** 卸载前说明：会删掉什么。 */
export async function describe(meta: A.ArtMeta): Promise<UninstallInfo> {
  const appPath = meta.app?.path ?? null;
  const appExists = !!appPath && (await native.stat(appPath)).exists;
  const dataPath = await dataDirOf(meta.id);
  const ds = await native.stat(dataPath + "/data.json");
  return {
    appPath,
    appExists,
    running: appExists ? await isRunning(appPath!) : false,
    dataPath,
    dataExists: (await native.stat(dataPath)).exists,
    dataBytes: ds.exists ? (ds.size ?? 0) : 0,
  };
}

export async function isRunning(appPath: string): Promise<boolean> {
  const r = await native.runProc("/usr/bin/pgrep", ["-f", appPath + "/Contents/MacOS/C2Artifact"]).catch(() => null);
  return !!r && r.code === 0;
}

/** 卸载：App 挪进废纸篓；withData 时连 App 的数据文件夹一起。C2 里的成品和它的 data.json 都不动。 */
export async function uninstall(meta: A.ArtMeta, withData: boolean): Promise<{ meta: A.ArtMeta; trashed: string[] }> {
  const info = await describe(meta);
  const trashed: string[] = [];
  const toTrash = [info.appExists ? info.appPath! : "", withData && info.dataExists ? info.dataPath : ""].filter(
    Boolean,
  );
  if (toTrash.length) {
    const r = await native.runProc("/usr/bin/trash", toTrash);
    if (r.code !== 0) throw new Error("没挪进废纸篓：" + (r.stderr || r.stdout));
    trashed.push(...toTrash);
  }
  if (info.appPath) await native.runProc(LSREGISTER, ["-u", info.appPath]).catch(() => undefined);
  return { meta: await A.setApp(meta.id, null), trashed };
}

// 对齐 app-host.swift 的圆角、上下渐变和首字。
function shortcutIcon({ id, title }: A.ArtMeta): number[] {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 256;
    const ctx = canvas.getContext("2d");
    if (!ctx) return [];
    const rgb = colorOf(id)
      .slice(1)
      .match(/../g)!
      .map((s) => parseInt(s, 16));
    const blend = (to: number, amount: number) => `rgb(${rgb.map((c) => Math.round(c + (to - c) * amount)).join(",")})`;
    const gradient = ctx.createLinearGradient(0, 25, 0, 231);
    gradient.addColorStop(0, blend(255, 0.22));
    gradient.addColorStop(1, blend(0, 0.18));
    ctx.fillStyle = gradient;
    ctx.roundRect(25, 25, 206, 206, 206 * 0.225);
    ctx.fill();
    ctx.fillStyle = "white";
    ctx.font = "600 107px system-ui";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const text = title.trim() || "C";
    const glyph = new Intl.Segmenter().segment(text).containing(0)?.segment ?? Array.from(text)[0];
    ctx.fillText(glyph.toUpperCase(), 128, 130, 196);
    return Array.from(native.b64ToBytes(canvas.toDataURL().split(",")[1]));
  } catch {
    return [];
  } // 原生侧回退到 exe 图标
}

export function installShortcut(meta: A.ArtMeta, desktop: boolean) {
  return A.setApp(meta.id, async () => {
    const paths = await invoke<{ path: string; desktopPath?: string }>("install_artifact_shortcut", {
      id: meta.id,
      title: meta.title,
      desktop,
      png: shortcutIcon(meta),
    });
    return { kind: "win-lnk", ...paths, n: meta.current, at: Date.now() };
  });
}

export function uninstallShortcut(id: string) {
  return A.setApp(id, async () => {
    await invoke("uninstall_artifact_shortcut", { id });
    return null;
  });
}

export async function openApp(meta: A.ArtMeta): Promise<void> {
  if (meta.app?.kind === "win-lnk") return invoke("open_artifact_window", { id: meta.id });
  if (!meta.app?.path) throw new Error("还没装成 App");
  if (!(await native.stat(meta.app.path)).exists)
    throw new Error("App 不在原来的位置了（" + meta.app.path + "），重新装一次");
  try {
    await native.call("ws.open", { path: meta.app.path });
  } catch (e) {
    const r = await native.runProc("/usr/bin/open", [meta.app.path]);
    if (r.code !== 0) throw new Error("没打开：" + errText(e));
  }
}
