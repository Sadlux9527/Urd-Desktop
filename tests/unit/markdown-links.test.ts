// 回答里的 markdown 链接指向本机文件：做成 local-link（点了在右侧打开或用默认程序打开），网址照旧是网页链接。
import { expect, test } from "vitest";
import { md } from "../../src/markdown";
import { IS_WIN } from "../../src/paths";
import { useC2 } from "../../src/store";

/** 在这个项目文件夹里跑 fn，跑完换回去 */
function inFolder(folder: string, fn: () => void) {
  const was = useC2.getState();
  useC2.setState({ current: null, folder });
  try {
    fn();
  } finally {
    useC2.setState({ current: was.current, folder: was.folder });
  }
}

const link = (source: string) => {
  const root = document.createElement("div");
  root.innerHTML = md(source);
  return root.querySelector("a")!;
};

test.each([
  ["[sorted.txt](src/sorted.txt)", "src/sorted.txt", undefined],
  ["[说明](./README.md)", "README.md", undefined],
  ["[第 3 行](src/a.ts:3)", "src/a.ts", "3"],
  ["[有空格的](docs/%E8%AF%B4%E6%98%8E.md)", "docs/说明.md", undefined],
  ["[绝对路径](/Users/me/app/sorted.txt)", "/Users/me/app/sorted.txt", undefined],
  ["[file 网址](file:///Users/me/app/sorted.txt)", "/Users/me/app/sorted.txt", undefined],
])("项目里的文件链接做成本机链接：%s", (source, path, line) =>
  inFolder("/Users/me/app", () => {
    const a = link(source);
    expect(a.classList.contains("local-link")).toBe(true);
    expect(a.dataset.path).toBe(path);
    expect(a.dataset.line).toBe(line);
    expect(a.hasAttribute("href")).toBe(false);
  }),
);

test.each([
  ["[官网](https://example.com/a.html)", "https://example.com/a.html"],
  ["[上面](#install)", "#install"],
  ["[写信](mailto:me@example.com)", "mailto:me@example.com"],
  ["[指南](docs/guide)", "docs/guide"],
  // 网页的根相对链接不是本机路径
  ["[API](/api/v1)", "/api/v1"],
  ["[手册](/docs/guide.pdf)", "/docs/guide.pdf"],
])("网址、锚点、没有扩展名的不算文件：%s", (source, href) => {
  const a = link(source);
  expect(a.classList.contains("local-link")).toBe(false);
  expect(a.getAttribute("href")).toBe(href);
});

test("云端对话的项目在容器里：项目文件夹里的、/tmp 这类常见开头的是本机链接，网页根相对链接不是", () =>
  inFolder("/home/claude/repo", () => {
    expect(link("[a.ts](/home/claude/repo/src/a.ts)").dataset.path).toBe("/home/claude/repo/src/a.ts");
    expect(link("[日志](/tmp/run.log)").dataset.path).toBe("/tmp/run.log");
    expect(link("[别处](/home/claude/other/a.ts)").classList.contains("local-link")).toBe(false);
    expect(link("[手册](/docs/guide.pdf)").classList.contains("local-link")).toBe(false);
  }));

test("同一段字换了项目文件夹重新认：在这个项目里是本机链接，到别的项目里不是", () => {
  const source = "[配置](/home/claude/repo/app.toml)";
  inFolder("/home/claude/repo", () => expect(link(source).classList.contains("local-link")).toBe(true));
  inFolder(IS_WIN ? "C:\\work\\app" : "/Users/me/app", () =>
    expect(link(source).classList.contains("local-link")).toBe(false),
  );
});

test.runIf(IS_WIN)("Windows 上的本机项目：/ 开头的不是本机路径，盘符开头的是", () =>
  inFolder("C:\\work\\app", () => {
    expect(link("[日志](/tmp/run.log)").classList.contains("local-link")).toBe(false);
    expect(link("[a](C:/work/app/a.ts)").dataset.path).toBe("C:/work/app/a.ts");
  }),
);
