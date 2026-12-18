import { chat, conv, fake, list, show } from "./mount";
import { afterEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Composer } from "../../src/components/Composer";
import { useC2 } from "../../src/store";

const state = () => useC2.getState();
const input = page.getByRole("combobox");
const menu = page.getByRole("listbox", { name: "补全" });
const gate = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve: (value: T) => resolve(value) };
};

afterEach(() => {
  delete fake.on.list_dir;
  delete fake.on.read_text;
});

test("M21: ArrowDown explicitly selects a conflicting slash command; Shift+Tab stays available", async () => {
  fake.on.list_dir = ({ rel }: any) => (rel === ".claude/commands" ? [["plan-review.md", false]] : []);
  fake.on.read_text = () => "Project command";
  await list(conv("commands", "Commands", { folder: "/probe-commands" }));
  state().open("commands");
  await show(<Composer />);
  await userEvent.fill(input, "/plan");
  await expect.element(menu.getByRole("option", { name: /plan-review/ })).toBeVisible();
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(menu.getByRole("option", { name: /plan-review/ })).toHaveAttribute("aria-selected", "true");
  await userEvent.keyboard("{Enter}");
  await expect.element(input).toHaveValue("/plan-review ");
  expect(state().planBy.commands).not.toBe(true);
  await userEvent.fill(input, "/");
  await expect.element(menu).toBeVisible();
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
  await expect.element(menu).not.toBeInTheDocument();
  expect(state().planBy.commands).toBe(true);
});

for (const scenario of ["blur", "switch"] as const)
  test(`M21: delayed file completion is discarded after ${scenario}`, async () => {
    const pending = gate<[string, boolean][]>();
    let started = false;
    fake.on.list_dir = ({ root }: any) => {
      if (root !== `/probe-${scenario}`) return [];
      started = true;
      return pending.promise;
    };
    await list(conv(scenario, scenario, { folder: `/probe-${scenario}` }), conv("elsewhere"));
    state().open(scenario);
    await show(
      <>
        <button type="button">outside</button>
        <Composer />
      </>,
    );
    await userEvent.fill(input, "@old");
    await expect.poll(() => started).toBe(true);
    if (scenario === "switch") {
      state().open("elsewhere");
      await expect.element(input).toHaveValue("");
    } else {
      await userEvent.click(page.getByRole("button", { name: "outside" }));
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    pending.resolve([["old-file.ts", false]]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await expect.element(menu.getByRole("option", { name: /old-file/ })).not.toBeInTheDocument();
  });

test("M21: keyboard selection remains explicit when it wraps back to the first item", async () => {
  fake.on.list_dir = ({ rel }: any) => (rel === ".claude/commands" ? [["plan-review.md", false]] : []);
  fake.on.read_text = () => "Project command";
  await list(conv("wrap", "Commands", { folder: "/probe-wrap" }));
  state().open("wrap");
  await show(<Composer />);
  await userEvent.fill(input, "/plan");
  await expect.element(menu.getByRole("option", { name: /plan-review/ })).toBeVisible();
  await userEvent.keyboard("{ArrowDown}{ArrowUp}{Enter}");
  await expect.element(input).toHaveValue("/plan ");
  expect(state().planBy.wrap).not.toBe(true);
});
