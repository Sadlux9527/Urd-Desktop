import "./fake-tauri";
import { expect, test } from "vitest";
import { inboxCardId } from "../../src/inbox-cards";
import { useC2 } from "../../src/store";

test("先加载收件箱卡片再加载主 store，初始对话没有缓存卡片", () => {
  expect(useC2.getState().awaitingSessions).toEqual({});
  expect(inboxCardId("back")).toBeUndefined();
});
