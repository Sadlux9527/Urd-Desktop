import { conv, got, hide, list, show } from "./mount";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { FileView, beside } from "../../src/components/FileView";
import { FileEditor } from "../../src/components/FileEditor";
import { ChangesTab } from "../../src/components/ChangesTab";
import { draftRels, getDraft, setDraft } from "../../src/file-save";
import type { ActivityRecord } from "../../src/activity";
import { useC2 } from "../../src/store";
import { atPath } from "../../src/paths";
import { put, useDisk } from "./disk";
import { png, pptx } from "./samples";

beforeEach(async () => {
  useDisk();
  for (const rel of draftRels("/work")) setDraft("/work", rel, null);
  await list(conv("files", "Files", { folder: "/work", on_computer: true }));
  useC2.getState().open("files");
});
afterEach(() => {
  hide();
  for (const rel of draftRels("/work")) setDraft("/work", rel, null);
});

test("M26: saved draft remains editable when the file is missing or exceeds the preview limit", async () => {
  setDraft("/work", "gone.txt", { base: "old", text: "my recovery" });
  await show(<FileView root="/work" rel="gone.txt" />);
  await expect.element(page.getByRole("textbox", { name: "编辑 gone.txt" })).toHaveValue("my recovery");
});

test("M26: edits made while save is pending remain as a draft after save completes", async () => {
  put("/work/a.txt", "base");
  let release!: (v: { path: string; length: number }) => void;
  useDisk({
    "fs.write": (a: any) =>
      new Promise((resolve) => {
        release = (v) => {
          put(a.path, a.text);
          resolve(v);
        };
      }),
  });
  put("/work/a.txt", "base");
  await show(
    <FileEditor root="/work" rel="a.txt" base="base" onBack={() => {}} onSaved={() => {}} onDone={() => {}} />,
  );
  const area = page.getByRole("textbox", { name: "编辑 a.txt" });
  await userEvent.fill(area, "saving version");
  await userEvent.click(page.getByRole("button", { name: "保存" }));
  await userEvent.fill(area, "newer draft");
  release({ path: "/work/a.txt", length: 14 });
  await expect.element(page.getByText("已保存")).toBeVisible();
  expect(getDraft("/work", "a.txt")).toEqual({ base: "saving version", text: "newer draft" });
});

test("M27: path references quote spaces for workspace-relative and absolute exports", () => {
  expect(atPath("/work", "/work/a b.txt")).toBe('@"a b.txt"');
  expect(atPath("", "/Applications/C2 Artifacts/export.csv")).toBe('@"/Applications/C2 Artifacts/export.csv"');
});

test("L16: deleting an existing comment then Cmd+Enter does not send the deleted text", async () => {
  const rec: ActivityRecord = {
    id: "change",
    tool: "fs_write",
    path: "a.txt",
    old: "old",
    new: "new",
    ok: true,
    at: 1,
  };
  await show(<ChangesTab root="/work" items={[rec]} />);
  await userEvent.click(page.getByText("new", { exact: true }));
  await userEvent.fill(page.getByPlaceholder(/针对 a.txt/), "keep me");
  await userEvent.click(page.getByRole("button", { name: "保存评论" }));
  await userEvent.click(page.getByText("new", { exact: true }));
  await userEvent.fill(page.getByPlaceholder(/针对 a.txt/), "");
  await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
  expect(got("chat_send")).toHaveLength(0);
});

test("L16: Markdown relative paths normalize Windows parent separators", async () => {
  expect(beside("docs/a.md", "..\\images\\x.png")).toBe("images/x.png");
});

test("L16: Office object URLs are created and revoked with the committed view", async () => {
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  try {
    const { PptxView } = await import("../../src/components/files/OfficeView");
    put("/work/deck.pptx", pptx("Deck", "Body", "", await png(4, 4)));
    const host = await show(<PptxView path="/work/deck.pptx" rel="deck.pptx" size={0} rev="1" />);
    await expect.poll(() => host.querySelector<HTMLImageElement>(".fv-slide img")?.src).toMatch(/^blob:/);
    const url = host.querySelector<HTMLImageElement>(".fv-slide img")!.src;
    hide();
    expect(revoke).toHaveBeenCalledWith(url);
  } finally {
    revoke.mockRestore();
  }
});
