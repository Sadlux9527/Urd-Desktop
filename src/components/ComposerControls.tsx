// 输入框底栏的 DSH 风格弹层控件：权限单选卡、模型选择卡、推理等级滑块、上下文占用圆环、+ 快捷菜单。
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { onComputer, useC2, type ConsentMode } from "../store";
import { CloudIcon, FolderIcon, LaptopIcon, PlusIcon, ShieldIcon } from "./icons";
import { PopItem, Popover, menuKeys, tell, useHoverPopover } from "./ui";
import { SwapText } from "./Motion";
import { contextScale, fixedTokens, timeRows, tok, tokenRows, type StatRow } from "../ctx-stats";
import { createEffortSlider, effortTint } from "../effort";
import { baseName, folderLabels, keys } from "../paths";
import {
  agentName,
  agentPick,
  agentsOn,
  fetchAgents,
  pickAsked,
  pickNewAgent,
  pickReply,
  replyFor,
  setAgentPick,
  signIn,
  useAgents,
} from "../cloud/agents";
import { useClaudeModels } from "../cloud/claude-models";

export const MODELS: { id: string; name: string; short: string; desc: string }[] = [
  { id: "", name: "默认模型", short: "默认模型", desc: "跟随服务器当前默认配置" },
  { id: "opus", name: "Opus", short: "Opus", desc: "复杂推理、架构设计与长链路任务最强" },
  { id: "sonnet", name: "Sonnet", short: "Sonnet", desc: "速度与能力均衡，日常编码首选" },
  { id: "haiku", name: "Haiku", short: "Haiku", desc: "轻量快速，简单问答与小改更省额度" },
  { id: "fable", name: "Fable", short: "Fable", desc: "使用订阅内专属额度" },
];

export const EFFORTS: { id: string; name: string; short: string }[] = [
  { id: "", name: "默认", short: "默认" },
  { id: "low", name: "低", short: "低" },
  { id: "medium", name: "中", short: "中" },
  { id: "high", name: "高", short: "高" },
  { id: "xhigh", name: "很高", short: "很高" },
  { id: "max", name: "最高", short: "最高" },
];

const CONSENTS: { id: ConsentMode; name: string; short: string; desc: string }[] = [
  { id: "skip", name: "跳过确认", short: "跳过确认", desc: "自动执行命令和写文件，不弹窗打断" },
  { id: "exec", name: "运行命令前问", short: "命令前问", desc: "写文件自动放行，执行本地命令前确认" },
  { id: "all", name: "命令和写文件都问", short: "全确认", desc: "运行命令与修改文件前都需要你批准" },
];

/** 权限模式单选弹层（DSH permissions.css 风格） */
export function PermPicker() {
  const mode = useC2((s) => s.prefs.consent);
  const { setConsentMode } = useC2.getState();
  const btn = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const cur = CONSENTS.find((c) => c.id === mode) || CONSENTS[0];

  return (
    <>
      <button
        ref={btn}
        type="button"
        className={"chip permchip" + (open ? " open" : "") + (mode !== "skip" ? " guarded" : "")}
        aria-haspopup="menu"
        aria-expanded={open}
        title="权限模式：控制 Claude 在本机执行命令或写文件前是否询问"
        onClick={() => setOpen(!open)}
      >
        {cur.id === "skip" && <ShieldIcon size={14} />}
        <span>{cur.short}</span>
      </button>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchor={btn}
        side="above-left"
        className="perm-pop"
        label="权限模式"
      >
        <div role="menu" className="pop-body" onKeyDown={menuKeys}>
          <div className="pop-label">本机执行权限</div>
          {CONSENTS.map((c) => (
            <PopItem
              key={c.id}
              tick={c.id === mode}
              desc={c.desc}
              onClick={() => {
                setOpen(false);
                if (c.id !== mode) setConsentMode(c.id);
              }}
            >
              {c.name}
            </PopItem>
          ))}
        </div>
      </Popover>
    </>
  );
}

