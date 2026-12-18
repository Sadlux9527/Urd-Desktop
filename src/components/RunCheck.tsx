import { useState, useSyncExternalStore } from "react";
import { runSelfCheck, selfCheckSnapshot, subscribeSelfCheck } from "../selfcheck";

export function RunCheck({
  folder,
  target,
}: {
  folder: string;
  target?: { account: string; session: string; turnKey: string; turnAt: number };
}) {
  const busy = useSyncExternalStore(subscribeSelfCheck, () => !!selfCheckSnapshot().running[folder]);
  const [missing, setMissing] = useState(false);
  return (
    <>
      <button
        type="button"
        className="p-btn"
        disabled={busy}
        onClick={async () => {
          setMissing(false);
          await runSelfCheck(folder, { ...target, postToChat: !target, onMissing: () => setMissing(true) });
        }}
      >
        {busy ? "自检中…" : "立即自检"}
      </button>
      {missing && (
        <span className="p-muted">
          这个项目没有找到检查项（.claude/launch.json 里的 checks，或 package.json 里的 typecheck / lint / test 脚本）。
        </span>
      )}
    </>
  );
}
