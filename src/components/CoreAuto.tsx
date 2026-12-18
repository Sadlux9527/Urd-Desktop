// 内置核心：设置里的每日备份（「云端与登录」页）和「定时任务」页。逻辑在 core/local-backup.ts、core/auto.ts。
import { useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { invoke } from "@tauri-apps/api/core";
import { writeParentPrefs } from "../bridge";
import { useConn } from "../core/conn";
import { editSchedules, onSchedules, runSchedule, schedules } from "../core/auto";
import { backup, backupPrefs, backupWhen, listBackups, restore, useLocalBackup } from "../core/local-backup";
import { nextRun, runFailed, runHistory, runText, type Schedule, type ScheduleRun } from "../core/schedule";
import { useC2 } from "../store";
import { SettingRow as Row } from "./settings/SettingRow";
import { Segments, Switch, ask } from "./ui";

const useOnline = () => {
  const on = useC2((s) => s.status === "online");
  return useConn((s) => s.running) && on;
};

export function BackupSec() {
  const b = useLocalBackup(),
    online = useOnline();
  const [p, setP] = useState(backupPrefs);
  const reload = () => {
    setP(backupPrefs());
    void listBackups();
  };
  useEffect(reload, [b.busy]);
  const pick = async () => {
    const dir = await invoke<string | null>("pick_folder").catch(() => null);
    if (dir) {
      await writeParentPrefs({ backupDir: dir });
      reload();
    }
    return !!dir;
  };
  const working = b.busy || b.restoring;
  return (
    <section data-cloud="backup">
      <h3>备份到这台电脑</h3>
      <p className="set-d">选好文件夹后，每天第一次连上时把你的全部对话备份一份。登录信息和记忆不在备份里。</p>
      <Row title="备份文件夹" desc={p.dir || "还没选"}>
        <button type="button" className="p-btn" disabled={b.busy} onClick={() => void pick()}>
          {p.dir ? "更改…" : "选择文件夹…"}
        </button>
      </Row>
      <Row title="保留几份" desc="1 到 30 份，多出来的从最旧的删起。">
        <input
          type="number"
          className="set-input core-num"
          aria-label="保留几份"
          min={1}
          max={30}
          key={p.keep}
          defaultValue={p.keep}
          onBlur={(e) =>
            void writeParentPrefs({
              backupKeep: Math.max(1, Math.min(30, Math.round(Number(e.target.value)) || 7)),
            }).then(reload)
          }
        />
      </Row>
      <Row
        title="立即备份"
        desc={p.day ? `最近一次：${p.day.replace(/(\d{4})(\d{2})(\d{2})/, "$1-$2-$3")}` : "还没备份过"}
      >
        <button
          type="button"
          className="p-btn"
          disabled={working || !online}
          onClick={async () => {
            if (p.dir || (await pick())) void backup(true);
          }}
        >
          {b.busy ? "正在备份…" : "立即备份"}
        </button>
      </Row>
      <div role="status">{b.done && <span className="set-ok">{b.done}</span>}</div>
      {b.error && (
        <div className="p-err" role="alert">
          {b.error}
        </div>
      )}
      {p.dir && !b.list.length && <p className="set-d">这个文件夹里还没有备份。</p>}
      {b.list.map((f) => (
        <Row key={f.name} title={backupWhen(f.name)} desc={`${(f.size / 1048576).toFixed(1)} MB`}>
          <button
            type="button"
            className="p-btn"
            disabled={working || !online}
            aria-label={`从 ${backupWhen(f.name)} 的备份恢复`}
            onClick={async () => {
              if (
                await ask({
                  title: "从这份备份恢复？",
                  body: "只放回现在已经不存在的对话，现有的都不改动。",
                  ok: "恢复",
                })
              )
                void restore(f.name);
            }}
          >
            {b.restoring ? "正在恢复…" : "恢复…"}
          </button>
        </Row>
      ))}
    </section>
  );
}

const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() || p;
const two = (n: number) => String(n).padStart(2, "0");
const WEEK = "日一二三四五六";
/** 今天 / 明天 / 12-14 周一，后面跟时间 */
function whenText(t: Date, now = new Date()) {
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((day(t) - day(now)) / 86_400_000);
  const d =
    diff === 0
      ? "今天"
      : diff === 1
        ? "明天"
        : diff === -1
          ? "昨天"
          : `${two(t.getMonth() + 1)}-${two(t.getDate())} 周${WEEK[t.getDay()]}`;
  return `${d} ${two(t.getHours())}:${two(t.getMinutes())}`;
}

/** 卡片底下一行：下次什么时候跑；上次跑的结果，能点开那次的对话 */
function RunLine({ s }: { s: Schedule }) {
  const { sessions, open, closeSettings, account } = useC2(
    useShallow((st) => ({
      sessions: st.sessions,
      open: st.open,
      closeSettings: st.closeSettings,
      account: st.prefs.active,
    })),
  );
  const [expanded, setExpanded] = useState(false);
  const next = nextRun(s, new Date()),
    runs = runHistory(s);
  const row = (run: ScheduleRun, i: number) => {
    const conv =
      run.session && (!run.account || run.account === account) ? sessions.find((c) => c.id === run.session) : undefined;
    const state = run.state === "sent" && conv?.running ? "正在跑" : runText[run.state];
    return (
      <div className="core-run" key={`${run.at}-${i}`}>
        <span className={runFailed(run) ? "is-bad" : undefined}>
          {!i && "最近："}
          {whenText(new Date(run.at))} · {state}
          {run.note && `：${run.note}`}
          {run.delayedBy && `（曾延后：${run.delayedBy}）`}
        </span>
        {conv && (
          <button
            type="button"
            className="p-btn"
            onClick={() => {
              closeSettings();
              open(conv.id);
            }}
          >
            打开对话
          </button>
        )}
      </div>
    );
  };
  return (
    <>
      {(next || (!runs.length && s.last)) && (
        <div className="core-run">
          {next && <span>下次：{whenText(next)}</span>}
          {!runs.length && s.last && <span>上次运行：{s.last}</span>}
        </div>
      )}
      {runs.slice(0, expanded ? runs.length : 1).map(row)}
      {runs.length > 1 && (
        <div className="core-run">
          <button type="button" className="p-btn" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? "收起" : "展开"}运行历史（{runs.length} 次）
          </button>
        </div>
      )}
    </>
  );
}

