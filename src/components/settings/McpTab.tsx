import { useEffect, useId, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { isCoreMode } from "../../bridge";
import { mcpIsOn, mcpKey, parseRemoteMcp, sameMcp, type McpRuntimeState, type McpServerCfg } from "../../mcp";
import { McpForm, remoteMcpLogin, remoteMcpScope } from "../McpForm";
import { ManualMcpTools, McpToolTester } from "./McpToolTester";
import { useC2 } from "../../store";
import { discardDraft, draftValue, useEditDraft } from "../../edit-drafts";
import { Switch, ask } from "../ui";
import { previewMcpCommand } from "../../preview-bus";
import * as native from "../../native";
import {
  callInstalledMcpbTool,
  cancelInspectMcpb,
  inspectMcpb,
  installMcpb,
  isMcpbOwnedServer,
  listInstalledMcpb,
  probeInstalledMcpb,
  setMcpbEnabled,
  uninstallMcpb,
  type McpbInspectResult,
  type McpbInstalledExt,
} from "../../mcpb";

// ---- 5. MCP 扩展（/mcp + 本机 .mcpb 安装） ----
function McpCard({
  s,
  rt,
  owned,
  onEdit,
  onDelete,
}: {
  s: McpServerCfg;
  rt?: McpRuntimeState;
  owned: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { toggleMcp, reconnectMcp } = useC2.getState();
  const on = mcpIsOn(s),
    state = on ? rt?.state : undefined;
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const canTest = isCoreMode && !owned && state === "ready";
  if (open && !canTest) setOpen(false);
  const envN = Object.keys(s.env || {}).length;
  const remote = s.url ? null : parseRemoteMcp(s.command);
  const failed = remote && state === "failed";
  const missingNpx =
    failed &&
    /\bnpx['"]?(?:: (?:command )?not found| is not recognized| 不是[内內]部或外部命令)|command not found:\s*npx\b|spawn npx ENOENT/i.test(
      rt?.error || "",
    );
  return (
    <div className="mcp-card mcp-server">
      <div className="mcp-info">
        <b>
          {s.name}
          {remote && <span className="mcp-remote-tag">远程</span>}
        </b>
        <span className="set-d mcp-cmd">
          {s.url || remote?.url || s.command}
          {envN ? ` · ${envN} 个环境变量` : ""}
        </span>
        {canTest ? (
          <button
            type="button"
            className="mcp-st ok mcp-tools-btn"
            aria-expanded={open}
            aria-controls={panelId}
            onClick={() => setOpen(!open)}
          >
            {open ? "▼" : "▶"} 已连接 · {rt!.tools.length} 个工具 · 查看与试调
          </button>
        ) : state === "ready" && rt!.tools.length > 0 ? (
          <details className="mcp-tools">
            <summary className="mcp-st ok">已连接 · {rt!.tools.length} 个工具</summary>
            <span className="set-d">{rt!.tools.join("、")}</span>
          </details>
        ) : (
          <span className={"mcp-st" + (state === "failed" ? " bad" : state === "ready" ? " ok" : "")}>
            {!on
              ? "已停用"
              : state === "ready"
                ? "已连接，但没有提供工具"
                : missingNpx
                  ? "找不到 npx，请先安装 Node.js 再重连。"
                  : state === "failed"
                    ? `启动失败，会自动重试：${rt!.error || "没有说明原因"}`
                    : state
                      ? "正在启动…"
                      : "未连接"}
          </span>
        )}
        {remote && (
          <span className="set-d">
            {remoteMcpScope}
            {on && state !== "ready" && !missingNpx ? remoteMcpLogin : ""}
          </span>
        )}
      </div>
      <div className="mcp-acts">
        {on && (
          <button
            type="button"
            className={failed ? "p-btn primary" : "p-btn"}
            disabled={state === "connecting"}
            onClick={() => reconnectMcp(s.name)}
          >
            重连
          </button>
        )}
        {!owned && (
          <button type="button" className="p-btn" onClick={onEdit}>
            编辑
          </button>
        )}
        {!owned && (
          <button type="button" className="p-btn danger" onClick={onDelete}>
            删除
          </button>
        )}
        <Switch on={on} onChange={(v) => toggleMcp(s.name, v)} label={`开关 ${s.name}`} />
      </div>
      {canTest && open && <ManualMcpTools id={panelId} name={s.name} />}
    </div>
  );
}

interface McpbPreview {
  inspecting: McpbInspectResult;
  cfg: Record<string, string>;
}

export function McpTab() {
  const { mcp, mcpState } = useC2(useShallow((s) => ({ mcp: s.prefs.mcp, mcpState: s.mcpState })));
  const [form, setForm] = useState<{ old?: McpServerCfg } | null>(null);
  const { refreshMcp, toggleMcp, reconnectMcp, importMcp, addMcpServer, removeMcpServer } = useC2.getState();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [exts, setExts] = useState<McpbInstalledExt[]>([]);
  const [nativeOk, setNativeOk] = useState(false);
  // 选好的包和填了一半的配置放在内存草稿里：切页签、关设置回来接着装（暂存目录在取消、重选、装完时删）
  const preview = useEditDraft<McpbPreview>("mcpb", null);
  const inspecting = preview.value?.inspecting ?? null;
  const cfgDraft = preview.value?.cfg ?? {};
  const setInspecting = (v: McpbInspectResult | null, cfg: Record<string, string> = {}) =>
    v ? preview.set({ inspecting: v, cfg }) : preview.discard();
  const setCfgDraft = (f: (d: Record<string, string>) => Record<string, string>) =>
    inspecting && preview.set((prev) => ({ inspecting: prev?.inspecting ?? inspecting, cfg: f(prev?.cfg ?? {}) }));
  const [expandedExt, setExpandedExt] = useState<string | null>(null);
  const hasPreviewMcp = mcp.some((m) => sameMcp(m.name, "c2-preview"));

  const reloadExts = async () => {
    const ok = await native.available();
    setNativeOk(ok);
    if (ok) setExts(await listInstalledMcpb().catch(() => []));
  };

  useEffect(() => {
    refreshMcp();
    reloadExts();
    const t = setInterval(refreshMcp, 2000);
    return () => clearInterval(t);
  }, [refreshMcp]);

  const byName = Object.fromEntries(mcpState.map((x) => [x.name, x]));
  const showPreviewMcpBtn = !hasPreviewMcp || byName["c2-preview"]?.state === "failed";

  const done = (message = "") => {
    setForm(null);
    setNote(message);
  };

  const pickMcpb = async () => {
    setBusy(true);
    setNote("");
    try {
      const dlg = await native.pickFiles(
        {
          title: "选择 .mcpb 扩展包（首版支持自带依赖的 Node stdio 服务）",
          multiple: false,
        },
        60_000,
      );
      if (dlg.status === "unavailable") {
        setNote("打开或校验 .mcpb 失败：原生通道不可用");
        return;
      }
      if (dlg.status !== "picked") return;
      // 新包打开成功了才删旧包的暂存：打不开时旧预览和填了一半的配置还能接着用
      const old = inspecting?.stagingRel;
      const res = await inspectMcpb(dlg.paths[0]);
      if (old) await cancelInspectMcpb(old);
      const initCfg: Record<string, string> = {};
      if (res.manifest?.userConfig) {
        for (const [k, f] of Object.entries(res.manifest.userConfig)) {
          if (f.sensitive) initCfg[k] = "";
          else initCfg[k] = res.existingConfig[k] ?? (f.default !== undefined ? String(f.default) : "");
        }
      }
      setInspecting(res, initCfg);
    } catch (e: any) {
      setNote(`打开或校验 .mcpb 失败：${e?.message || String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const confirmInstallMcpb = async () => {
    if (!inspecting || !inspecting.manifest) return;
    // 防止覆盖用户已手工注册的同名 C2 MCP 服务器
    const existingMcp = mcp.find((m) => sameMcp(m.name, inspecting.manifest!.name));
    if (existingMcp && !isMcpbOwnedServer(existingMcp, inspecting.extId)) {
      setNote(`已阻止安装：C2 中已存在同名手工 MCP 配置「${existingMcp.name}」，为避免覆盖原有配置请先处理冲突项`);
      return;
    }
    setBusy(true);
    setNote("");
    // 装的过程中可能切走又回来选了别的包：只清这次装的这份预览
    const mine = inspecting.stagingRel;
    const dropPreview = () => {
      if ((draftValue("mcpb") as McpbPreview | undefined)?.inspecting.stagingRel === mine) discardDraft("mcpb");
    };
    try {
      const res = await installMcpb(inspecting, cfgDraft);
      if (!res.ok || !res.ext) {
        if (res.stagingCleared) dropPreview();
        setNote(res.error || "安装失败");
        return;
      }
      const { message: regMsg } = await addMcpServer({
        ...existingMcp,
        name: res.ext.mcpName,
        command: res.ext.command,
      });
      if (res.upgradedFrom && res.ext.enabled) await reconnectMcp(res.ext.mcpName);
      dropPreview();
      await reloadExts();
      setExpandedExt(res.ext.extId);
      setNote(
        res.upgradedFrom
          ? `已从 v${res.upgradedFrom} 升级到 v${res.ext.activeVersion}（发现 ${res.ext.tools.length} 个工具，已保留旧版目录）；${regMsg}`
          : `已安装 ${res.ext.displayName} v${res.ext.activeVersion}（发现 ${res.ext.tools.length} 个工具）；${regMsg}`,
      );
    } catch (e: any) {
      setNote(`安装失败：${e?.message || String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="set-pane">
      <div className="set-head-row">
        <div>
          <h3>本机 MCP 服务器</h3>
          <div className="set-d">在你的电脑上运行，Claude 可以调用</div>
        </div>
        <div className="set-actions">
          {nativeOk && (
            <button type="button" className="p-btn" disabled={busy} onClick={pickMcpb}>
              安装 .mcpb 扩展…
            </button>
          )}
          {showPreviewMcpBtn && (
            <button
              type="button"
              className="p-btn"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setNote("");
                try {
                  setNote((await addMcpServer({ name: "c2-preview", command: await previewMcpCommand() })).message);
                  if (hasPreviewMcp) await reconnectMcp("c2-preview");
                } catch (e: any) {
                  setNote(`启用预览 MCP 失败：${e?.message || String(e)}`);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {hasPreviewMcp ? "重试启用预览 MCP" : "启用预览 MCP"}
            </button>
          )}
          <button
            type="button"
            className="p-btn"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setNote("");
              try {
                setNote(await importMcp());
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? "处理中…" : "从其他应用导入"}
          </button>
          <button
            type="button"
            className="p-btn primary"
            onClick={() => {
              setNote("");
              setForm({});
            }}
          >
            添加
          </button>
        </div>
      </div>
      {note && (
        <div className="set-ok" role="status">
          {note}
        </div>
      )}
      {form && !form.old && <McpForm onDone={done} />}

      {inspecting && (
        <div className="mcp-card" style={{ flexDirection: "column", alignItems: "stretch", gap: 10 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <div>
              <b>
                {inspecting.manifest
                  ? `${inspecting.manifest.displayName} v${inspecting.manifest.version}`
                  : "扩展校验未通过"}
              </b>
              {inspecting.manifest?.author && <span className="set-d"> · {inspecting.manifest.author}</span>}
              {inspecting.duplicateVersion ? (
                <span className="set-ok" style={{ marginLeft: 8 }}>
                  重装 v{inspecting.manifest?.version}（新包启动并列出工具后才替换，凭据沿用）
                </span>
              ) : (
                inspecting.upgradeFrom && (
                  <span className="set-ok" style={{ marginLeft: 8 }}>
                    从 v{inspecting.upgradeFrom} 升级（将保留旧版，新版启动并列出工具后才切换）
                  </span>
                )
              )}
            </div>
            <button
              type="button"
              className="p-btn"
              disabled={busy}
              onClick={async () => {
                await cancelInspectMcpb(inspecting.stagingRel);
                setInspecting(null);
              }}
            >
              取消
            </button>
          </div>
          {inspecting.manifest?.description && <div className="set-d">{inspecting.manifest.description}</div>}
          {inspecting.manifest && (
            <div className="set-d">
              类型：{inspecting.manifest.serverType} · 入口：{inspecting.manifest.entryPoint || "（未指定）"} · Node：v
              {inspecting.manifest.currentNode}
              {inspecting.manifest.nodeRequirement ? `（要求 ${inspecting.manifest.nodeRequirement}）` : ""}
            </div>
          )}
          {inspecting.issues.length > 0 && <div className="mcp-st bad">{inspecting.issues.join("；")}</div>}
          {inspecting.notes?.length > 0 && <div className="mcp-st">{inspecting.notes.join("；")}</div>}
          {inspecting.ok && inspecting.manifest && Object.keys(inspecting.manifest.userConfig).length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {Object.entries(inspecting.manifest.userConfig).map(([k, f]) => {
                const keptSecret = f.sensitive && inspecting.existingSecretKeys.includes(k);
                return (
                  <label key={k} style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                    <span className="set-t">
                      {f.title}
                      {f.required ? " *" : ""}
                      {f.sensitive ? "（敏感凭据：仅存 0600 本机文件，不写入 C2 偏好）" : ""}
                    </span>
                    {f.description && <span className="set-d">{f.description}</span>}
                    <input
                      type={f.sensitive ? "password" : "text"}
                      className="set-input"
                      value={cfgDraft[k] ?? ""}
                      placeholder={
                        keptSecret ? "已保存凭据（留空沿用旧值）" : f.default !== undefined ? String(f.default) : ""
                      }
                      onChange={(e) => setCfgDraft((d) => ({ ...d, [k]: e.target.value }))}
                    />
                  </label>
                );
              })}
            </div>
          )}
          <div className="set-actions">
            <button
              type="button"
              className="p-btn primary"
              disabled={busy || !inspecting.ok}
              onClick={confirmInstallMcpb}
            >
              {busy
                ? "启动校验中…"
                : inspecting.duplicateVersion
                  ? "验证并重装"
                  : inspecting.upgradeFrom
                    ? "验证新版并升级"
                    : "安装并校验工具"}
            </button>
          </div>
        </div>
      )}

      {exts.length > 0 && (
        <>
          <h3>已安装的 .mcpb 扩展</h3>
          <div className="mcp-list">
            {exts.map((ext) => {
              const open = expandedExt === ext.extId;
              return (
                <div
                  key={ext.extId}
                  className="mcp-card"
                  style={{ flexDirection: "column", alignItems: "stretch", gap: 8 }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
                    <div className="mcp-info">
                      <b>
                        {ext.displayName} <span className="set-d">v{ext.activeVersion}</span>
                      </b>
                      <span className="set-d">
                        {ext.description || ext.mcpName}
                        {ext.versions.length > 1 ? ` · 已保留版本：${ext.versions.join(", ")}` : ""}
                        {ext.secretKeys.length ? ` · 已隔离保存 ${ext.secretKeys.length} 项凭据` : ""}
                      </span>
                      <span className={"mcp-st" + (ext.enabled ? " ok" : "")}>
                        {ext.enabled ? `已启用 · ${ext.tools.length} 个工具` : "已禁用"}
                      </span>
                    </div>
                    <div className="mcp-acts">
                      <button
                        type="button"
                        className="p-btn"
                        disabled={busy}
                        onClick={() => setExpandedExt(open ? null : ext.extId)}
                      >
                        {open ? "收起工具" : `工具与试调 (${ext.tools.length})`}
                      </button>
                      <Switch
                        on={ext.enabled}
                        label={`开关扩展 ${ext.displayName}`}
                        onChange={async (v) => {
                          setBusy(true);
                          try {
                            await setMcpbEnabled(ext.extId, v);
                            await toggleMcp(ext.mcpName, v);
                            await reloadExts();
                          } finally {
                            setBusy(false);
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="p-btn danger"
                        disabled={busy}
                        onClick={async () => {
                          const h = await native.hello();
                          const extDir = h?.dataDir
                            ? `${h.dataDir.replace(/[\\/]+$/, "")}/extensions/${ext.extId} 下`
                            : "它";
                          const ok = await ask({
                            title: `卸载扩展「${ext.displayName}」？`,
                            body: `将注销 ${ext.mcpName}，并删除 ${extDir}的全部版本和凭据。`,
                            ok: "卸载",
                            danger: true,
                          });
                          if (!ok) return;
                          setBusy(true);
                          setNote("");
                          try {
                            const existingMcp = mcp.find((m) => sameMcp(m.name, ext.mcpName));
                            if (existingMcp && isMcpbOwnedServer(existingMcp, ext.extId)) {
                              const reg = await removeMcpServer(ext.mcpName);
                              if (!reg.ok) {
                                setNote(`卸载已中止：${reg.message}（保留扩展文件与凭据）`);
                                return;
                              }
                              await uninstallMcpb(ext.extId);
                              await reloadExts();
                              setNote(`已卸载 ${ext.displayName}（${reg.message}）`);
                            } else {
                              // 若 C2 里同名项不属于本扩展，仅删本扩展目录，不动手工 MCP
                              await uninstallMcpb(ext.extId);
                              await reloadExts();
                              setNote(
                                `已卸载本地扩展 ${ext.displayName}${existingMcp ? `（未改动同名手工 MCP「${existingMcp.name}」）` : ""}`,
                              );
                            }
                          } finally {
                            setBusy(false);
                          }
                        }}
                      >
                        卸载
                      </button>
                    </div>
                  </div>
                  {open && (
                    <McpToolTester
                      tools={ext.tools}
                      busy={busy}
                      call={async (tool, args) => {
                        setBusy(true);
                        try {
                          const r = await callInstalledMcpbTool(ext.extId, tool, args);
                          if (!r.ok) throw new Error(r.error || "未知错误");
                          return r.result ?? {};
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      <button
                        type="button"
                        className="p-btn"
                        disabled={busy}
                        onClick={async () => {
                          setBusy(true);
                          try {
                            const p = await probeInstalledMcpb(ext.extId);
                            await reloadExts();
                            setNote(
                              p.ok
                                ? `${ext.displayName} 探测成功：${(p.tools || []).length} 个工具`
                                : `探测失败：${p.error}`,
                            );
                          } finally {
                            setBusy(false);
                          }
                        }}
                      >
                        重新探测工具
                      </button>
                    </McpToolTester>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}

      {!mcp.length ? (
        !form && <div className="p-empty">还没有 MCP 服务器。</div>
      ) : (
        <div className="mcp-list">
          {mcp.map((s) =>
            form?.old?.name === s.name ? (
              <McpForm key={s.name} old={form.old} onDone={done} />
            ) : (
              <McpCard
                key={s.name}
                s={s}
                rt={byName[mcpKey(s.name)]}
                owned={exts.some((x) => isMcpbOwnedServer(s, x.extId))}
                onEdit={() => {
                  setNote("");
                  setForm({ old: s });
                }}
                onDelete={async () => {
                  if (
                    !(await ask({
                      title: `删除「${s.name}」？`,
                      body: "会停掉这个服务器，并从列表里去掉它的启动命令和环境变量。",
                      ok: "删除",
                      danger: true,
                    }))
                  )
                    return;
                  done((await removeMcpServer(s.name)).message);
                }}
              />
            ),
          )}
        </div>
      )}
    </div>
  );
}
