import { conv, fake, list, show } from "./mount";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { RightPanel } from "../../src/components/Panel";
import { useC2 } from "../../src/store";

test("文件可以用系统默认的程序打开：右键菜单和查看页都有", async () => {
  const opened: string[] = [];
  fake.on.native = ({ op, args, ...more }: any) => {
    const path = (args ?? more).path;
    if (op === "hello")
      return {
        bundleId: "test",
        platform: "mac",
        dataDir: "/data",
        ops: ["ws.open", "ws.reveal"],
        limits: { readMax: 8 << 20 },
      };
    if (op === "ws.classify") return { action: "open", path };
    if (op === "ws.open") {
      opened.push(path);
      return {};
    }
    throw "没有这个操作";
  };
  fake.on.list_dir = ({ rel }) => (rel ? [] : [["README.md", false]]);
  await list(conv("a", "甲", { folder: "/work", on_computer: true }));
  const st = useC2.getState();
  st.open("a");
  st.setPanel(true);
  st.setPanelTab("files");
  await show(<RightPanel />);
  await userEvent.click(page.getByText("README.md"), { button: "right" });
  await userEvent.click(page.getByText("用默认应用打开"));
  await expect.poll(() => opened).toEqual(["/work/README.md"]);
  await st.openPanelFile("README.md");
  await userEvent.click(page.getByRole("button", { name: "用默认应用打开" }).first()); // 工具栏那颗
  await expect.poll(() => opened).toEqual(["/work/README.md", "/work/README.md"]);
});

test("编辑器选了「默认应用」时，查看页和右键菜单里只留一个用默认应用打开的入口", async () => {
  fake.on.native = ({ op }: any) => {
    if (op === "hello")
      return {
        bundleId: "test",
        platform: "mac",
        dataDir: "/data",
        ops: ["ws.open", "ws.reveal"],
        limits: { readMax: 8 << 20 },
      };
    throw "没有这个操作";
  };
  fake.on.list_dir = ({ rel }) => (rel ? [] : [["README.md", false]]);
  await list(conv("a", "甲", { folder: "/work", on_computer: true }));
  const st = useC2.getState(),
    prefs = st.prefs;
  useC2.setState({ prefs: { ...prefs, editor: "system" } });
  try {
    st.open("a");
    st.setPanel(true);
    st.setPanelTab("files");
    await show(<RightPanel />);
    await userEvent.click(page.getByText("README.md"), { button: "right" });
    await expect.element(page.getByRole("menuitem", { name: /默认应用/ })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await st.openPanelFile("README.md");
    await expect.element(page.getByRole("button", { name: "用默认应用打开" }).first()).toBeVisible();
    const inBar = [...document.querySelectorAll(".fv-tools button")].map(
      (b) => b.getAttribute("aria-label") || b.textContent || "",
    );
    expect(inBar.filter((n) => n.includes("默认应用"))).toHaveLength(1);
  } finally {
    useC2.setState({ prefs });
  }
});