/** + 菜单：添加文件/图片、切换计划模式、快速插入 / @ ;、新建 Worktree、添加文件夹 */
export function PlusMenu({
  plan,
  hasSnippets,
  hasFolder,
  onPickImages,
  onPickFiles,
  onTogglePlan,
  onInsert,
  onWorktree,
  onAddFolder,
}: {
  plan: boolean;
  hasSnippets: boolean;
  hasFolder: boolean;
  onPickImages: () => void;
  onPickFiles: () => void;
  onTogglePlan: () => void;
  onInsert: (prefix: string) => void;
  onWorktree: () => void;
  onAddFolder: () => void;
}) {
  const btn = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        ref={btn}
        type="button"
        className={"chip pluschip" + (open ? " open" : "")}
        aria-haspopup="menu"
        aria-expanded={open}
        title="添加附件、技能或工作树"
        onClick={() => setOpen(!open)}
      >
        <PlusIcon size={15} />
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={btn} side="above-left" label="添加">
        <div role="menu" className="pop-body" onKeyDown={menuKeys}>
          <PopItem
            desc="PDF、Word、Excel、CSV、文本，可选页码、段落或区域"
            onClick={() => {
              setOpen(false);
              onPickFiles();
            }}
          >
            添加文件…
          </PopItem>
          <PopItem
            desc="PNG / JPG / GIF / WebP，最多 6 张"
            onClick={() => {
              setOpen(false);
              onPickImages();
            }}
          >
            添加图片…
          </PopItem>
          <PopItem
            tick={plan}
            desc="先出方案等你批准，不直接改代码（Shift+Tab）"
            onClick={() => {
              setOpen(false);
              onTogglePlan();
            }}
          >
            计划模式
          </PopItem>
          <div className="pop-sep" role="separator" />
          <PopItem
            desc="斜杠命令、项目命令和技能"
            onClick={() => {
              setOpen(false);
              onInsert("/");
            }}
          >
            插入命令 / 技能
          </PopItem>
          {hasFolder && (
            <PopItem
              desc="引用当前项目文件夹中的文件"
              onClick={() => {
                setOpen(false);
                onInsert("@");
              }}
            >
              引用项目文件 @
            </PopItem>
          )}
          {hasSnippets && (
            <PopItem
              desc="插入 C2 里保存的常用提示片段"
              onClick={() => {
                setOpen(false);
                onInsert(";");
              }}
            >
              插入片段 ;
            </PopItem>
          )}
          <div className="pop-sep" role="separator" />
          {hasFolder && (
            <PopItem
              desc="在独立 Git 分支目录开启新对话"
              onClick={() => {
                setOpen(false);
                onWorktree();
              }}
            >
              新建 Git Worktree
            </PopItem>
          )}
          <PopItem
            desc="选一个本机文件夹，让 Claude 能读写里面的文件"
            onClick={() => {
              setOpen(false);
              onAddFolder();
            }}
          >
            添加工作区…
          </PopItem>
          <div className="pop-sep" role="separator" />
          <PopItem
            desc="引用另一段对话摘要或向其发消息（/ref）"
            onClick={() => {
              setOpen(false);
              useC2.getState().setCrossOpen("ref");
            }}
          >
            跨对话引用 / 发消息…
          </PopItem>
          <PopItem
            desc={keys("带当前摘要开临时对话问一句（Cmd+;）")}
            onClick={() => {
              setOpen(false);
              useC2.getState().setBtwOpen(true);
            }}
          >
            旁路提问 /btw
          </PopItem>
        </div>
      </Popover>
    </>
  );
}

function folderLabel(folder: string, none: boolean) {
  if (folder) return baseName(folder);
  return none ? "不选文件夹" : "选择工作区";
}

/**
 * 工作区菜单（照 DSH 的 WorkspacePicker）：当前项右边打勾，完整路径放在悬停提示里，超过 8 项可搜索；
 * 「添加工作区…」直接弹系统的选文件夹框，选完就加进来并选中。一个工作区都没有时，点按钮直接弹框。
 * 「不选文件夹」照官方 0.1.60：新对话只聊天，不受搜索过滤，有工作区时才出现。
 */
