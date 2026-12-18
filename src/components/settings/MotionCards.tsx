import { WaitDots } from "../WaitDots";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useUiPrefs, type MessageEnter, type RunningStyle } from "../../ui-prefs";
import { motionMs, motionReduced } from "../../motion";
import { Sweep } from "../Motion";

// ---- 动效预览卡（DSH settings-cards + shared/preview-cards）：一张卡一个选项，点卡就是选；卡里的样例照这个选项的样子动 ----

/** 每 everyMs 走一步，走到 steps 回到 0；页面藏起来或 hold() 为真时停在原地（DSH use-preview-step） */
function usePreviewStep(everyMs: number, steps: number, hold?: () => boolean) {
  const [step, setStep] = useState(0);
  useEffect(() => {
    setStep(0);
    const t = window.setInterval(() => {
      if (document.hidden || hold?.()) return;
      setStep((s) => (s + 1 >= steps ? 0 : s + 1));
    }, everyMs);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [everyMs, steps]);
  return step;
}

interface CardOpt<V extends string> {
  value: V;
  label: string;
  content: React.ReactNode;
  attrs?: Record<string, string | undefined>;
}

function PreviewCards<V extends string>({
  label,
  cardClass,
  options,
  value,
  onPick,
  showLabels,
  pickerRef,
}: {
  label: string;
  cardClass: string;
  options: CardOpt<V>[];
  value: V;
  onPick: (v: V) => void;
  showLabels?: boolean;
  pickerRef?: React.Ref<HTMLDivElement>;
}) {
  return (
    <div className="pv-picker" role="group" aria-label={label} ref={pickerRef}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          className={"pv-card " + cardClass}
          {...o.attrs}
          data-active={o.value === value ? "" : undefined}
          aria-pressed={o.value === value}
          aria-label={o.label}
          onClick={() => {
            if (o.value !== value) onPick(o.value);
          }}
        >
          {showLabels && <span className="pv-label">{o.label}</span>}
          {o.content}
        </button>
      ))}
    </div>
  );
}

function RevealPicker() {
  const on = useUiPrefs((s) => s.chatReveal);
  const setOn = useUiPrefs((s) => s.setChatReveal);
  const chars = Array.from("新到的字先淡后实");
  const period = motionMs("--dsh-claude-period-preview-reveal", 4000);
  const arrival = Math.round(period * 0.45);
  const gap = Math.max(1, Math.round(arrival / chars.length));
  const steps = chars.length + Math.max(0, Math.round((period - arrival) / gap));
  const shown = Math.min(usePreviewStep(gap, steps), chars.length);
  const sample = (
    <span className="pv-reveal-sample" aria-hidden="true">
      {chars.map((c, i) => (
        <span key={i} className="pv-reveal-piece" data-in={i < shown ? "" : undefined}>
          {c}
        </span>
      ))}
    </span>
  );
  return (
    <PreviewCards<"on" | "off">
      label="流式新字"
      cardClass="pv-reveal"
      showLabels
      value={on ? "on" : "off"}
      onPick={(v) => setOn(v === "on")}
      options={[
        { value: "on", label: "淡入", content: sample, attrs: { "data-fade": "" } },
        { value: "off", label: "直接出现", content: sample },
      ]}
    />
  );
}

const ENTER_TEXTS = ["帮我看看这个报错", "顺手补一下测试", "提交一下"];

function EnterPicker() {
  const mode = useUiPrefs((s) => s.messageEnter);
  const setMode = useUiPrefs((s) => s.setMessageEnter);
  const picker = useRef<HTMLDivElement>(null);
  // 减弱动效时卡停在已有的两条上，不冒出没有入场的新消息（DSH hold: motionReduced）
  const step = usePreviewStep(
    motionMs("--dsh-claude-period-preview-enter", 2600),
    Number.MAX_SAFE_INTEGER,
    motionReduced,
  );
  const shown: number[] = [];
  for (let id = Math.max(0, step - 1); id <= step + 1; id++) shown.push(id);
  const first = useRef(true);
  // 新消息已经把列顶上去一行：先无过渡压回原位，再放开让它滑上去（FLIP）
  useLayoutEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    for (const stack of picker.current?.querySelectorAll<HTMLElement>(".pv-enter-stack") ?? []) {
      const row = parseFloat(getComputedStyle(stack).getPropertyValue("--pv-enter-row")) || 28;
      stack.style.transition = "none";
      stack.style.transform = `translateY(${row}px)`;
      void stack.offsetWidth;
      stack.style.transition = "";
      stack.style.transform = "";
    }
  }, [step]);
  const sample = (
    <span className="pv-enter-sample" aria-hidden="true">
      <span className="pv-enter-stack">
        {shown.map((id, at) => (
          <span key={id} className="pv-enter-bubble" data-standing={at < shown.length - 1 ? "" : undefined}>
            {ENTER_TEXTS[id % ENTER_TEXTS.length]}
          </span>
        ))}
      </span>
    </span>
  );
  return (
    <PreviewCards<MessageEnter>
      label="发送消息入场"
      cardClass="pv-enter"
      showLabels
      value={mode}
      onPick={setMode}
      pickerRef={picker}
      options={[
        { value: "grow", label: "在原地长出来", content: sample, attrs: { "data-enter": "grow" } },
        { value: "flight", label: "从输入框飞上来", content: sample, attrs: { "data-enter": "flight" } },
      ]}
    />
  );
}

function OngoingPicker() {
  const style = useUiPrefs((s) => s.runningStyle);
  const setStyle = useUiPrefs((s) => s.setRunningStyle);
  const opt = (v: RunningStyle, label: string): CardOpt<RunningStyle> => ({
    value: v,
    label,
    content: (
      <>
        <span className="pv-label">{label}</span>
        <span className={"conv pv-ongoing-sample" + (v === "shimmer" ? " is-shimmer" : "")} aria-hidden="true">
          <span className="t">后台对话示例</span>
          {v === "breathe" && <span className="run" />}
          {v === "ring" && <span className="run-ring" />}
        </span>
      </>
    ),
  });
  return (
    <PreviewCards<RunningStyle>
      label="进行中对话的动效"
      cardClass="pv-ongoing"
      value={style}
      onPick={setStyle}
      options={[opt("breathe", "灰色呼吸"), opt("ring", "转圈"), opt("shimmer", "扫光")]}
    />
  );
}

export function MotionCards() {
  return (
    <>
      <div className="set-block">
        <div className="set-t">进行中对话的动效</div>
        <OngoingPicker />
      </div>
      <div className="set-block">
        <div className="set-t">流式新字</div>
        <div className="set-d pv-reduced-note">当前动效档位为「减弱」，这项暂不生效</div>
        <RevealPicker />
      </div>
      <div className="set-block">
        <div className="set-t">发送消息入场</div>
        <div className="set-d pv-reduced-note">当前动效档位为「减弱」，这项暂不生效</div>
        <EnterPicker />
      </div>
      <div className="set-block">
        <div className="set-t">等待行与运行中摘要</div>
        <div className="pv-picker">
          <div className="pv-card pv-motion">
            <span className="pv-label">等待圆点</span>
            <span className="pv-wait">
              <WaitDots demo />
              <span>正在思考</span>
            </span>
          </div>
          <div className="pv-card pv-motion">
            <span className="pv-label">扫光带</span>
            <span className="steps running">
              <Sweep className="steps-sum" text="运行 3 条命令" />
            </span>
          </div>
        </div>
      </div>
    </>
  );
}
