// 一块假硬盘：原生通道和核心的读文件命令都从这里读，保存也写回这里。
import { fake } from "../unit/fake-tauri";
import * as native from "../../src/native";

export const disk = new Map<string, { bytes: Uint8Array; mtime: number }>();
/** 每次 fs.read 读的是哪个文件 */
export const reads: string[] = [];
let clock = 1000;
export const put = (path: string, data: string | Uint8Array) =>
  disk.set(path, { bytes: typeof data === "string" ? new TextEncoder().encode(data) : data, mtime: ++clock });
export const textOf = (path: string) => new TextDecoder().decode(disk.get(path)?.bytes);

/** 装上假硬盘。more：另外要回答的原生操作 */
export function useDisk(more: Record<string, (a: any) => unknown> = {}) {
  disk.clear();
  reads.length = 0;
  fake.on.native = ({ op, args, ...rest }: any) => {
    const a = args ?? rest,
      f = disk.get(a.path);
    if (op in more) return more[op](a);
    if (op === "hello")
      return {
        bundleId: "test",
        platform: "mac",
        dataDir: "/data",
        ops: ["fs.stat", "fs.read", "fs.write", "ws.open", "ws.reveal", ...Object.keys(more)],
        limits: { readMax: 8 << 20 },
      };
    if (op === "fs.stat")
      return f
        ? { path: a.path, realpath: a.path, exists: true, type: "file", size: f.bytes.length, mtimeMs: f.mtime }
        : { path: a.path, exists: false };
    if (op === "fs.read") {
      if (!f) throw "文件不存在";
      reads.push(a.path);
      const at = a.offset ?? 0,
        part = f.bytes.subarray(at, a.length > 0 ? at + a.length : undefined);
      return {
        b64: native.bytesToB64(part),
        offset: at,
        length: part.length,
        size: f.bytes.length,
        eof: at + part.length >= f.bytes.length,
        mtimeMs: f.mtime,
      };
    }
    // Windows 上保存直接用壳的 fs.write（src/file-save.ts），返回和真的一样是写了多少字节
    if (op === "fs.write") {
      const add = a.text !== undefined ? new TextEncoder().encode(a.text) : native.b64ToBytes(a.b64);
      put(a.path, a.append && f ? new Uint8Array([...f.bytes, ...add]) : add);
      return { path: a.path, length: add.length };
    }
    if (op === "proc.run")
      return { code: 1, signal: 0, stdout: "", stderr: "", truncated: false, timedOut: false, ms: 1 };
    throw `没有这个操作：${op}`;
  };
  fake.on.list_dir = ({ root, rel }) => {
    const pre = `${root}/${rel ? rel + "/" : ""}`,
      names = new Map<string, boolean>();
    for (const p of disk.keys())
      if (p.startsWith(pre)) {
        const [n, ...deep] = p.slice(pre.length).split("/");
        names.set(n, deep.length > 0);
      }
    return [...names];
  };
  fake.on.find_file = ({ root, rel }) =>
    [...disk.keys()].filter((p) => p.endsWith(`/${rel}`)).map((p) => p.slice(root.length + 1));
  // 和核心一样：只读 512 KB 以内的 UTF-8 文本
  fake.on.read_text = ({ root, rel }) => {
    const f = disk.get(`${root}/${rel}`);
    if (!f) throw "文件不存在";
    if (f.bytes.length > 512 * 1024) throw "文件太大";
    return new TextDecoder("utf-8", { fatal: true }).decode(f.bytes);
  };
  // 保存时用到的那几条命令（src/file-save.ts）
  fake.on.run_shell = ({ root, command }) => {
    const abs = (p: string) => `${root}/${p.replace(/^\.\//, "")}`;
    let m = /^printf %s '([^']*)' \| base64 --decode (>>?) '(.+)'$/.exec(command);
    if (m) {
      const add = native.b64ToBytes(m[1]),
        old = m[2] === ">>" ? disk.get(abs(m[3]))!.bytes : new Uint8Array();
      put(abs(m[3]), new Uint8Array([...old, ...add]));
    } else if ((m = /^wc -c < '(.+)'$/.exec(command)))
      return { code: 0, out: String(disk.get(abs(m[1]))!.bytes.length) };
    else if ((m = /^cat '(.+)' > '(.+)' && rm/.exec(command))) {
      put(abs(m[2]), disk.get(abs(m[1]))!.bytes);
      disk.delete(abs(m[1]));
    }
    return { code: 0, out: "" };
  };
}