export function FolderPicker({
  folder,
  folders,
  noFolder,
  onSelect,
  onNoFolder,
  onWorktree,
  onAddFolder,
}: {
  folder: string;
  folders: string[];
  noFolder: boolean;
  onSelect: (f: string) => void;
  onNoFolder: () => void;
  onWorktree: () => void;
  onAddFolder: () => void;
}) {
  const btn = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const choices = useMemo(() => folderLabels(folders), [folders]);
  const q = query.trim().toLowerCase();
  const visible = q
    ? choices.filter(({ path, name }) => path.toLowerCase().includes(q) || name.toLowerCase().includes(q))
    : choices;
  const close = () => {
    setOpen(false);
    setQuery("");
  };
  const label = folderLabel(folder, noFolder && folders.length > 0);

  return (
    <>
      <button
        ref={btn}
        type="button"
        className={"chip folder" + (open ? " open" : "")}
        aria-haspopup="menu"
        aria-expanded={open}
        title={folder || label}
        onClick={() => {
          if (open) close();
          else if (folder || folders.length) setOpen(true);
          else onAddFolder();
        }}
      >
        <FolderIcon />
        <span className="chip-trunc">{label}</span>
      </button>
      <Popover open={open} onClose={close} anchor={btn} side="above-left" className="ws-pop" label="工作区">
        {folders.length > 8 && (
          <input
            type="search"
            className="p-find"
            aria-label="搜索工作区"
            placeholder="搜索工作区"
            spellCheck={false}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        )}
        <div role="menu" className="pop-body" onKeyDown={menuKeys}>
          <div className="ws-list">
            {visible.map((f) => (
              <PopItem
                key={f.path}
                tick={f.path === folder}
                title={f.path}
                onClick={() => {
                  onSelect(f.path);
                  close();
                }}
              >
                {f.name}
                {f.hint && <span className="ws-hint">{f.hint}</span>}
              </PopItem>
            ))}
          </div>
          {folders.length > 0 && (
            <>
              <div className="pop-sep" role="separator" />
              <PopItem
                tick={!folder && noFolder}
                title="新对话只聊天，不读写电脑上的项目"
                onClick={() => {
                  onNoFolder();
                  close();
                }}
              >
                不选文件夹
              </PopItem>
            </>
          )}
          <PopItem
            onClick={() => {
              close();
              onAddFolder();
            }}
          >
            添加工作区…
          </PopItem>
          {folder && (
            <PopItem
              title="基于当前仓库建独立分支目录，并在里面开新对话"
              onClick={() => {
                close();
                onWorktree();
              }}
            >
              在新的 Git Worktree 里开
            </PopItem>
          )}
        </div>
      </Popover>
    </>
  );
}

const PLACES = [
  {
    v: "computer" as const,
    Icon: LaptopIcon,
    name: "本机",
    tag: "更快",
    desc: "用你这台电脑的算力、项目文件和已装好的软件，编译、运行、测试都在本机完成，响应最快。电脑要一直开着。",
  },
  {
    v: "cloud" as const,
    Icon: CloudIcon,
    name: "云端",
    tag: "关机也继续",
    desc: "在你独享的云端工作间里运行：合上电脑、断网都不影响，长任务和夜里跑的活交给它，第二天来看结果。",
  },
];
const PLACE_TIP = {
  newCloud: "新对话在你的云端容器里运行，电脑关机也会继续。点一下选择运行位置。",
  newComputer: "新对话在这台电脑上运行，用这台电脑上的文件和程序，电脑要一直开着。点一下选择运行位置。",
  fixedCloud:
    "这个对话在云端容器里运行。运行位置在对话开始时选定，之后不能更改；要在这台电脑上做，请开一个新对话并选「本机」。",
  fixedComputer:
    "这个对话在这台电脑上运行。运行位置在对话开始时选定，之后不能更改；要在云端做，请开一个新对话并选「云端」。",
};

/** C2 Cloud：在哪里运行。新对话从菜单里选；开始了的对话位置定了，点一下只说明为什么不能改。 */
export function PlaceChip() {
  const pc = useC2(onComputer),
    fixed = useC2((st) => !!st.current);
  const btn = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const cur = PLACES[pc ? 0 : 1];
  const tip = PLACE_TIP[fixed ? (pc ? "fixedComputer" : "fixedCloud") : pc ? "newComputer" : "newCloud"];
  return (
    <>
      <button
        ref={btn}
        type="button"
        className={"chip placechip" + (open ? " open" : "") + (fixed ? " fixed" : "")}
        aria-haspopup={fixed ? undefined : "menu"}
        aria-expanded={fixed ? undefined : open}
        data-place={cur.v}
        title={tip}
        onClick={() => {
          if (fixed) void tell({ title: "运行位置", body: tip });
          else setOpen(!open);
        }}
      >
        {!pc && <CloudIcon size={14} />}
        <span>{cur.name}</span>
      </button>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchor={btn}
        side="above-left"
        className="perm-pop place-pop"
        label="在哪里运行"
      >
        <div role="menu" className="pop-body" onKeyDown={menuKeys}>
          <div className="pop-label">在哪里运行</div>
          {PLACES.map((p) => (
            <PopItem
              key={p.v}
              tick={p === cur}
              desc={p.desc}
              icon={<p.Icon />}
              onClick={() => {
                setOpen(false);
                useC2.setState({ newPlace: p.v });
              }}
            >
              {p.name}
              <span className="place-tag">{p.tag}</span>
            </PopItem>
          ))}
        </div>
      </Popover>
    </>
  );
}

