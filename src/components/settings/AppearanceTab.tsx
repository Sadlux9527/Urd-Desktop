import { ChevronDownIcon } from "../icons";
import { useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { isCoreMode } from "../../bridge";
import {
  useUiPrefs,
  type ChatWidth,
  type ComposerGap,
  type SidebarCollapsedMode,
  type SidebarDensity,
  type SidebarEntryId,
  type SidebarStatusSide,
} from "../../ui-prefs";
import { keys } from "../../paths";
import {
  PALETTES,
  PROSE_SONG_STACK,
  contrastRatio,
  resolveCssColor,
  resolveCssHex,
  updateTheme,
  useTheme,
  type Appearance,
  type BrandMode,
  type CodeFont,
  type CustomColors,
  type Motion,
  type ProseFont,
  type Theme,
  type UiFont,
} from "../../theme";
import { saveHomePrefs, useHomePrefs, type HomeLayout } from "../Home";
import { PopItem, Popover, Segments, Switch, menuKeys } from "../ui";
import { useC2 } from "../../store";
import type { AppearanceSubTab } from "../../settings-index";
import { SettingRow } from "./SettingRow";
import { MotionCards } from "./MotionCards";

// ---- 2. 外观与动效（DSH settings-cards / settings-brand / typeface-cards / settings-zoom 风格） ----
const COLOR_FIELDS: { key: keyof CustomColors; label: string; varName: string; against: string; minRatio: number }[] = [
  { key: "accent", label: "强调色", varName: "--accent", against: "--canvas", minRatio: 3.0 },
  { key: "canvas", label: "背景色", varName: "--canvas", against: "--ink", minRatio: 4.5 },
  { key: "ink", label: "正文色", varName: "--ink", against: "--canvas", minRatio: 4.5 },
  { key: "codeInk", label: "行内代码色", varName: "--code-ink", against: "--surface", minRatio: 4.5 },
  { key: "link", label: "链接色", varName: "--link", against: "--canvas", minRatio: 4.5 },
];

type FontOpt<T extends string> = { value: T; label: string; desc: string; family: string };

const PROSE_OPTS: FontOpt<ProseFont>[] = [
  { value: "serif", label: "Anthropic 衬线", desc: "长文阅读衬线体", family: "var(--dsh-claude-font-serif)" },
  {
    value: "serif-song",
    label: "衬线 + 中文宋体",
    desc: "英文 Anthropic 衬线，中文思源宋体（没装则用系统宋体）",
    family: PROSE_SONG_STACK,
  },
  { value: "sans", label: "无衬线", desc: "与界面一致的现代无衬线", family: "var(--dsw-font-family)" },
  {
    value: "system",
    label: "系统默认",
    desc: "苹方 / SF Pro 原生体",
    family: "-apple-system,BlinkMacSystemFont,'PingFang SC',sans-serif",
  },
];
const UI_OPTS: FontOpt<UiFont>[] = [
  { value: "default", label: "Anthropic Sans", desc: "默认 Claude 界面无衬线", family: "var(--dsw-font-family)" },
  {
    value: "inter",
    label: "Inter",
    desc: "紧凑清晰的几何无衬线",
    family: "'Claude Style Inter',-apple-system,'PingFang SC',sans-serif",
  },
  {
    value: "system",
    label: "系统默认",
    desc: "SF Pro / 苹方原生体",
    family: "-apple-system,BlinkMacSystemFont,'SF Pro Text','PingFang SC',sans-serif",
  },
];
const CODE_OPTS: FontOpt<CodeFont>[] = [
  { value: "anthropic", label: "Anthropic Mono", desc: "默认等宽代码体", family: "var(--dsh-claude-font-code)" },
  {
    value: "jetbrains",
    label: "JetBrains Mono",
    desc: "高辨识度编程等宽体",
    family: "'JetBrains Mono',ui-monospace,'SF Mono',Menlo,monospace",
  },
  {
    value: "system",
    label: "系统等宽",
    desc: "SF Mono / Menlo 原生体",
    family: "ui-monospace,'SF Mono',Menlo,Monaco,monospace",
  },
];

function TypefaceCard<T extends string>({
  roleLabel,
  sampleTitle,
  sampleSub,
  value,
  options,
  onChange,
}: {
  roleLabel: string;
  sampleTitle: string;
  sampleSub: string;
  value: T;
  options: FontOpt<T>[];
  onChange: (v: T) => void;
}) {
  const btn = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const cur = options.find((o) => o.value === value) || options[0];

  return (
    <>
      <button
        ref={btn}
        type="button"
        className={"dsh-card tf-card" + (open ? " is-open" : "")}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <div className="tf-stage" style={{ fontFamily: cur.family }}>
          <div className="tf-sample-title">{sampleTitle}</div>
          <div className="tf-sample-sub">{sampleSub}</div>
        </div>
        <div className="tf-foot">
          <div className="tf-meta">
            <span className="tf-role">{roleLabel}</span>
            <span className="tf-name">{cur.label}</span>
          </div>
          <ChevronDownIcon size={12} className="tf-chev" />
        </div>
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={btn} side="below-left" label={roleLabel}>
        <div role="menu" className="pop-body" onKeyDown={menuKeys}>
          <div className="pop-label">{roleLabel}</div>
          {options.map((o) => (
            <PopItem
              key={o.value}
              tick={o.value === value}
              desc={o.desc}
              onClick={() => {
                onChange(o.value);
                setOpen(false);
              }}
            >
              <span style={{ fontFamily: o.family }}>{o.label}</span>
            </PopItem>
          ))}
        </div>
      </Popover>
    </>
  );
}

/** DSH settings-zoom.css 风格：窄数字框 + % 后缀 + 静默「恢复默认」 + 悬停/聚焦上浮滑块 */
function ZoomControl({
  value,
  min,
  max,
  step,
  label,
  onChange,
}: {
  value: number;
  min: number;
  max: number;
  step: number;
  label: string;
  onChange: (v: number) => void;
}) {
  const pct = Math.round(value * 100);
  const [draft, setDraft] = useState(String(pct));
  useEffect(() => {
    setDraft(String(pct));
  }, [pct]);

  const commit = (raw: string) => {
    const n = Number(raw);
    if (!Number.isFinite(n)) {
      setDraft(String(pct));
      return;
    }
    const clamped = Math.min(max, Math.max(min, Math.round(n / (step * 100)) * step));
    onChange(Number(clamped.toFixed(2)));
    setDraft(String(Math.round(clamped * 100)));
  };

  return (
    <div className="zoom-ctl">
      {value !== 1 && (
        <button type="button" className="zoom-reset" onClick={() => onChange(1)}>
          恢复默认
        </button>
      )}
      <div className="zoom-field">
        <input
          type="text"
          inputMode="numeric"
          aria-label={label}
          value={draft}
          onChange={(e) => setDraft(e.target.value.replace(/[^\d]/g, ""))}
          onBlur={() => commit(draft)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commit(draft);
              (e.currentTarget as HTMLInputElement).blur();
            }
            if (e.key === "ArrowUp") {
              e.preventDefault();
              onChange(Math.min(max, Number((value + step).toFixed(2))));
            }
            if (e.key === "ArrowDown") {
              e.preventDefault();
              onChange(Math.max(min, Number((value - step).toFixed(2))));
            }
          }}
        />
        <span className="zoom-unit" aria-hidden="true">
          %
        </span>
        <div className="zoom-pop" role="presentation">
          <span className="zoom-end">{Math.round(min * 100)}%</span>
          <input
            type="range"
            min={min}
            max={max}
            step={step}
            value={value}
            aria-label={`${label}滑块`}
            onChange={(e) => onChange(Number(e.target.value))}
          />
          <span className="zoom-end">{Math.round(max * 100)}%</span>
        </div>
      </div>
    </div>
  );
}

