import { expect, test } from "vitest";
import { buildRemoteMcpCommand, parseRemoteMcp } from "../../src/mcp";

test("旧版远程命令还原网址；不吞掉手写命令的额外参数", () => {
  const url = "https://example.org/mcp?a=1&b=2";
  const cmd = `npx -y mcp-remote "${url}"`;
  expect(parseRemoteMcp(cmd)).toEqual({ url, headers: [] });
  expect(parseRemoteMcp(`${cmd} --transport sse-only`)).toBeNull();
  expect(parseRemoteMcp("npx -y other")).toBeNull();
});

test.each([false, true])("远程参数保留引号、中文和分隔符（Windows: %s）", (win) => {
  const url = "https://example.org/项目 A?a=1&b=2";
  const headers = [
    { key: "X-Name", value: '甲 "乙" & ?' },
    { key: "X-Other", value: "a: b" },
  ];
  const cmd = buildRemoteMcpCommand(url, headers, win);
  const quoted = win ? '""乙""' : '\\"乙\\"';
  expect(cmd).toBe(`npx -y mcp-remote "${url}" --header "X-Name: 甲 ${quoted} & ?" --header "X-Other: a: b"`);
  expect(parseRemoteMcp(cmd, win)).toEqual({ url, headers });
});

test("Windows：% 写到引号外，cmd 不会把 %PATH% 换成本机的值", () => {
  expect(
    buildRemoteMcpCommand("https://example.org/mcp", [{ key: "Authorization", value: "Bearer a%PATH%b" }], true),
  ).toBe('npx -y mcp-remote "https://example.org/mcp" --header "Authorization: Bearer a"%"PATH"%"b"');
  // 网址里的百分号编码同样处理，编辑时还原成原样
  const url = "https://example.org/mcp?q=a%20b";
  expect(buildRemoteMcpCommand(url, [], true)).toBe('npx -y mcp-remote "https://example.org/mcp?q=a"%"20b"');
  expect(parseRemoteMcp(buildRemoteMcpCommand(url, [], true), true)).toEqual({ url, headers: [] });
});

test("Windows：早先没转义 % 的已存命令照样能还原", () => {
  expect(parseRemoteMcp('npx -y mcp-remote "https://example.org/?q=a%20b" --header "X: a\\%b"', true)).toEqual({
    url: "https://example.org/?q=a%20b",
    headers: [{ key: "X", value: "a\\%b" }],
  });
});

test.each([false, true])("请求头里的特殊字符生成后能原样还原（Windows: %s）", (win) => {
  const chars = ['"', "%", "\\", "$", "`", "^", "!", "&", " ", "中", ":", "a"];
  let seed = 7;
  const pick = () => chars[(seed = (seed * 48271) % 2147483647) % chars.length];
  for (let i = 0; i < 500; i++) {
    const value = Array.from({ length: 1 + (i % 9) }, pick).join("");
    const key = i % 3 ? "X-Key" : "X\\\\";
    const cmd = buildRemoteMcpCommand("https://example.org/mcp", [{ key, value }], win);
    expect(parseRemoteMcp(cmd, win), cmd).toEqual({ url: "https://example.org/mcp", headers: [{ key, value }] });
  }
});