/** 新对话的助手选择和登录入口。 */
export function AgentChip() {
  const state = useAgents((s) => s.state);
  const selected = useAgents((s) => s.newAgent);
  const pickNow = useAgents((s) => s.pickNow);
  const btn = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const shown = agentsOn(state) || selected !== "claude";
  // 「换个助手接着做」带着摘要开了新对话：直接打开菜单让用户选
  useEffect(() => {
    if (!pickNow || !shown) return;
    pickAsked();
    fetchAgents();
    setOpen(true);
  }, [pickNow, shown]);
  if (!shown) return null;

  const name = agentName(selected);
  return (
    <>
      <button
        ref={btn}
        type="button"
        className={"chip agentchip" + (open ? " open" : "") + (selected !== "claude" ? " other" : "")}
        aria-haspopup="menu"
        aria-expanded={open}
        title={`新对话用 ${name}。点一下换助手。`}
        onClick={() => {
          if (!open) fetchAgents();
          setOpen(!open);
        }}
      >
        <span className="chip-trunc">{name}</span>
      </button>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchor={btn}
        side="above-left"
        className="perm-pop agent-pop"
        label="用哪个助手"
      >
        <div role="menu" className="pop-body" onKeyDown={menuKeys}>
          <div className="pop-label">用哪个助手</div>
          <PopItem
            tick={selected === "claude"}
            desc="Claude Code，本机和云端都能用，功能最全。"
            onClick={() => {
              setOpen(false);
              pickNewAgent("claude");
            }}
          >
            Claude<span className="place-tag">默认</span>
          </PopItem>
          {state?.agents.map((a) => {
            const name = agentName(a.id);
            return (
              <PopItem
                key={a.id}
                tick={selected === a.id}
                desc={
                  a.signed_in
                    ? `用你自己的 ${name} 账号。选「本机」就在这台电脑上选的文件夹里工作，选「云端」就在你的云端容器里，都和 Claude 用同一个文件夹。`
                    : `点一下用你自己的 ${name} 账号登录。登录在浏览器里完成，账号密码不经过我们。`
                }
                onClick={() => {
                  setOpen(false);
                  if (a.signed_in) pickNewAgent(a.id);
                  else signIn(a.id);
                }}
              >
                {name}
                <span className="place-tag">{a.signed_in ? "本机和云端" : "未登录"}</span>
              </PopItem>
            );
          })}
        </div>
      </Popover>
    </>
  );
}

/**
 * 已开始的对话里：下一条谁来答（官方 0.1.63）。默认是对话自己的助手；选了另一个，它先看这个对话的内容再在这里答，
 * 发完这一条回到对话自己的助手。也可以直接打 @ChatGPT、@Gemini、@Claude 开头。服务器没开放其他助手时不显示。
 */
