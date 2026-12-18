import { isConvEvent, onConvAnswer } from "../cloud/convs";
import { cancelAccountWork, isFileEvent, onFileAnswer } from "../cloud/files";
import { isUndoEvent, onUndoAnswer, resetCloudUndo } from "../cloud/panel";
import { isShellEvent, onShellDone, resetCloudShell } from "../cloud/shell";
import { isTermEvent, onTermEvent, resetCloudTerms } from "../cloud/term";
import { resetCloudSet } from "../cloud/settings";
import { isBilling, onBilling, resetBilling } from "../cloud/billing";
import { resetHandoff } from "../cloud/handoff";
import { resetAgents } from "../cloud/agents";
import { isShare, onShare, resetShare } from "../cloud/share";
import { isBackup, onBackup, resetBackup } from "../cloud/backup";
import { isLocalBackup, onLocalBackup, resetLocalBackup } from "../core/local-backup";
import { resetNet } from "../cloud/net";
import { isResetEvent, onResetEvent, resetResets } from "../cloud/resets";
import { resetUploads } from "../cloud/upload";
import { onAccepted } from "../cloud/send";
import type { C2State } from "./types";

export function consumePrivateReply(v: any, note: C2State["localNote"]): boolean {
  if (v.t !== "event") return false;
  // 订阅和工单：里面有带密钥的链接，先于别的处理交过去，不经过时间线和日志
  if (!v.session && isBilling(v.kind)) {
    onBilling(v.kind, String(v.text ?? ""));
    return true;
  }
  // 分享链接：拿到的人就能看，同样不进记录
  if (isShare(v.kind)) {
    onShare(String(v.session || ""), String(v.text ?? ""));
    return true;
  }
  if (v.kind === "mobile_pair") return true; // 带登录链接，只给 core/conn.ts 画二维码
  if (v.kind === "login_code") return true; // 新登录码，同样只给 core/conn.ts 弹窗显示
  if (isLocalBackup(v.kind)) {
    onLocalBackup(v.kind, String(v.text ?? ""));
    return true;
  }
  if (isBackup(v.kind)) {
    onBackup(v.kind, String(v.text ?? ""));
    return true;
  }
  if (isResetEvent(v.kind)) {
    onResetEvent(v.kind, String(v.text ?? ""), note);
    return true;
  }
  return false;
}

export function consumeServiceReply(kind: string, text: unknown): boolean {
  if (kind === "accepted") {
    onAccepted(String(text || ""));
    return true;
  }
  if (isConvEvent(kind)) {
    onConvAnswer(kind, String(text || ""));
    return true;
  }
  if (isFileEvent(kind)) {
    onFileAnswer(kind, String(text || ""));
    return true;
  }
  if (isUndoEvent(kind)) {
    onUndoAnswer(kind, String(text || ""));
    return true;
  }
  // 终端输出是你的屏幕内容：先交出去，不进下面任何记录
  if (isTermEvent(kind)) {
    onTermEvent(kind, String(text || ""));
    return true;
  }
  if (isShellEvent(kind)) {
    onShellDone(String(text || ""));
    return true;
  }
  return false;
}

export function resetAccountServices() {
  cancelAccountWork();
  resetUploads();
  resetCloudUndo();
  resetCloudShell();
  resetCloudTerms();
  resetCloudSet();
  resetBilling();
  resetHandoff();
  resetShare();
  resetBackup();
  resetLocalBackup();
  resetNet();
  resetResets();
  resetAgents();
}
