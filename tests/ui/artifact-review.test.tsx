import { got, show } from "./mount";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { useArtifacts } from "../../src/artifacts/store";
import { ArtifactsTab } from "../../src/components/ArtifactView";
import { Composer } from "../../src/components/Composer";
import { put, useDisk } from "./disk";

const id = "a1234567";
const dir = `/data/artifacts/${id}`;
const fix = page.getByRole("button", { name: "让 Claude 修" });
const preview = page.getByTitle("成品：销售看板");
async function render(sources: string[], kind: "html" | "jsx" = "html") {
  useDisk({
    "fs.list": () => ({ entries: [{ name: id, type: "dir" }] }),
    "fs.remove": () => null,
    "fs.write": ({ path, text }) => {
      put(`/data/${path}`, text);
      return { path, length: text.length };
    },
  });
  const versions = sources.map((src, i) => {
    put(`${dir}/v${i + 1}/source.${kind}`, src);
    return { n: i + 1, kind, at: 1, chars: src.length };
  });
  put(
    `${dir}/meta.json`,
    JSON.stringify({ id, title: "销售看板", kind, current: versions.length, versions, created: 1, updated: 1 }),
  );
  useArtifacts.setState({ list: [], loaded: false, openId: null, error: "" });
  await show(
    <>
      <ArtifactsTab />
      <Composer home />
    </>,
  );
}

test("HTML 运行报错：保留原稿，插入修复请求但不发送；切正常版后清空", async () => {
  await render(["<p>正常</p>", "<script>missingSales()</script>"]);
  await expect.element(fix).toBeVisible();
  // WebKit 对 opaque origin 的 srcdoc 脚本只给出 Script error.，宿主不能恢复被隐去的细节。
  const message = /Chrome/.test(navigator.userAgent)
    ? "Uncaught ReferenceError: missingSales is not defined"
    : "Script error.";
  await expect.element(page.getByRole("alert")).toHaveTextContent(`${message}让 Claude 修`);
  const input = page.getByRole("combobox");
  await userEvent.fill(input, "保留原稿");
  await userEvent.click(fix);
  await expect
    .poll(() => (input.element() as HTMLTextAreaElement).value)
    .toMatch(/保留原稿.*销售看板.*HTML.*v2.*```.+```/s);
  expect((input.element() as HTMLTextAreaElement).value).toContain("```\n" + message);
  if (message === "Script error.")
    expect((input.element() as HTMLTextAreaElement).value).toContain("（引擎没给出具体报错，可能是页面脚本顶层出错）");
  expect(got("chat_send")).toEqual([]);
  await userEvent.click(page.getByTitle("切换版本"));
  await userEvent.click(page.getByRole("menuitemradio", { name: /^v1\b/ }));
  await userEvent.click(page.frameLocator(preview).getByText("正常"));
  await expect.element(fix).not.toBeInTheDocument();
  await userEvent.fill(input, "");
});

test("JSX 渲染异常在报错条和草稿保留类型、消息和组件栈", async () => {
  await render(
    [
      `function Chart() { throw new ReferenceError("缺少销售数据") }
    export default function Dashboard() { return <Chart /> }`,
    ],
    "jsx",
  );
  const message = "ReferenceError: 缺少销售数据";
  const alert = page.getByRole("alert");
  await expect.element(alert).toHaveTextContent(`${message}让 Claude 修`);
  expect(alert.element().textContent).not.toContain("Script error.");
  await userEvent.click(fix);
  const input = page.getByRole("combobox");
  const draft = () => (input.element() as HTMLTextAreaElement).value;
  await expect.poll(draft).toContain(message);
  expect(draft()).toContain("Dashboard");
  expect(draft()).not.toContain("Script error.");
  await userEvent.fill(input, "");
});

test("HTML 点击和定时器异常传给宿主和页面，移除监听后不再触发", async () => {
  await render([
    `<button>加载</button><output></output><script>
    const button = document.querySelector("button"), output = document.querySelector("output");
    window.addEventListener("error", e => output.textContent += e.message + ";");
    const listener = { handleEvent(e) {
      button.removeEventListener("click", this);
      setTimeout(msg => { throw new TypeError(msg) }, 0, "请求失败");
      throw new ReferenceError("缺少订单");
    }};
    button.addEventListener("click", listener);
    button.addEventListener("click", listener);
    let count = 0;
    button.addEventListener("click", function () { this.textContent = "点击" + ++count });
  </script>`,
  ]);
  const frame = page.frameLocator(preview);
  await userEvent.click(frame.getByText("加载"));
  const alert = page.getByRole("alert");
  await expect.element(alert).toHaveTextContent("ReferenceError: 缺少订单 TypeError: 请求失败让 Claude 修");
  await userEvent.click(frame.getByText("点击1"));
  await userEvent.click(frame.getByText("点击2"));
  await userEvent.click(frame.getByText("ReferenceError: 缺少订单;TypeError: 请求失败;", { exact: true }));
});

