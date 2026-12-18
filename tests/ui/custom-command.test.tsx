import { fake } from "./mount";
import { afterEach, expect, test } from "vitest";
import { expandCustom } from "../../src/cli";
import { put, useDisk } from "./disk";

afterEach(() => {
  for (const key of ["native", "list_dir", "find_file", "read_text", "run_shell"]) delete fake.on[key];
});

test("项目命令只替换模板占位符，参数里的美元符号原样保留", async () => {
  useDisk();
  put("/work/.claude/commands/print.md", "全部：$ARGUMENTS\n第一个：$1");
  expect(await expandCustom("/print $& $$ $2", "/work")).toBe("全部：$& $$ $2\n第一个：$&");
});