/** 新建的那张：填好点「保存」才写进设置，保存时就开着 */
function NewTask({ folders, onDone }: { folders: string[]; onDone: () => void }) {
  const [t, setT] = useState<Schedule>(() => ({
    id: "s" + Date.now(),
    n: "每日检查",
    v: "",
    folder: useC2.getState().folder || "",
    at: "09:00",
    days: "weekdays",
    on: true,
    last: "",
  }));
  const set = (patch: Partial<Schedule>) => setT((x) => ({ ...x, ...patch }));
  const ok = !!t.n.trim() && !!t.v.trim() && /^\d{1,2}:\d{2}$/.test(t.at);
  return (
    <fieldset className="core-task is-new">
      <legend className="vh">新的定时任务</legend>
      <div className="core-task-top">
        <input
          className="set-input core-grow"
          aria-label="名称"
          value={t.n}
          onChange={(e) => set({ n: e.target.value })}
        />
        <input
          type="time"
          className="set-input core-num"
          aria-label="时间"
          value={t.at}
          onChange={(e) => set({ at: e.target.value })}
        />
        <Segments<Schedule["days"]>
          small
          label="哪几天"
          value={t.days}
          onChange={(days) => set({ days })}
          options={[
            { value: "daily", label: "每天" },
            { value: "weekdays", label: "工作日" },
          ]}
        />
      </div>
      <textarea
        className="set-textarea"
        rows={3}
        aria-label="要发送的提示"
        placeholder="要发送的提示，例如：检查昨天的提交，列出风险"
        value={t.v}
        autoFocus
        onChange={(e) => set({ v: e.target.value })}
      />
      <div className="core-task-top">
        <select
          className="set-sel core-grow"
          aria-label="文件夹"
          value={t.folder || ""}
          onChange={(e) => set({ folder: e.target.value })}
        >
          <option value="">当时选着的文件夹</option>
          {[...new Set([t.folder, ...folders].filter(Boolean) as string[])].map((f) => (
            <option key={f} value={f}>
              {base(f)}
            </option>
          ))}
        </select>
        <button type="button" className="p-btn" onClick={onDone}>
          取消
        </button>
        <button
          type="button"
          className="p-btn primary"
          disabled={!ok}
          onClick={() => void editSchedules((all) => [...all, { ...t, n: t.n.trim() }]).then(onDone)}
        >
          保存
        </button>
      </div>
    </fieldset>
  );
}

