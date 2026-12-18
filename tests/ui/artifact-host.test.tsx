import { fake } from "./mount";
import { afterEach, expect, test } from "vitest";
import { hostBinary } from "../../src/artifacts/install";

afterEach(() => {
  delete fake.on.native;
});

test("artifact host compiles and caches separately for Intel and Apple Silicon", async () => {
  let arch = "x86_64";
  const targets: string[] = [];
  fake.on.native = ({ op, args }) => {
    if (op === "hello")
      return { platform: "mac", bundleId: "test", dataDir: "/tmp/test", ops: ["proc.run", "fs.stat", "fs.write"] };
    if (op === "fs.stat") return { exists: args.path === "/usr/bin/swiftc" };
    if (op === "fs.write") return {};
    if (op === "proc.run") {
      if (args.exe === "/usr/bin/uname") return { code: 0, stdout: arch + "\n", stderr: "" };
      if (args.exe === "/usr/bin/swiftc") targets.push(args.args[args.args.indexOf("-target") + 1]);
      return { code: 0, stdout: "", stderr: "" };
    }
    throw Error(op);
  };
  const intel = await hostBinary();
  arch = "arm64";
  const silicon = await hostBinary();
  expect(targets).toEqual(["x86_64-apple-macos13.0", "arm64-apple-macos13.0"]);
  expect(intel.path).not.toBe(silicon.path);
});
