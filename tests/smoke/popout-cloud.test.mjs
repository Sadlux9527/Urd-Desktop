import assert from "node:assert/strict";
import test from "node:test";
import {
  canRelayPopoutCloudReply,
  isPopoutInvokeAllowed,
  relayPopoutCloudReply,
  shouldMirrorPopoutField,
} from "../../src/popout-cloud.ts";

test("cloud changes and output popouts receive their items mirror", () => {
  assert.equal(shouldMirrorPopoutField("changes", "items"), true);
  assert.equal(shouldMirrorPopoutField("output", "items"), true);
  assert.equal(shouldMirrorPopoutField("details", "items"), true);
  assert.equal(shouldMirrorPopoutField("changes", "splitItems"), false);
});

test("cloud panel commands can use the host control request", () => {
  for (const t of ["file_list", "file_remove", "file_get", "file_put", "file_cancel", "cloud_undo", "shell_run"]) {
    assert.equal(isPopoutInvokeAllowed("control", { msg: { t } }), true, t);
  }
  assert.equal(isPopoutInvokeAllowed("control", { msg: { t: "switch_account" } }), false);
  assert.equal(isPopoutInvokeAllowed("kernel_ctl"), false);
});

test("cloud replies are not eligible for relay while the account is switching", () => {
  const event = { t: "event", kind: "shell_done", text: "{}" };
  assert.equal(canRelayPopoutCloudReply(event, false), true);
  assert.equal(canRelayPopoutCloudReply(event, true), false);
  assert.equal(canRelayPopoutCloudReply({ t: "event", kind: "login_code" }, false), false);
});

test("the main-window cloud relay is account-agnostic outside a switch", () => {
  const event = { t: "event", kind: "file_done", text: "{}" };
  assert.equal(canRelayPopoutCloudReply(event, false), true);
  // There is no stable account identity in C2State to bind an open window to.
  // The relay can only suppress the interval where switchJob is active.
});

test("cloud panel async replies are forwarded, while unrelated and secret-bearing replies stay in the host", () => {
  const forwarded = [];
  for (const kind of [
    "file_part",
    "file_done",
    "file_list",
    "file_data",
    "file_error",
    "undo_done",
    "undo_error",
    "shell_done",
  ]) {
    const event = { t: "event", kind, text: "{}" };
    assert.equal(
      relayPopoutCloudReply(event, (payload) => forwarded.push(payload)),
      true,
      kind,
    );
    assert.equal(forwarded.at(-1), event);
  }
  assert.equal(
    relayPopoutCloudReply({ t: "event", kind: "login_code" }, (payload) => forwarded.push(payload)),
    false,
  );
  assert.equal(
    relayPopoutCloudReply({ t: "sessions", kind: "file_list" }, (payload) => forwarded.push(payload)),
    false,
  );
});
