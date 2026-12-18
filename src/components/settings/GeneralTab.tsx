import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useShallow } from "zustand/react/shallow";
import { isShell } from "../../bridge";
import { hasDesktop, isMac, keys } from "../../paths";
import { AppVersionCtl } from "../AppUpdate";
import { useC2, type ConsentMode } from "../../store";
import { useUiPrefs, type ThinkMode, type TurnNavPosition } from "../../ui-prefs";
import { useAttentionPrefs } from "../Mascot";
import { playCue, saveAttentionPrefs, sendTestNotification, type MascotPos, type SoundLevel } from "../../attention";
import { Segments, Switch } from "../ui";
import { CoreImport } from "../CoreImport";
import { VscodeExtRow } from "../Cloud";
import { SettingRow } from "./SettingRow";
import { QuickEntryRow } from "./QuickEntryRow";

const EDITORS: [string, string][] = [
  ["vscode", "VS Code"],
  ["cursor", "Cursor"],
  ["zed", "Zed"],
  ["windsurf", "Windsurf"],
  ["idea", "IntelliJ IDEA"],
  ["system", "默认应用"],
];

const DESKTOP_DESC =
  "本机对话里，Claude 可以看屏幕（也能读出窗口里的按钮和文字，密码框除外）、点鼠标、打字、按快捷键、切换应用和读写剪贴板。每一步都会先问你（可选 10 分钟内都允许）。它不会操作系统密码和权限弹窗、钥匙串、密码管理器、系统设置和 Urd 自己的窗口。";
const DESKTOP_MAC = "第一次使用时 macOS 会请你在「隐私与安全性」的「辅助功能」和「屏幕与系统录音」里允许 Urd。";
const DESKTOP_WIN = "以管理员身份运行的程序（如任务管理器）和 Windows 的安全提示，Windows 不让它操作，需要你自己来。";

interface CliStatus {
  supported: boolean;
  installed: boolean;
  stale: boolean;
  path: string;
  note: string;
}

