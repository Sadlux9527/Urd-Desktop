import { expect, test } from "vitest";
import "../../src/theme";
import "../../src/tokens.css";
import "../../src/styles.css";
import "../../src/styles/sidebar.css";

// 只替换浏览器提供的遮挡状态，样式计算和动画都由浏览器执行。
function hiddenPage(body: (visible: (shown: boolean) => void, host: HTMLElement) => void) {
  const descriptor = Object.getOwnPropertyDescriptor(document, "hidden");
  const visible = (shown: boolean) => {
    Object.defineProperty(document, "hidden", { configurable: true, value: !shown });
    document.dispatchEvent(new Event("visibilitychange"));
  };
  const host = document.createElement("div");
  document.body.append(host);
  try {
    body(visible, host);
  } finally {
    host.remove();
    if (descriptor) Object.defineProperty(document, "hidden", descriptor);
    else Reflect.deleteProperty(document, "hidden");
    document.dispatchEvent(new Event("visibilitychange"));
  }
}

test("遮挡时回答、轮次导航和侧栏直接显示，回到窗口后恢复动效", () => {
  hiddenPage((visible, host) => {
    visible(false);
    host.innerHTML = `
      <div class="chat-wrap" style="width: 1100px">
        <div class="chat"><div class="m arrive">回答</div></div>
        <div class="turn-rail"><span class="turn-rail-mark" data-current></span></div>
      </div>
      <div class="conv"><i class="run"></i></div>`;
    const row = host.querySelector(".m")!,
      status = host.querySelector(".run")!,
      conv = status.parentElement!;
    const mark = host.querySelector(".turn-rail-mark")!;
    const markStyle = () => getComputedStyle(mark, "::before");
    const names = () => [row, status].map((el) => getComputedStyle(el).animationName);
    expect(names()).toEqual(["none", "none"]);
    expect(getComputedStyle(row).opacity).toBe("1");
    expect(getComputedStyle(conv).transitionProperty).toBe("none");
    expect(markStyle().transform).toBe("none");
    expect(markStyle().transitionProperty).toBe("none");
    visible(true);
    expect(names()).toEqual(["enter", "status-breathe"]);
    expect(markStyle().transitionProperty).toContain("transform");
    expect(getComputedStyle(conv).transitionProperty).not.toBe("none");
  });
});

// 长跑里顶栏的用量条、额度圈和输入框每收一段回答就变一次，遮挡时 WebKit 给每次变化留一个过渡对象。
// 所以遮挡时整页都不跑过渡和动画；对话框外壳靠 animationend 卸载，照常跑。
test("遮挡时顶栏和输入框也不跑过渡，对话框照常收尾", () => {
  hiddenPage((visible, host) => {
    visible(false);
    host.innerHTML = `
      <div class="bar-right">
        <div class="ctx-bar"><i style="width: 40%"></i></div>
        <button class="meter-ring"><svg><circle class="meter-fill"></circle></svg></button>
      </div>
      <div class="composer-wrap"><div class="composer inline"><div class="input-box"></div></div></div>
      <div class="dlg-host" data-leaving><div class="dlg"></div></div>`;
    const moving = [".ctx-bar i", ".meter-fill", ".input-box"].map((s) => host.querySelector(s)!);
    const leaving = host.querySelector(".dlg-host")!;
    expect(moving.map((el) => getComputedStyle(el).transitionProperty)).toEqual(["none", "none", "none"]);
    expect(getComputedStyle(leaving).animationName).toBe("fade-out");
    visible(true);
    expect(moving.map((el) => getComputedStyle(el).transitionProperty)).toEqual([
      "width",
      "stroke-dasharray",
      "border-color, box-shadow",
    ]);
  });
});