export function ReplyChip({ conv, own, onPicked }: { conv: string; own: string; onPicked?: () => void }) {
  const state = useAgents((s) => s.state);
  const to = useAgents((s) => replyFor(conv, s));
  const btn = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  if (!agentsOn(state)) return null;
  const ownName = agentName(own),
    who = to || own;
  const others = [{ id: "claude", signed_in: true }, ...(state?.agents ?? [])].filter((a) => a.id !== own);
  const pick = (id: string) => {
    setOpen(false);
    pickReply(conv, id, own);
    onPicked?.();
  };
  return (
    <>
      <button
        ref={btn}
        type="button"
        className={"chip agentchip" + (open ? " open" : "") + (to ? " other" : "")}
        aria-haspopup="menu"
        aria-expanded={open}
        title={`选谁来回答下一条消息。默认是这个对话的 ${ownName}；选别的助手，它会先看这个对话的内容，再在这里回答，标出它的名字。也可以直接打 @ChatGPT、@Gemini、@Claude 开头。`}
        onClick={() => {
          if (!open) fetchAgents();
          setOpen(!open);
        }}
      >
        <span className="chip-trunc">回答：{agentName(who)}</span>
      </button>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchor={btn}
        side="above-left"
        className="perm-pop agent-pop"
        label="谁来回答下一条"
      >
        <div role="menu" className="pop-body" onKeyDown={menuKeys}>
          <div className="pop-label">谁来回答下一条</div>
          <PopItem tick={who === own} desc="这个对话自己的助手。" onClick={() => pick(own)}>
            {ownName}
          </PopItem>
          {others.map((a) => {
            const n = agentName(a.id);
            return (
              <PopItem
                key={a.id}
                tick={who === a.id}
                desc={
                  a.signed_in
                    ? `${n} 先看这个对话的内容，再在这里回答${a.id === "claude" ? "" : `，用的是你自己的 ${n} 账号`}。发完这一条就换回 ${ownName}。`
                    : `点一下用你自己的 ${n} 账号登录。`
                }
                onClick={() => {
                  if (a.signed_in) pick(a.id);
                  else {
                    setOpen(false);
                    signIn(a.id);
                  }
                }}
              >
                {n}
                {!a.signed_in && <span className="place-tag">未登录</span>}
              </PopItem>
            );
          })}
        </div>
      </Popover>
    </>
  );
}

export function AgentChoicePicker({ id, kind }: { id: string; kind: "model" | "effort" }) {
  const choice = useAgents((s) => s.state?.agents.find((a) => a.id === id)?.[kind === "model" ? "models" : "efforts"]);
  const value = useAgents(() => agentPick(kind, id)) ?? "";
  const btn = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  if (!choice?.options.length) return null;

  const title = kind === "model" ? "这个助手用的模型" : "这个助手的思考强度";
  const heading = kind === "model" ? "模型" : "思考强度";
  const current = choice.options.find((o) => o.value === choice.current)?.name;
  const defaultLabel = (kind === "model" ? "默认模型" : "默认强度") + (current ? `（${current}）` : "");
  const options = [{ value: "", name: defaultLabel, description: undefined }, ...choice.options];
  const selected = options.find((o) => o.value === value);

  return (
    <>
      <button
        ref={btn}
        type="button"
        className={"chip agent-choice-chip" + (open ? " open" : "")}
        aria-haspopup="menu"
        aria-expanded={open}
        title={title}
        onClick={() => setOpen(!open)}
      >
        <span className="chip-trunc">{selected?.name || value}</span>
      </button>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchor={btn}
        side="above"
        className="model-pop agent-pop"
        label={title}
      >
        <div role="menu" className="pop-body" onKeyDown={menuKeys}>
          <div className="pop-label">{heading}</div>
          {options.map((o) => (
            <PopItem
              key={o.value}
              tick={o.value === value}
              desc={o.description}
              onClick={() => {
                setAgentPick(kind, id, o.value);
                setOpen(false);
              }}
            >
              {o.name || o.value}
            </PopItem>
          ))}
        </div>
      </Popover>
    </>
  );
}

/** 模型选择卡片（DSH 一级列表带说明） */
export function ModelPicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const btn = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const at = Math.max(
    0,
    MODELS.findIndex((m) => m.id === value),
  );
  const cur = MODELS[at] || MODELS[0];
  const names = useClaudeModels();
  // 换模型时名字按列表方向换：往下选字往上走，往上选往下走；芯片宽度跟着滑
  const last = useRef(at);
  const dir = useRef<1 | -1>(1);
  if (at !== last.current) {
    dir.current = at > last.current ? 1 : -1;
    last.current = at;
  }

  return (
    <>
      <button
        ref={btn}
        type="button"
        className={"chip modelchip" + (open ? " open" : "")}
        aria-haspopup="menu"
        aria-expanded={open}
        title="选择模型（对话中途切换也从下一条消息生效）"
        onClick={() => setOpen(!open)}
      >
        <span className="chip-trunc">
          <SwapText text={names[cur.id] || cur.short} dir={dir.current} shift />
        </span>
      </button>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchor={btn}
        side="above"
        className="model-pop"
        label="选择模型"
      >
        <div role="menu" className="pop-body" onKeyDown={menuKeys}>
          <div className="pop-label">模型</div>
          {MODELS.map((m) => (
            <PopItem
              key={m.id || "default"}
              tick={m.id === value}
              desc={m.desc}
              onClick={() => {
                onChange(m.id);
                setOpen(false);
              }}
            >
              {names[m.id] || m.name}
            </PopItem>
          ))}
        </div>
      </Popover>
    </>
  );
}

