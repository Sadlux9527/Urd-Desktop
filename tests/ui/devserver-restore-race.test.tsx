import { fake, show } from "./mount";
import { expect, test } from "vitest";
import { devServerSnapshot, initDevServers } from "../../src/devserver";

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

test("M28: concurrent initialization waits for the shared restore operation", async () => {
  const gate = deferred<any>();
  const attached = deferred<any>();
  fake.on.native = async ({ op }: any) => {
    if (op === "hello") return { ops: ["pty.attach"], limits: {} };
    if (op === "pty.list") return gate.promise;
    if (op === "pty.attach") return attached.promise;
    return {};
  };
  localStorage.setItem(
    "c2-refresh-terminals",
    JSON.stringify([{ key: "restore-term", id: 91, pid: 92, folder: "/work", n: 1 }]),
  );
  localStorage.setItem(
    "c2-refresh-devservers",
    JSON.stringify([
      {
        id: "restore-server",
        folder: "/work",
        name: "服务",
        command: "x",
        term: "restore-term",
        port: 5173,
        url: "",
        state: "starting",
        error: "",
        startedAt: 1,
      },
    ]),
  );
  await show(<div />);
  const first = initDevServers();
  const second = initDevServers();
  let secondDone = false;
  void second.then(() => {
    secondDone = true;
  });
  await Promise.resolve();
  expect(secondDone).toBe(false);
  gate.resolve([{ id: 91, pid: 92, exited: false, code: 0 }]);
  attached.resolve({ exited: false, code: 0, replay: "" });
  await Promise.all([first, second]);
  expect(devServerSnapshot().some((s) => s.id === "restore-server")).toBe(true);
});