test("未处理的 Promise 拒绝保留类型，无法转文字或读取堆栈也能上报", async () => {
  await render([
    `<script>
    window.addEventListener("unhandledrejection", e => e.preventDefault());
    Promise.reject(new TypeError("销售数据格式错误"));
    Promise.reject(Object.create(null));
    Promise.reject({name:"Error", message:"没有堆栈", get stack(){throw 1}});
  </script>`,
  ]);
  const alert = page.getByRole("alert");
  await expect.element(alert).toBeVisible();
  await expect.poll(() => alert.element().textContent).toContain("TypeError: 销售数据格式错误");
  await expect.poll(() => alert.element().textContent).toContain("未知错误");
  await expect.poll(() => alert.element().textContent).toContain("Error: 没有堆栈");
});

test("相同错误只占一条，最多显示十条，长消息截到 2000 字", async () => {
  await render([
    `<script>
    for (let i = 0; i <= 11; i++) {
      const message = i < 2 ? "长".repeat(3000) : "编号" + i;
      dispatchEvent(new ErrorEvent("error", {error: new Error(message)}));
    }
  </script>`,
  ]);
  const alert = page.getByRole("alert");
  await expect.element(alert).toBeVisible();
  await expect.poll(() => alert.element().textContent).toContain("编号10");
  expect(alert.element().textContent).toBe(
    ["Error: " + "长".repeat(1993), ...Array.from({ length: 9 }, (_, i) => `Error: 编号${i + 2}`)].join("\n") +
      "让 Claude 修",
  );
});

test("宿主只展示来自当前沙箱且令牌匹配的报错", async () => {
  await render(["<p>正常</p>"]);
  await expect.element(preview).toBeVisible();
  const frame = preview.element() as HTMLIFrameElement;
  const token = JSON.parse(frame.srcdoc.match(/window\.__C2ART__=(.+?);/)![1]).token;
  function report(message: string, c2art = token, origin = "null", source = frame.contentWindow) {
    window.dispatchEvent(
      new MessageEvent("message", { source, origin, data: { c2art, id: 0, type: "error", message } }),
    );
  }
  report("错误令牌", "other");
  report("错误来源", token, location.origin);
  report("错误窗口", token, "null", window);
  report("当前报错");
  const alert = page.getByRole("alert");
  await expect.element(alert).toHaveTextContent("当前报错让 Claude 修");
  expect(alert.element().textContent).not.toContain("错误");
});

test("当前版与 v1 对比只读，能返回预览", async () => {
  await render(["<h1>上月销售</h1>", "<h1>本月销售</h1>"]);
  await userEvent.click(page.getByTitle("切换版本"));
  const compare = page.getByRole("menuitem", { name: "与 v1 对比" });
  await expect.element(compare).toBeVisible();
  await userEvent.click(compare);
  const diff = page.getByRole("region", { name: /差异/ });
  await expect.element(diff).toBeVisible();
  expect(diff.element().textContent).toMatch(/-<h1>上月销售<\/h1>.*\+<h1>本月销售<\/h1>/s);
  expect(diff.getByRole("button").elements()).toHaveLength(0);
  await userEvent.click(page.getByRole("button", { name: "返回预览" }));
  await userEvent.click(page.frameLocator(preview).getByText("本月销售"));
  await expect.element(diff).not.toBeInTheDocument();
  await userEvent.click(page.getByTitle("切换版本"));
  await userEvent.click(compare);
  await expect.element(diff).toBeVisible();
  await userEvent.click(page.getByTitle("切换版本"));
  await userEvent.click(page.getByRole("menuitemradio", { name: /^v2\b/ }));
  await expect.element(diff).not.toBeInTheDocument();
});

test("JSX 编译失败也能填入修复草稿", async () => {
  await render(["export default function App() { return <div>"], "jsx");
  await expect.element(fix).toBeVisible();
  await userEvent.click(fix);
  await expect
    .poll(() => (page.getByRole("combobox").element() as HTMLTextAreaElement).value)
    .toContain("转换 JSX 失败");
});