/** 推理等级：底栏按钮 + 滑块卡片。卡片的结构、手感和最高档的点阵照 DSH 插件的 effort-picker，逻辑在 effort.ts。 */
export function EffortPicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const btn = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const slider = useRef<ReturnType<typeof createEffortSlider>>(null);
  const pick = useRef(onChange);
  pick.current = onChange;
  const [open, setOpen] = useState(false);
  const idx = Math.max(
    0,
    EFFORTS.findIndex((e) => e.id === value),
  );
  const cur = EFFORTS[idx];
  const tint = effortTint(idx, EFFORTS.length);
  // 换档方向：往强调字往上走，往弱调往下走（DSH name-swap 的 swap-dir）
  const last = useRef(idx);
  const dir = useRef<1 | -1>(1);
  if (idx !== last.current) {
    dir.current = idx > last.current ? 1 : -1;
    last.current = idx;
  }

  useLayoutEffect(() => {
    const s = createEffortSlider(
      box.current!,
      EFFORTS.map((e) => e.name),
      (i) => pick.current(EFFORTS[i].id),
    );
    slider.current = s;
    return () => {
      s.dispose();
      slider.current = null;
    };
  }, []);
  useLayoutEffect(() => slider.current?.select(idx), [idx]);
  useLayoutEffect(() => slider.current?.show(open), [open]);

  return (
    <>
      <button
        ref={btn}
        type="button"
        className={"chip effortchip" + (open ? " open" : "")}
        data-tint={tint === null ? undefined : ""}
        style={tint === null ? undefined : ({ "--effort-tint": Math.round(tint * 100) } as CSSProperties)}
        aria-haspopup="dialog"
        aria-expanded={open}
        title="推理等级：越低越快越省，越高思考越深"
        onClick={() => setOpen(!open)}
      >
        <SwapText text={value ? `强度 ${cur.short}` : "默认强度"} dir={dir.current} shift />
      </button>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchor={btn}
        side="above"
        className="effort-pop"
        label="推理等级"
      >
        {/* 档位名、data-*、--pos 这些由 effort.ts 写，这里不要再给它们写值 */}
        <div className="effort-box" ref={box}>
          <div className="effort-head">
            <span className="effort-label">推理等级</span>
            <span className="effort-val" />
            <span className="effort-val-next" aria-hidden="true" />
          </div>
          <div className="effort-ends" aria-hidden="true">
            <span>更快</span>
            <span>更强</span>
          </div>
          <div className="effort-track">
            <div className="effort-fill" />
            <div className="effort-ticks">
              {EFFORTS.map((e) => (
                <i key={e.id} />
              ))}
            </div>
            <div className="effort-matrix">
              <canvas />
            </div>
            <div className="effort-rail">
              <i className="effort-knob" />
            </div>
            {/* 鼠标由轨道接管（连续拖动），这个原生滑块只管键盘和读屏 */}
            <input
              type="range"
              min={0}
              max={EFFORTS.length - 1}
              step={1}
              value={idx}
              aria-label="推理等级"
              aria-valuetext={cur.name}
              onChange={(e) => onChange(EFFORTS[Number(e.target.value)].id)}
            />
          </div>
        </div>
      </Popover>
    </>
  );
}

