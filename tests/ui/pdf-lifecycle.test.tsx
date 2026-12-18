import "./mount";
import { afterEach, beforeEach, expect, test } from "vitest";
import { page } from "vitest/browser";
import { createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import PdfView from "../../src/components/files/PdfView";
import { run } from "../../src/nativeDoc";
import { fake } from "../unit/fake-tauri";
import { put, useDisk } from "./disk";
import { textPdf } from "./samples";

let root: Root | undefined;
afterEach(() => {
  root?.unmount();
  root = undefined;
  document.getElementById("pdf-root")?.remove();
});

beforeEach(() => useDisk());

test("finishes text extraction for both PDFs when the second opens before the first is read", async () => {
  put("/one.pdf", textPdf(["One", "First PDF page two"]));
  put("/two.pdf", textPdf(["Two"]));
  const native = fake.on.native;
  let readStarted!: () => void;
  let releaseRead!: () => void;
  const started = new Promise<void>((resolve) => {
    readStarted = resolve;
  });
  const released = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  fake.on.native = async (input) => {
    if (input.op === "fs.read" && input.args.path === "/one.pdf") {
      readStarted();
      await released;
    }
    return native(input);
  };
  const first = run("doc.pdf", { path: "/one.pdf", text: true }, 1000);
  await started;
  try {
    await expect(run("doc.pdf", { path: "/two.pdf", text: true }, 1000)).resolves.toMatchObject({
      pageCount: 1,
      pages: [{ text: expect.stringContaining("Two") }],
    });
  } finally {
    releaseRead();
  }
  await expect(first).resolves.toMatchObject({
    pageCount: 2,
    pages: [{ text: expect.stringContaining("One") }, { text: expect.stringContaining("First PDF page two") }],
  });
});

test("preview renders at the current width and updates the page count on replacement", async () => {
  put("/one.pdf", textPdf(["One", "Page two"]));
  put("/two.pdf", textPdf(["Two"]));
  const host = document.createElement("div");
  host.id = "pdf-root";
  host.style.cssText = "width:360px;height:500px;display:flex";
  document.body.append(host);
  function Harness() {
    const [path, setPath] = useState("/one.pdf");
    return createElement(
      "div",
      { style: { display: "contents" } },
      createElement("button", { onClick: () => setPath("/two.pdf") }, "replace"),
      createElement(PdfView, { path, rel: path, size: 1, rev: path }),
    );
  }
  root = createRoot(host);
  root.render(createElement(Harness));
  await expect.element(page.getByText("One")).toBeVisible();
  const pageEl = document.querySelector<HTMLElement>(".fv-page")!;
  await expect.poll(() => pageEl.clientHeight).toBeGreaterThan(100);
  expect(document.querySelector(".fv-page canvas")).not.toBeNull();
  host.style.width = "620px";
  await expect.poll(() => document.querySelector<HTMLCanvasElement>(".fv-page canvas")?.width).toBeGreaterThan(500);
  await page.getByRole("button", { name: "replace" }).click();
  await expect.element(page.getByText("Two")).toBeVisible();
  await expect.element(page.getByText("1 / 1", { exact: true })).toBeVisible();
});
