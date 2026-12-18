import { chat, fake, got, push } from "./mount";
import { afterEach, expect, test, vi } from "vitest";
import { useC2 } from "../../src/store";
import { restore, useLocalBackup } from "../../src/core/local-backup";

const state = useC2.getState;
afterEach(async () => {
  delete fake.on.backup_read;
  if (state().prefs.active !== "c1") await state().switchAccount("c1");
  await push("c2ly-status", "online");
});

test("a restore reading from disk is cancelled on account change", async () => {
  let finish!: (value: [string, boolean]) => void;
  fake.on.backup_read = () =>
    new Promise<[string, boolean]>((resolve) => {
      finish = resolve;
    });
  const running = restore("fixture.tgz");
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  await state().switchAccount("c2");
  finish(["ZGF0YQ==", true]);
  await running;
  expect(got("local_restore_chunk")).toEqual([]);
  expect(useLocalBackup.getState().restoring).toBe(false);
});

test("an unsolicited empty backup event cannot finish a new account's restore", async () => {
  fake.on.backup_read = () => ["ZGF0YQ==", true];
  await restore("fixture.tgz");
  await chat({ t: "event", kind: "lbackup_empty", text: "" });
  expect(useLocalBackup.getState()).toMatchObject({ restoring: true, done: "" });
  await chat({ t: "event", kind: "lrestore_done", text: '{"restored":1}' });
});
