// 被测程序的内存：主进程，加上它开的 WebKit 进程。
// WebKit 进程由系统启动，不是它的子进程，只能对比启动前后的进程列表来认。
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const webkit = () =>
  execFileSync("ps", ["-axo", "pid=,comm="], { encoding: "utf8" })
    .split("\n")
    .filter((l) => /com\.apple\.WebKit\.(WebContent|Networking|GPU)$/.test(l.trim()))
    .map((l) => Number(l.trim().split(/\s+/)[0]));

/** 进程叫什么：主程序原名，WebKit 的叫 页面 / GPU / 网络 */
export function kind(pid) {
  const comm = execFileSync("ps", ["-p", String(pid), "-o", "comm="], { encoding: "utf8" }).trim();
  return { WebContent: "页面", GPU: "GPU", Networking: "网络" }[/com\.apple\.WebKit\.(\w+)$/.exec(comm)?.[1]] ?? "main";
}

/** 启动之前调用，启动之后再调返回的函数，得到新出现的 WebKit 进程 */
export function watchWebkit() {
  const before = new Set(webkit());
  return () => webkit().filter((p) => !before.has(p));
}

/** 物理内存占用，和活动监视器的「内存」一列是同一个数，单位 MB。进程没了返回 null */
export function footprint(pids) {
  let sum = 0;
  for (const pid of pids) {
    let out;
    try {
      out = execFileSync("/usr/bin/footprint", [String(pid)], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      return null;
    }
    const m = /Footprint: ([\d.]+) (KB|MB|GB)/.exec(out);
    if (!m) return null;
    sum += Number(m[1]) * { KB: 1 / 1024, MB: 1, GB: 1024 }[m[2]];
  }
  return sum;
}

/**
 * 一个进程的物理内存按类别拆开，单位 MB。进程没了返回 null。
 * total 和 footprint() 是同一个数，也是活动监视器里的「内存」。free 是另外标成可回收的，不在 total 里（见 man footprint 的 Reclaimable），只作参考。
 * graphics 是图形缓冲区（合成层的像素），webkit 是 WebKit 自己的堆（DOM、渲染树、样式），js 是 JS 堆和 JIT 代码。
 */
export function breakdown(pid) {
  const file = join(tmpdir(), `urd-footprint-${pid}-${Date.now()}.json`);
  try {
    execFileSync("/usr/bin/footprint", ["-j", file, String(pid)], { stdio: "ignore" });
    const p = JSON.parse(readFileSync(file, "utf8")).processes?.[0];
    if (!p) return null;
    const mb = (n) => n / 2 ** 20,
      out = { total: mb(p.footprint), free: 0, graphics: 0, webkit: 0, js: 0 };
    for (const [name, c] of Object.entries(p.categories)) {
      out.free += mb(c.reclaimable);
      if (/\(graphics\)|IOAccelerator/.test(name)) out.graphics += mb(c.dirty);
      else if (name === "WebKit malloc") out.webkit += mb(c.dirty);
      else if (/^JS /.test(name)) out.js += mb(c.dirty);
    }
    return out;
  } catch {
    return null;
  } finally {
    rmSync(file, { force: true });
  }
}

/**
 * 用系统的 heap 数页面进程里的对象：合成层、DOM 元素、渲染树、动画。heap 会让进程停一两秒，只在长跑结束时用。
 * 数不了（系统不让看）返回 null。
 */
export function objects(pid) {
  let text;
  try {
    text = execFileSync("heap", [String(pid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 64 * 2 ** 20,
      timeout: 120_000,
    });
  } catch {
    return null;
  }
  const count = (re) =>
    text.split("\n").reduce((n, l) => {
      const m = /^\s*(\d+)\s+\S+\s+\S+\s+(\S+)/.exec(l);
      return m && re.test(m[2]) ? n + Number(m[1]) : n;
    }, 0);
  return {
    合成层: count(/^WebKit::PlatformCALayerRemote$/),
    图层后备: count(/^WebCore::RenderLayerBacking$/),
    元素: count(/^WebCore::HTML\w*Element$/),
    文本节点: count(/^WebCore::Text$/),
    渲染块: count(/^WebCore::Render\w+$/),
    动画: count(/^WebCore::(KeyframeEffect|CSSAnimation|CSSTransition)$/),
  };
}
