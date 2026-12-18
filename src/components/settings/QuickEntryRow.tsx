import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState, type KeyboardEvent } from "react";
import { isMac } from "../../paths";
import { Switch } from "../ui";
import { SettingRow } from "./SettingRow";

const recommended = "Alt+Shift+Space";
const symbols: Record<string, string> = { Cmd: "⌘", Ctrl: "⌃", Alt: "⌥", Shift: "⇧" };
const display = (key: string) =>
  isMac()
    ? key
        .split("+")
        .map((part) => symbols[part] ?? part)
        .join("")
    : key.replace("Cmd+", "Win+");

type ShortcutStatus = { shortcut: string | null; active: boolean; error: string | null };

export function QuickEntryRow() {
  const [current, setCurrent] = useState<string | null>(null);
  const [active, setActive] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    void invoke<ShortcutStatus>("quick_entry_get_shortcut")
      .then(
        (status) => {
          setCurrent(status.shortcut);
          setActive(status.active);
          setError(status.error ?? "");
        },
        (e) => setError(String(e)),
      )
      .finally(() => setBusy(false));
  }, []);

  async function change(shortcut: string | null) {
    setBusy(true);
    setError("");
    try {
      await invoke("quick_entry_set_shortcut", { shortcut });
      setCurrent(shortcut);
      setActive(!!shortcut);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  function record(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Tab" && !e.metaKey && !e.altKey && !e.ctrlKey) return;
    e.stopPropagation();
    e.preventDefault();
    if (busy || e.repeat) return;
    if (e.key === "Escape") {
      e.currentTarget.blur();
      return;
    }
    if (["Meta", "Control", "Shift", "Alt", "AltGraph"].includes(e.key)) return;
    if (!e.ctrlKey && !e.altKey && !e.metaKey) {
      setError("快捷键需要 Ctrl、Alt 或 Cmd/Win");
      return;
    }
    const mods = [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && "Cmd"].filter(Boolean);
    const key = e.code.replace(/^(Key|Digit)/, "");
    void change([...mods, key].join("+"));
  }

  return (
    <div className="quick-setting">
      <SettingRow
        title="全局快捷输入条"
        desc="仅在 Urd 运行时有效，包括开启「关闭窗口后保持运行」后藏在托盘时。点击按键框可录制并启用新组合。"
      >
        <input
          className="set-input"
          aria-label="录制快捷键"
          readOnly
          disabled={busy}
          value={display(current || recommended)}
          onKeyDown={record}
        />
        <Switch
          label="全局快捷输入条"
          disabled={busy}
          on={active}
          onChange={(on) => void change(on ? (current ?? recommended) : null)}
        />
      </SettingRow>
      {error && (
        <div className="set-d" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}
