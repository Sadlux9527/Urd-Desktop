import { importNow, useConn } from "../core/conn";
import { SettingRow as Row } from "./settings/SettingRow";
import { ask } from "./ui";

export function CoreImport() {
  const busy = useConn((s) => !!s.busy);
  return (
    <section data-core="import">
      <h3>核心</h3>
      <Row title="重新从官方导入" desc="会打开官方 C2 Cloud，读一遍它的设置，再让它退出。">
        <button
          type="button"
          className="p-btn"
          disabled={busy}
          onClick={async () => {
            if (
              await ask({
                title: "用官方里的设置覆盖这边？",
                body: "账号、权限、文件夹、提示片段、定时任务和备份位置会换成官方里的。在这边改过的 MCP 保留。",
                ok: "导入",
              })
            )
              void importNow();
          }}
        >
          导入…
        </button>
      </Row>
    </section>
  );
}