type LookPage = AppearanceSubTab;
const LOOK_PAGES: { value: LookPage; label: string }[] = [
  { value: "theme", label: "主题" },
  { value: "type", label: "文字" },
  { value: "home", label: "首页与动效" },
  { value: "side", label: "侧栏与品牌" },
  { value: "chat", label: "对话与输入" },
];

const isLookPage = (v?: string): v is LookPage => LOOK_PAGES.some((p) => p.value === v);

export function AppearanceTab() {
  const target = useC2((s) => s.settingsTarget);
  const [sub, setSub] = useState<LookPage>(() => (isLookPage(target?.sub) ? target.sub : "theme"));
  // 从 ⌘K 指过来的：这一次渲染就切到那个子页，设置窗口随后才找得到要滚到的那一项
  const [seen, setSeen] = useState(target?.seq);
  if (target?.seq !== seen) {
    setSeen(target?.seq);
    if (isLookPage(target?.sub)) setSub(target.sub);
  }
  const theme = useTheme();
  const [ratios, setRatios] = useState<Record<string, number | null>>({});
  const [resolvedHex, setResolvedHex] = useState<Record<string, string>>({});
  const homePrefs = useHomePrefs();

  const update = (patch: Partial<Theme>, flip = false) => {
    updateTheme(patch, flip);
  };

  const setCustom = (key: keyof CustomColors, val: string | undefined) => {
    const custom = { ...theme.custom };
    if (!val) delete custom[key];
    else custom[key] = val;
    update({ custom });
  };

  useEffect(() => {
    const r: Record<string, number | null> = {};
    const h: Record<string, string> = {};
    const canvasRgb = resolveCssColor("--canvas");
    for (const f of COLOR_FIELDS) {
      r[f.key] = contrastRatio(resolveCssColor(f.varName), resolveCssColor(f.against), canvasRgb);
      h[f.key] = resolveCssHex(f.varName);
    }
    setRatios(r);
    setResolvedHex(h);
  }, [theme]);

  return (
    <div className="set-pane">
      <Segments<LookPage> label="外观分类" value={sub} onChange={setSub} options={LOOK_PAGES} />

      {sub === "theme" && (
        <>
          <SettingRow title="外观模式">
            <Segments<Appearance>
              small
              label="外观模式"
              value={theme.appearance}
              onChange={(a) => update({ appearance: a }, true)}
              options={[
                { value: "system", label: "跟随系统" },
                { value: "light", label: "浅色" },
                { value: "dark", label: "深色" },
              ]}
            />
          </SettingRow>
          <div className="set-block">
            <div className="set-t">配色方案</div>
            <div className="pal-grid" role="radiogroup" aria-label="配色方案">
              {PALETTES.map((p) => {
                const active = theme.palette === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    className={"dsh-card pal-card" + (active ? " is-active" : "")}
                    onClick={() => update({ palette: p.id }, true)}
                  >
                    <div className="pal-swatches" aria-hidden="true">
                      {p.swatches.map((hex, i) => (
                        <span key={i} className="pal-disc" style={{ color: hex }} />
                      ))}
                    </div>
                    <div className="pal-name">{p.name}</div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="set-block">
            <div className="set-head-row">
              <div>
                <div className="set-t">自定义颜色</div>
                <div className="set-d">改当前配色里的某个颜色，看不清的会标黄</div>
              </div>
              {Object.keys(theme.custom).length > 0 && (
                <button type="button" className="p-btn" onClick={() => update({ custom: {} })}>
                  恢复预设
                </button>
              )}
            </div>
            <div className="color-grid">
              {COLOR_FIELDS.map((f) => {
                const val = theme.custom[f.key] || "";
                const ratio = ratios[f.key];
                const low = ratio != null && ratio < f.minRatio;
                return (
                  <div key={f.key} className="color-row">
                    <span className="color-name">{f.label}</span>
                    <input
                      type="color"
                      value={val || resolvedHex[f.key] || "#d97757"}
                      aria-label={f.label}
                      onChange={(e) => setCustom(f.key, e.target.value)}
                    />
                    <input
                      type="text"
                      className="color-hex"
                      value={val}
                      placeholder="预设"
                      onChange={(e) => setCustom(f.key, e.target.value.trim() || undefined)}
                    />
                    <span className={"contrast-tag" + (low ? " warn" : "")} title={`建议至少 ${f.minRatio}:1`}>
                      {ratio != null ? `${ratio.toFixed(1)}:1${low ? " 偏低" : ""}` : "—"}
                    </span>
                    {val && (
                      <button type="button" className="p-btn" onClick={() => setCustom(f.key, undefined)}>
                        重置
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}

      {sub === "type" && (
        <>
          <div className="set-block">
            <div className="set-t">字体</div>
            <div className="set-d">点卡片换字体</div>
            <div className="tf-grid">
              <TypefaceCard
                roleLabel="正文字体"
                sampleTitle="Aa 正文"
                sampleSub="清晰自然的长文节奏"
                value={theme.proseFont}
                options={PROSE_OPTS}
                onChange={(proseFont) => update({ proseFont })}
              />
              <TypefaceCard
                roleLabel="界面字体"
                sampleTitle="Aa 界面"
                sampleSub="按钮、侧栏与控件"
                value={theme.uiFont}
                options={UI_OPTS}
                onChange={(uiFont) => update({ uiFont })}
              />
              <TypefaceCard
                roleLabel="代码字体"
                sampleTitle="fn() {}"
                sampleSub="const ok = true;"
                value={theme.codeFont}
                options={CODE_OPTS}
                onChange={(codeFont) => update({ codeFont })}
              />
            </div>
          </div>
          <SettingRow title="页面缩放" desc="整个界面一起放大缩小">
            <ZoomControl
              label="页面缩放"
              value={theme.zoom}
              min={0.85}
              max={1.25}
              step={0.05}
              onChange={(zoom) => update({ zoom })}
            />
          </SettingRow>
          <SettingRow title="界面字号" desc="只改文字大小">
            <ZoomControl
              label="界面字号"
              value={theme.fontScale}
              min={0.9}
              max={1.2}
              step={0.05}
              onChange={(fontScale) => update({ fontScale })}
            />
          </SettingRow>
        </>
      )}

      {sub === "side" && (
        <>
          <SidebarSettingsSection />
          <BrandSection theme={theme} update={update} />
        </>
      )}
      {sub === "chat" && <ChatComposerSettingsSection />}

      {sub === "home" && (
        <>
          <SettingRow title="新对话页版面" desc="概览有用量和活跃热力图，经典只有居中的输入框">
            <Segments<HomeLayout>
              small
              label="新对话页版面"
              value={homePrefs.layout}
              onChange={(layout) => saveHomePrefs({ layout })}
              options={[
                { value: "studio", label: "概览版面" },
                { value: "classic", label: "经典居中" },
              ]}
            />
          </SettingRow>
          <SettingRow title="新对话页水波纹背景" desc="鼠标经过时泛起点阵波纹">
            <Switch on={homePrefs.ripple} onChange={(v) => saveHomePrefs({ ripple: v })} label="新对话页水波纹背景" />
          </SettingRow>
          <SettingRow title="动效档位" desc="「减弱」会关掉大部分动画">
            <Segments<Motion>
              small
              label="动效档位"
              value={theme.motion}
              onChange={(motion) => update({ motion })}
              options={[
                { value: "system", label: "随系统" },
                { value: "reduced", label: "减弱" },
                { value: "always", label: "总是" },
              ]}
            />
          </SettingRow>
          <MotionCards />
        </>
      )}
    </div>
  );
}

/** 把选中的本地图片按最长边压缩成 data URL，避免塞爆 localStorage */
function readImageDataUrl(file: File, maxEdge: number, mime: "image/png" | "image/jpeg"): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const scale = Math.min(1, maxEdge / Math.max(img.width || 1, img.height || 1));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const cv = document.createElement("canvas");
        cv.width = w;
        cv.height = h;
        const ctx = cv.getContext("2d");
        if (!ctx) {
          reject(new Error("canvas 不可用"));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(mime === "image/jpeg" ? cv.toDataURL(mime, 0.82) : cv.toDataURL(mime));
      } catch (e) {
        reject(e);
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("图片读取失败"));
    };
    img.src = url;
  });
}

// ---- 品牌（DSH brand） ----
function BrandSection({
  theme,
  update,
}: {
  theme: Theme;
  update: (patch: Partial<Theme>, withFlip?: boolean) => void;
}) {
  const brandFile = useRef<HTMLInputElement>(null);
  const brandMode: BrandMode = theme.brandMode || "default";
  return (
    <>
      <h3>品牌</h3>
      <SettingRow title="侧栏品牌栏" desc="侧栏最上面那一行">
        <Segments<BrandMode>
          small
          label="侧栏品牌栏"
          value={brandMode}
          onChange={(m) => update({ brandMode: m })}
          options={[
            { value: "default", label: "Urd" },
            { value: "custom", label: "自定义" },
            { value: "hidden", label: "隐藏" },
          ]}
        />
      </SettingRow>
      {brandMode === "custom" && (
        <div className="set-block">
          <div className="brand-row">
            {theme.brandIcon && <img className="brand-custom-img" src={theme.brandIcon} alt="" />}
            <input
              type="text"
              className="dlg-input"
              placeholder="品牌名称（如 My Studio）"
              value={theme.brandName || ""}
              onChange={(e) => update({ brandName: e.target.value })}
            />
            <button type="button" className="p-btn" onClick={() => brandFile.current?.click()}>
              选图标…
            </button>
            {theme.brandIcon && (
              <button type="button" className="p-btn" onClick={() => update({ brandIcon: undefined })}>
                清除图标
              </button>
            )}
            <input
              ref={brandFile}
              type="file"
              accept="image/*"
              hidden
              onChange={async (e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (!f) return;
                try {
                  update({ brandIcon: await readImageDataUrl(f, 128, "image/png") });
                } catch {
                  /* ignore */
                }
              }}
            />
          </div>
        </div>
      )}
    </>
  );
}

// ---- 侧栏设置（密度 + 状态点位置 + 收起方式 + 悬停预览 + 快捷入口，同步 Sidebar.tsx） ----
function SidebarSettingsSection() {
  const { density, statusSide, collapsedMode, peek, entries } = useUiPrefs(
    useShallow((s) => ({
      density: s.sidebarDensity,
      statusSide: s.sidebarStatusSide,
      collapsedMode: s.sidebarCollapsedMode,
      peek: s.sidebarPeek,
      entries: s.sidebarEntries,
    })),
  );
  const { setSidebarDensity, setSidebarStatusSide, setSidebarCollapsedMode, setSidebarPeek, toggleSidebarEntry } =
    useUiPrefs.getState();
  const entryList: [SidebarEntryId, string][] = [
    ["search", keys("搜索（⌘K）")],
    ["skills", "技能与命令"],
    ["shortcuts", keys("快捷键总表（⌘/）")],
    ["project", "项目资料"],
    ...(isCoreMode ? [["schedules", "定时任务"] as [SidebarEntryId, string]] : []),
  ];
  return (
    <>
      <h3>侧栏</h3>
      <SettingRow title="侧栏密度" desc="每一行的高度和间距">
        <Segments<SidebarDensity>
          small
          label="侧栏密度"
          value={density}
          onChange={setSidebarDensity}
          options={[
            { value: "relaxed", label: "舒展" },
            { value: "compact", label: "紧凑" },
          ]}
        />
      </SettingRow>
      <SettingRow title="对话状态点位置" desc="运行中、有新回复（蓝）、等你确认（黄）的小点">
        <Segments<SidebarStatusSide>
          small
          label="对话状态点位置"
          value={statusSide}
          onChange={setSidebarStatusSide}
          options={[
            { value: "right", label: "行尾" },
            { value: "left", label: "行首" },
          ]}
        />
      </SettingRow>
      <SettingRow title="侧栏收起形态" desc="收起后留一排图标，或完全隐藏">
        <Segments<SidebarCollapsedMode>
          small
          label="侧栏收起形态"
          value={collapsedMode}
          onChange={setSidebarCollapsedMode}
          options={[
            { value: "rail", label: "图标栏" },
            { value: "hidden", label: "完全隐藏" },
          ]}
        />
      </SettingRow>
      <SettingRow title="收起时悬停左缘预览侧栏" desc="鼠标停在窗口左边时，侧栏浮出来">
        <Switch on={peek} onChange={setSidebarPeek} label="收起时悬停左缘预览侧栏" />
      </SettingRow>
      <div className="set-block">
        <div className="set-t">顶部快捷入口</div>
        <div className="set-d">「新对话」下面显示哪些，在侧栏顶部点右键也能改</div>
        <div className="side-entry-grid">
          {entryList.map(([id, label]) => (
            <label key={id} className="side-entry-chk">
              <input type="checkbox" checked={entries[id]} onChange={() => toggleSidebarEntry(id)} />
              <span>{label}</span>
            </label>
          ))}
        </div>
      </div>
    </>
  );
}

// ---- 阅读与输入设置（DSH chat-anchor / composer-markdown / composerBottomGap） ----
function ChatComposerSettingsSection() {
  const { chatAnchor, composerMarkdown, composerGap, chatWidth } = useUiPrefs(
    useShallow((s) => ({
      chatAnchor: s.chatAnchor,
      composerMarkdown: s.composerMarkdown,
      composerGap: s.composerGap,
      chatWidth: s.chatWidth,
    })),
  );
  const { setChatAnchor, setComposerMarkdown, setComposerGap, setChatWidth } = useUiPrefs.getState();
  return (
    <>
      <SettingRow title="对话宽度" desc="对话文字最宽占多少，窗口窄时都一样">
        <Segments<ChatWidth>
          small
          label="对话宽度"
          value={chatWidth}
          onChange={setChatWidth}
          options={[
            { value: "narrow", label: "窄" },
            { value: "default", label: "默认" },
            { value: "wide", label: "宽" },
            { value: "full", label: "铺满" },
          ]}
        />
      </SettingRow>
      <SettingRow title="回答首行定位" desc="发出消息后停在回答开头，不跟着长回答往下滚">
        <Switch on={chatAnchor} onChange={setChatAnchor} label="回答首行定位" />
      </SettingRow>
      <SettingRow title="输入框 Markdown 与公式实时预览" desc="输入里有 Markdown 或公式时，上方显示排好的样子">
        <Switch on={composerMarkdown} onChange={setComposerMarkdown} label="输入框 Markdown 与公式实时预览" />
      </SettingRow>
      <SettingRow title="输入框底部留白" desc="输入框离窗口底边多远">
        <Segments<ComposerGap>
          small
          label="输入框底部留白"
          value={composerGap}
          onChange={setComposerGap}
          options={[
            { value: "compact", label: "紧凑" },
            { value: "theme", label: "默认" },
            { value: "roomy", label: "舒展" },
          ]}
        />
      </SettingRow>
    </>
  );
}