function CliRow() {
  const [status, setStatus] = useState<CliStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    void invoke<CliStatus | null>("cli_status").then(
      (value) => {
        if (active) setStatus(value);
      },
      () => {
        if (active) setError("无法读取安装状态");
      },
    );
    return () => {
      active = false;
    };
  }, []);

  async function change(install: boolean) {
    setBusy(true);
    setError("");
    try {
      setStatus(await invoke<CliStatus | null>(install ? "cli_install" : "cli_uninstall"));
    } catch (e) {
      setError(`${install ? "没装上" : "没卸载"}：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  }

  const label = !status?.supported ? "暂不可用" : status.stale ? "需要更新" : status.installed ? "已安装" : "未安装";
  return (
    <SettingRow title="终端命令 urd" desc={error || status?.note || "在终端运行 urd .，用当前文件夹开新对话"}>
      <div className="set-actions">
        <span className="set-d set-status" role="status" title={status?.path}>
          {label}
        </span>
        {status?.supported && (!status.installed || status.stale) && (
          <button type="button" className="p-btn" disabled={busy} onClick={() => void change(true)}>
            {status.stale ? "更新" : "安装"}
          </button>
        )}
        {status?.installed && (
          <button type="button" className="p-btn" disabled={busy} onClick={() => void change(false)}>
            卸载
          </button>
        )}
      </div>
    </SettingRow>
  );
}

// ---- 1. 通用与权限 ----
export function GeneralTab() {
  const { prefs, adminNet } = useC2(useShallow((s) => ({ prefs: s.prefs, adminNet: s.adminNet })));
  const { setConsentMode, setLocalPref } = useC2.getState();
  const { thinkMode, turnNavPosition, keepAwake } = useUiPrefs(
    useShallow((u) => ({
      keepAwake: u.keepAwake,
      thinkMode: u.thinkMode,
      turnNavPosition: u.turnNavPosition,
    })),
  );
  const { setThinkMode, setTurnNavPosition, setKeepAwake } = useUiPrefs.getState();
  const attn = useAttentionPrefs();

  return (
    <div className="set-pane">
      <h3>本机工具权限</h3>
      <SettingRow title="执行前确认方式" desc="Claude 运行命令、改文件之前要不要先问你">
        <Segments<ConsentMode>
          small
          label="确认方式"
          value={prefs.consent}
          onChange={(v) => setConsentMode(v)}
          options={[
            { value: "skip", label: "跳过确认" },
            { value: "exec", label: "命令前问" },
            { value: "all", label: "全确认" },
          ]}
        />
      </SettingRow>
      <SettingRow title="写文件仅限项目文件夹" desc="Claude 改不了项目文件夹外面的文件">
        <Switch
          on={prefs.writesInFolder}
          onChange={(v) => setLocalPref("writesInFolder", v)}
          label="写文件仅限项目文件夹"
        />
      </SettingRow>
      <SettingRow title="不等确认，直接拒绝" desc="该问你的直接拒绝，Claude 跳过它接着做。适合人不在的时候">
        <Switch on={prefs.denyAsk} onChange={(v) => setLocalPref("denyAsk", v)} label="不等确认，直接拒绝" />
      </SettingRow>
      <SettingRow title="允许本机工具访问网络" desc={adminNet ? "命令和网页工具可以联网" : "管理员关掉了本机联网"}>
        <Switch
          on={adminNet && prefs.net}
          disabled={!adminNet}
          onChange={(v) => setLocalPref("net", v)}
          label="允许联网"
        />
      </SettingRow>
      {hasDesktop() && (
        <SettingRow title="让 Claude 使用鼠标和键盘" desc={DESKTOP_DESC + (isMac() ? DESKTOP_MAC : DESKTOP_WIN)}>
          <Switch
            on={prefs.desktop}
            onChange={(v) => void setLocalPref("desktop", v)}
            label="让 Claude 使用鼠标和键盘"
          />
        </SettingRow>
      )}
      <SettingRow title="运行项目 Hooks" desc="运行项目 .claude/settings.json 里写的钩子脚本">
        <Switch on={prefs.hooks} onChange={(v) => setLocalPref("hooks", v)} label="运行 Hooks" />
      </SettingRow>

      <h3>对话与界面</h3>
      <SettingRow title="思考过程显示" desc="Claude 的思考默认展开还是收起">
        <Segments<ThinkMode>
          small
          label="思考显示"
          value={thinkMode}
          onChange={setThinkMode}
          options={[
            { value: "progressive", label: "逐步" },
            { value: "continuous", label: "连续" },
            { value: "collapsed", label: "收起" },
          ]}
        />
      </SettingRow>
      <SettingRow title="消息导航位置" desc={keys("对话边上的轮次刻度。⌥↑ / ⌥↓ 跳到上一轮 / 下一轮")}>
        <Segments<TurnNavPosition>
          small
          label="消息导航位置"
          value={turnNavPosition}
          onChange={setTurnNavPosition}
          options={[
            { value: "left-top", label: "左上角" },
            { value: "left-center", label: "左侧居中" },
            { value: "right-center", label: "右侧居中" },
          ]}
        />
      </SettingRow>
      <SettingRow title="默认外部编辑器" desc="从右侧面板打开代码文件时用">
        <select className="set-sel" value={prefs.editor} onChange={(e) => setLocalPref("editor", e.target.value)}>
          {EDITORS.map(([v, n]) => (
            <option key={v} value={v}>
              {n}
            </option>
          ))}
        </select>
      </SettingRow>
      <VscodeExtRow />
      {isShell && <CliRow />}
      <SettingRow title="关闭窗口后保持运行" desc="关掉主窗口后不断开连接">
        <Switch on={prefs.keepRunning} onChange={(v) => setLocalPref("keepRunning", v)} label="关闭窗口后保持运行" />
      </SettingRow>
      {isShell && <QuickEntryRow />}
      {isShell && (
        <SettingRow
          title="运行本机任务时阻止休眠"
          desc="本机对话、命令或自检运行时，电脑不会因空闲休眠。屏幕可以熄灭，合盖仍会睡。"
        >
          <Switch on={keepAwake} onChange={setKeepAwake} label="运行本机任务时阻止休眠" />
        </SettingRow>
      )}
      <h3>通知和提示音</h3>
      <SettingRow title="后台系统通知" desc="窗口在后台时，用系统通知提醒">
        <div className="set-actions">
          <button type="button" className="p-btn" onClick={() => sendTestNotification()}>
            发一条测试
          </button>
          <Switch
            on={attn.notifyEnabled}
            onChange={(v) => saveAttentionPrefs({ notifyEnabled: v })}
            label="后台系统通知"
          />
        </div>
      </SettingRow>
      <SettingRow title="完成时提醒" desc="Claude 做完的时候">
        <Switch on={attn.notifyDone} onChange={(v) => saveAttentionPrefs({ notifyDone: v })} label="完成时提醒" />
      </SettingRow>
      <SettingRow title="需要处理或出错时提醒" desc="要你批准、要你回答或者出错的时候">
        <Switch
          on={attn.notifyAttention}
          onChange={(v) => saveAttentionPrefs({ notifyAttention: v })}
          label="需要处理时提醒"
        />
      </SettingRow>
      <SettingRow
        title="额度快用完时提醒"
        desc="5 小时或每周额度用到 80%、95% 时各提醒一次，Claude 和登录了的其他助手都算"
      >
        <Switch
          on={attn.notifyQuota}
          onChange={(v) => saveAttentionPrefs({ notifyQuota: v })}
          label="额度快用完时提醒"
        />
      </SettingRow>
      <SettingRow title="提示音音量" desc="点一下试听">
        <div className="set-actions">
          <Segments<SoundLevel>
            small
            label="提示音音量"
            value={attn.soundLevel}
            onChange={(level) => {
              saveAttentionPrefs({ soundLevel: level });
              if (level !== "off") playCue("done", level, true);
            }}
            options={[
              { value: "off", label: "关闭" },
              { value: "quiet", label: "轻柔" },
              { value: "medium", label: "适中" },
              { value: "loud", label: "清晰" },
            ]}
          />
          {attn.soundLevel !== "off" && (
            <button
              type="button"
              className="p-btn"
              onClick={() => playCue("attention", attn.soundLevel, true)}
              title="试听需要处理时的提醒音"
            >
              试听提醒音
            </button>
          )}
        </div>
      </SettingRow>

      <h3>天鹅</h3>
      <SettingRow title="天鹅位置" desc="像素天鹅站在输入框哪一边">
        <Segments<MascotPos>
          small
          label="天鹅位置"
          value={attn.mascotPos}
          onChange={(mascotPos) => saveAttentionPrefs({ mascotPos })}
          options={[
            { value: "left", label: "左侧" },
            { value: "right", label: "右侧" },
            { value: "hidden", label: "隐藏" },
          ]}
        />
      </SettingRow>
      {attn.mascotPos !== "hidden" && (
        <SettingRow title="天鹅头顶像素气泡" desc="鼠标停上去、做完或等你操作时冒出来">
          <Switch
            on={attn.mascotBubble}
            onChange={(v) => saveAttentionPrefs({ mascotBubble: v })}
            label="头顶像素气泡"
          />
        </SettingRow>
      )}
      {attn.mascotPos !== "hidden" && attn.mascotBubble && (
        <div className="set-sub">
          <SettingRow title="气泡显示 5 小时额度">
            <Switch
              on={attn.mascotFiveHour}
              onChange={(v) => saveAttentionPrefs({ mascotFiveHour: v })}
              label="气泡显示 5 小时额度"
            />
          </SettingRow>
          <SettingRow title="气泡显示本周额度">
            <Switch
              on={attn.mascotWeek}
              onChange={(v) => saveAttentionPrefs({ mascotWeek: v })}
              label="气泡显示本周额度"
            />
          </SettingRow>
          <SettingRow title="气泡显示本对话花费" desc="还没花钱时显示回合数">
            <Switch
              on={attn.mascotSession}
              onChange={(v) => saveAttentionPrefs({ mascotSession: v })}
              label="气泡显示本对话花费"
            />
          </SettingRow>
        </div>
      )}

      {isShell && <h3>版本</h3>}
      {isShell && (
        <SettingRow title="Urd 版本" desc="有新版时窗口上方会提示，也可以在这里直接更新">
          <AppVersionCtl />
        </SettingRow>
      )}

      {isShell && <CoreImport />}
    </div>
  );
}
