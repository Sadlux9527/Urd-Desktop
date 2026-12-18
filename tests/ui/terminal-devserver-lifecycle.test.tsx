import { fake, show } from "./mount";
import { afterEach, expect, test, vi } from "vitest";
import { closeTerminal, newTerminal, terminalDebug } from "../../src/terminal";
import { devServerSnapshot, startServer } from "../../src/devserver";
import type { LaunchCfg } from "../../src/devserver";

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
const emit = (ev: object) => (window as any).__c2native.emit(ev);
const cfg: LaunchCfg = {
  name: "快速服务",
  command: "npm run dev",
  rawCommand: "npm run dev",
  cwd: "/work",
  port: 5173,
  source: "launch.json",
};

afterEach(() => {
  for (const item of devServerSnapshot()) closeTerminal(item.term);
  localStorage.removeItem("c2-refresh-devservers");
  localStorage.removeItem("c2-refresh-terminals");
  delete fake.on.native;
  vi.restoreAllMocks();
});

test("M28: DevServer observes the first PTY output even when it arrives during startup", async () => {
  localStorage.removeItem("c2-refresh-devservers");
  localStorage.removeItem("c2-refresh-terminals");
  const calls: string[] = [];
  fake.on.native = async ({ op, args }: any) => {
    calls.push(op);
    if (op === "hello") return { ops: ["pty.attach"], limits: {} };
    if (op === "pty.list") return [];
    if (op === "proc.run") return { code: 1, stdout: "", stderr: "", timedOut: false };
    if (op === "pty.open") return { id: 71, pid: 72 };
    if (op === "pty.write" && args.text?.includes("npm run dev")) {
      emit({ type: "pty.data", id: 71, b64: btoa("Local: http://localhost:5173/") });
    }
    if (op === "fs.read")
      return {
        b64: btoa(
          JSON.stringify({ configurations: [{ name: "快速服务", command: "npm run dev", cwd: "/work", port: 5173 }] }),
        ),
        length: 120,
        size: 120,
        eof: true,
      };
    if (op === "fs.stat") return { exists: true, type: "file" };
    if (op === "proc.run") return { code: 0, stdout: "", stderr: "", timedOut: false };
    return {};
  };
  await show(<div />);
  const result = await startServer("/work", cfg, true);
  expect("ok" in result).toBe(true);
  await vi.waitFor(() => expect(devServerSnapshot()[0]?.url).toBe("http://localhost:5173/"));
  expect(calls).toContain("pty.open");
});

test("L15: closing a local terminal while pty.open is pending kills the late PTY", async () => {
  localStorage.removeItem("c2-refresh-terminals");
  const opening = deferred<any>();
  const killed: number[] = [];
  let didOpen = false;
  fake.on.native = async ({ op, args }: any) => {
    if (op === "hello") return { ops: ["pty.attach"], limits: {} };
    if (op === "pty.list") return [];
    if (op === "pty.open") {
      didOpen = true;
      return opening.promise;
    }
    if (op === "pty.kill") {
      killed.push(args.id);
      return {};
    }
    return {};
  };
  await show(<div />);
  const pending = newTerminal("/work", { run: "sleep 10" });
  await vi.waitFor(() => expect(didOpen).toBe(true));
  await vi.waitFor(() => expect(localStorage.getItem("c2-refresh-terminals")).toContain('"key"'));
  const key = (JSON.parse(localStorage.getItem("c2-refresh-terminals")!)[0] as { key: string }).key;
  closeTerminal(key);
  opening.resolve({ id: 101, pid: 102 });
  await pending;
  await vi.waitFor(() => expect(killed).toContain(101));
  expect(terminalDebug(key)).toBeNull();
});