function StatGrid({ title, part, rows }: { title: string; part: boolean; rows: StatRow[] }) {
  if (!rows.length) return null;
  return (
    <section className="ctx-stats">
      <h3>
        {title}
        {part && <small title="更早的消息还没加载进来，往上翻加载后会一起算">已加载部分</small>}
      </h3>
      <dl>
        {rows.map((r) => (
          <div key={r.k} title={r.tip}>
            <dt>{r.k}</dt>
            <dd>{r.v}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** 上下文占用圆环 + 百分比（DSH meter-ring 风格，绿→黄→橙→红渐变）。100% 是自动压缩的触发点。鼠标停上去出明细卡片，点一下固定住。
 *  压缩过、还没拿到压缩后的用量时（C2 每轮结束才报一次），圆环换成虚线、写「已压缩」，不再停在压缩前的百分比。 */
export function ContextRing({
  context,
  compactedFrom = null,
  onCompact,
  canCompact,
  onHandoff,
}: {
  context: number;
  compactedFrom?: number | null;
  onCompact: () => void;
  canCompact: boolean;
  /** C2 Cloud：带摘要开新对话；不给就没有这个按钮 */
  onHandoff?: () => void;
}) {
  const btn = useRef<HTMLButtonElement>(null);
  const { close, trigger, pop } = useHoverPopover();
  const stats = useC2((s) => s.stats),
    session = useC2((s) => s.current),
    part = useC2((s) => s.hasMore),
    cc = useC2((s) => s.ccValues);
  const compacted = compactedFrom !== null;
  if (!context && !compacted) return null;

  const scale = contextScale(context, cc);
  const { limit, pct } = scale;
  const full = Math.max(limit, context); // 超过触发点时，分段条按实际用量铺满
  const r = 6;
  const circ = 2 * Math.PI * r;
  const dash = (pct / 100) * circ;
  const color = compacted ? "var(--ink-3)" : scale.color;
  const fixed = fixedTokens(context);
  const parts = [
    {
      k: "系统提示词和工具定义",
      n: fixed,
      c: "var(--dsh-claude-context-tools)",
      tip: "C2 不报这一项，按最近几个对话的第一轮倒推的估计值；两样分不开，合在一起",
    },
    {
      k: "对话消息",
      n: context - fixed,
      c: "var(--dsh-claude-context-messages)",
      tip: "已用的减去上面那一项：你发的、模型写的、工具返回的",
    },
  ];

  return (
    <>
      <button
        ref={btn}
        type="button"
        className={"meter-ring" + (compacted ? " is-compacted" : "")}
        aria-label={compacted ? "上下文刚压缩过" : `上下文已用 ${pct}%`}
        {...trigger}
      >
        <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
          <circle cx="8" cy="8" r={r} className="meter-track" />
          {!compacted && (
            <circle
              cx="8"
              cy="8"
              r={r}
              className="meter-fill"
              style={{ stroke: color }}
              strokeDasharray={`${dash} ${circ}`}
              transform="rotate(-90 8 8)"
            />
          )}
        </svg>
        <span style={{ color }}>{compacted ? "已压缩" : `${pct}%`}</span>
      </button>
      <Popover {...pop} anchor={btn} side="above" gap={8} className="ctx-pop" label="上下文用量">
        <div className="ctx-head">
          <span>
            {compacted ? (
              <b>上下文已压缩</b>
            ) : (
              <>
                上下文已用 <b>{pct}%</b>
              </>
            )}
          </span>
          <span className="ctx-num">
            {compacted ? `压缩前 ${tok(compactedFrom!)}` : `${tok(context)} / ${tok(limit)}`}
          </span>
        </div>
        {compacted ? (
          <p className="ctx-note">压缩后的用量要等这一轮结束，C2 才会报。</p>
        ) : (
          <>
            <div className="ctx-bar" aria-hidden="true">
              {parts.map((p) => (
                <i key={p.k} style={{ width: `${(p.n / full) * 100}%`, background: p.c }} />
              ))}
            </div>
            <ul className="ctx-legend">
              {parts.map((p) => (
                <li key={p.k} title={p.tip}>
                  <i style={{ background: p.c }} />
                  <span>{p.k}</span>
                  <span className="ctx-num">~{tok(p.n)}</span>
                </li>
              ))}
              <li>
                <i />
                <span>{scale.leftLabel}</span>
                <span className="ctx-num">{tok(scale.left)}</span>
              </li>
            </ul>
            <p className="ctx-note">{scale.note}</p>
          </>
        )}
        <StatGrid title="对话统计" part={part} rows={timeRows(stats, session)} />
        <StatGrid title="Token 用量" part={part} rows={tokenRows(stats)} />
        <div className="ctx-acts">
          <button
            type="button"
            className="p-btn"
            onClick={() => {
              close();
              useC2.getState().setPanelTab("details");
              useC2.getState().setPanel(true);
            }}
          >
            查看详情
          </button>
          {onHandoff && (
            <button
              type="button"
              className="p-btn"
              onClick={() => {
                close();
                onHandoff();
              }}
            >
              带摘要开新对话
            </button>
          )}
          {canCompact && !compacted && (
            <button
              type="button"
              className="p-btn primary"
              onClick={() => {
                close();
                onCompact();
              }}
            >
              压缩 /compact
            </button>
          )}
        </div>
      </Popover>
    </>
  );
}