export function SchedulesTab() {
  const [list, setList] = useState<Schedule[]>(schedules);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [adding, setAdding] = useState(false);
  const folders = useC2((s) => s.prefs.folders),
    online = useOnline();
  useEffect(() => onSchedules(() => setList(schedules())), []);
  const edit = (id: string, patch: Partial<Schedule>) =>
    editSchedules((all) => all.map((x) => (x.id === id ? { ...x, ...patch } : x)));
  return (
    <div className="set-pane">
      <p className="set-d">到点自动开一个新对话并发出提示，Urd 要开着。</p>
      {!list.length && !adding && <p className="p-empty">还没有定时任务。</p>}
      {list.map((s) => (
        <fieldset key={s.id} className="core-task">
          <legend className="vh">定时任务 {s.n}</legend>
          <div className="core-task-top">
            <Switch on={s.on} onChange={(on) => edit(s.id, { on })} label={`启用 ${s.n}`} />
            <input
              className="set-input core-grow"
              aria-label="名称"
              defaultValue={s.n}
              onBlur={(e) => {
                const n = e.target.value.trim();
                if (n && n !== s.n) edit(s.id, { n });
              }}
            />
            <input
              type="time"
              className="set-input core-num"
              aria-label="时间"
              defaultValue={s.at}
              onChange={(e) => {
                if (e.target.value) edit(s.id, { at: e.target.value, last: "" });
              }}
            />
            <Segments<Schedule["days"]>
              small
              label="哪几天"
              value={s.days}
              onChange={(days) => edit(s.id, { days })}
              options={[
                { value: "daily", label: "每天" },
                { value: "weekdays", label: "工作日" },
              ]}
            />
          </div>
          <textarea
            className="set-textarea"
            rows={3}
            aria-label="要发送的提示"
            placeholder="要发送的提示，例如：检查昨天的提交，列出风险"
            value={drafts[s.id] ?? s.v}
            onChange={(e) => setDrafts((all) => ({ ...all, [s.id]: e.target.value }))}
            onBlur={(e) => {
              if (e.target.value !== s.v) {
                edit(s.id, { v: e.target.value });
                setDrafts((all) => {
                  const next = { ...all };
                  delete next[s.id];
                  return next;
                });
              }
            }}
          />
          <div className="core-task-top">
            <select
              className="set-sel core-grow"
              aria-label="文件夹"
              value={s.folder || ""}
              onChange={(e) => edit(s.id, { folder: e.target.value })}
            >
              <option value="">当时选着的文件夹</option>
              {[...new Set([s.folder, ...folders].filter(Boolean) as string[])].map((f) => (
                <option key={f} value={f}>
                  {base(f)}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="p-btn"
              disabled={!online || !(drafts[s.id] ?? s.v).trim()}
              onClick={async () => {
                const v = drafts[s.id];
                await edit(s.id, v === undefined ? {} : { v }); // 没有草稿也排一下队：刚失焦存的那次可能还没写完
                setDrafts((all) => {
                  const next = { ...all };
                  delete next[s.id];
                  return next;
                });
                useC2.getState().closeSettings();
                const task = schedules().find((x) => x.id === s.id);
                if (task) void runSchedule(task);
              }}
            >
              立即运行
            </button>
            <button
              type="button"
              className="p-btn danger"
              onClick={async () => {
                if (!s.v.trim() || (await ask({ title: `删除定时任务「${s.n}」？`, ok: "删除", danger: true })))
                  void editSchedules((all) => all.filter((x) => x.id !== s.id));
              }}
            >
              删除
            </button>
          </div>
          <RunLine s={s} />
        </fieldset>
      ))}
      {adding && <NewTask folders={folders} onDone={() => setAdding(false)} />}
      {list.length > 0 && (
        <p className="set-d">
          任务在后台运行，使用正常额度。离线、有对话在跑、正在重来或搬对话时最多等两小时，超时跳过。保留最近 10 次记录。
        </p>
      )}
      {!adding && (
        <div className="set-actions">
          <button type="button" className="p-btn" onClick={() => setAdding(true)}>
            新建定时任务
          </button>
        </div>
      )}
    </div>
  );
}
