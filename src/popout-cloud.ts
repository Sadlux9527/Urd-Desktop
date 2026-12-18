const ITEMS_TABS = new Set(["changes", "output", "tasks", "details"]);
const INVOKE_OK = new Set(["list_dir", "read_text", "run_shell", "find_file", "open_url", "read_attachment"]);
const CLOUD_CONTROL_TYPES = new Set([
  "file_list",
  "file_remove",
  "file_get",
  "file_put",
  "file_cancel",
  "cloud_undo",
  "shell_run",
]);

export function shouldMirrorPopoutField(tab: string, key: string): boolean {
  return key !== "splitItems" && (key !== "items" || ITEMS_TABS.has(tab));
}

export function isPopoutCloudReply(value: unknown): value is { t: "event"; kind: string } {
  if (!value || typeof value !== "object") return false;
  const event = value as { t?: unknown; kind?: unknown };
  return (
    event.t === "event" &&
    typeof event.kind === "string" &&
    /^(file_(part|done|error|list|data|removed)|undo_(done|error)|shell_done)$/.test(event.kind)
  );
}

export function relayPopoutCloudReply(value: unknown, forward: (event: { t: "event"; kind: string }) => void): boolean {
  if (!isPopoutCloudReply(value)) return false;
  forward(value);
  return true;
}

export function canRelayPopoutCloudReply(value: unknown, switching: boolean): boolean {
  return !switching && isPopoutCloudReply(value);
}

export function isPopoutInvokeAllowed(cmd: string, args?: Record<string, unknown>): boolean {
  if (INVOKE_OK.has(cmd)) return true;
  if (cmd !== "control") return false;
  const msg = args?.msg;
  return !!msg && typeof msg === "object" && CLOUD_CONTROL_TYPES.has(String((msg as { t?: unknown }).t || ""));
}
