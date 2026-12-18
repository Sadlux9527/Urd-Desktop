// 右侧面板「成品」标签：显示在聊天代码块上点「预览成品」存下来的成品。
// 选成品、切版本、刷新、在浏览器打开、改名、删除、装成 App。页面放在 <iframe sandbox="allow-scripts" srcdoc>，
// 和宿主之间传递存储、下载请求和运行报错（artifacts/host.ts）。
// 表格成品另有「存成新版本」「附到输入框」，用的是 data.json 里存的编辑（artifacts/sheet.ts）。
import { useEffect, useMemo, useRef, useState } from "react";
import * as native from "../native";
import { diffOf, type DiffOp } from "../activity";
import { atPath, IS_WIN } from "../paths";
import { showArtifactInPopout } from "../popout";
import { useC2 } from "../store";
import { KIND_LABEL, buildPage, newToken } from "../artifacts/build";
import { attachHost } from "../artifacts/host";
import * as A from "../artifacts/store";
import * as S from "../artifacts/sheet";
import * as I from "../artifacts/install";
import * as P from "../project/store";
import { ChevronDownIcon, CloseIcon, ExternalIcon, RefreshIcon } from "./icons";
import { PopItem, Popover, ask, askText, choose, menuKeys } from "./ui";
import { ReviewDiff } from "./ReviewDiff";

/** 这一版用的设计规范生成的 CSS；没记规范的版本返回 null。 */
function designOf(v: A.ArtVersion): Promise<{ css: string; v: number } | null> {
  return P.designFor(v.design);
}

const when = (ms: number) => {
  const d = new Date(ms);
  const today = new Date().toDateString() === d.toDateString();
  return today
    ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString([], { month: "numeric", day: "numeric" }) +
        " " +
        d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
};
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const sizeText = (b: number) =>
  b < 1024 ? b + " B" : b < 1048576 ? (b / 1024).toFixed(1) + " KB" : (b / 1048576).toFixed(1) + " MB";

/**
 * 聊天代码块上的「预览成品」（markdown.ts 生成按钮，Chat / SplitPane 的点击委托调这里）。
 * 存成成品（同一会话、同一类型且右侧开着的成品 → 新版本），然后打开右侧「成品」标签。
 */
export async function previewCodeBlock(btn: HTMLElement, session: string | null): Promise<void> {
  const box = btn.closest<HTMLElement>(".code");
  const kind = box?.dataset.art as A.ArtKind | undefined;
  const code = box?.querySelector("code")?.textContent || "";
  if (!kind || !code.trim() || btn.dataset.busy) return;
  btn.dataset.busy = "1";
  btn.textContent = "正在存…";
  try {
    // 会话所在文件夹有项目设计规范时，记下这一版用的是第几版规范
    const st0 = useC2.getState();
    const folder = session ? st0.sessions.find((c) => c.id === session)?.folder : st0.folder;
    const { meta } = await A.saveFromCode({ kind, source: code, session, design: await P.currentDesign(folder) });
    showArtifactInPopout(meta.id);
    const st = useC2.getState();
    st.setPanelTab("artifacts");
    st.setPanel(true);
    btn.textContent = "预览成品";
  } catch (e) {
    btn.textContent = "没存上";
    btn.title = errText(e);
    setTimeout(() => {
      btn.textContent = "预览成品";
    }, 2500);
  } finally {
    delete btn.dataset.busy;
  }
}

function VersionDiff({ meta, base }: { meta: A.ArtMeta; base: number }) {
  const [ops, setOps] = useState<DiffOp[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    setError("");
    Promise.all([A.readSource(meta, base), A.readSource(meta, meta.current)])
      .then(([old, current]) => {
        if (live) setOps(diffOf({ old, new: current }).ops);
      })
      .catch((e) => {
        if (live) setError(errText(e));
      });
    return () => {
      live = false;
    };
  }, [meta.id, meta.current, base]);
  if (error) return <div className="p-err">{error}</div>;
  if (!ops) return <div className="p-muted">读取源码…</div>;
  if (ops.every(([op]) => op === " ")) return <div className="p-empty">两版源码相同</div>;
  return (
    <ReviewDiff file={meta.title} compareKey={`${meta.id}:${base}:${meta.current}`} ops={ops} annotatable={false} />
  );
}

export function ArtifactsTab() {
  const { list, openId, loaded, error, notice } = A.useArtifacts();
  const session = useC2((s) => s.current);
  const [ok, setOk] = useState<boolean | null>(null);
  const [rev, setRev] = useState(0);
  const [page, setPage] = useState<{ key: string; html: string; token: string } | null>(null);
  const [busy, setBusy] = useState("");
  const [status, setStatus] = useState("");
  const [errors, setErrors] = useState<{ message: string; detail: string }[]>([]);
  const [base, setBase] = useState<number | null>(null);
  const [pickOpen, setPickOpen] = useState(false);
  const [verOpen, setVerOpen] = useState(false);
  const pickBtn = useRef<HTMLButtonElement>(null);
  const verBtn = useRef<HTMLButtonElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  // 成品 ID 与令牌原子绑定，切换成品/版本开始即撤销旧绑定，防止旧页自动保存写串到新成品
  const activeRef = useRef<{ artId: string; token: string }>({ artId: "", token: "" });
  const loads = useRef(0);

  const meta = list.find((m) => m.id === openId) ?? null;
  const shortcut = IS_WIN && meta?.app?.kind === "win-lnk" ? meta.app : null;
  const [missing, setMissing] = useState("");
  useEffect(() => {
    if (!pickOpen || !shortcut) {
      setMissing("");
      return;
    }
    let live = true;
    Promise.all([native.stat(shortcut.path), shortcut.desktopPath ? native.stat(shortcut.desktopPath) : null])
      .then(([menu, desktop]) => {
        if (live) setMissing(!menu.exists ? "开始菜单" : desktop && !desktop.exists ? "桌面" : "");
      })
      .catch((e) => {
        if (live) setStatus(errText(e));
      });
    return () => {
      live = false;
    };
  }, [pickOpen, shortcut]);

  useEffect(() => {
    A.available().then((v) => {
      setOk(v);
      if (v && !A.useArtifacts.getState().loaded) A.useArtifacts.getState().refresh();
    });
  }, []);

  // 生成页面：换成品、换版本、刷新时重做
  const n = meta?.current ?? 0;
  useEffect(() => {
    activeRef.current = { artId: "", token: "" };
    setErrors([]);
    setBase(null);
    if (!meta) {
      setPage(null);
      return;
    }
    let live = true;
    const token = newToken();
    const targetId = meta.id;
    A.useArtifacts.getState().setError("");
    setBusy("载入中…");
    (async () => {
      const src = await A.readSource(meta, n);
      const v = meta.versions.find((x) => x.n === n)!;
      const html = await buildPage(v.kind, src, {
        token,
        id: targetId,
        title: meta.title,
        version: n,
        design: await designOf(v),
      }).catch((e) => {
        if (live) {
          setPage(null);
          setErrors([{ message: errText(e), detail: "" }]);
        }
        return null;
      });
      if (html === null) return;
      if (!live) return;
      activeRef.current = { artId: targetId, token };
      loads.current = 0;
      setPage({ key: `${targetId}:${n}:${rev}`, html, token });
    })()
      .catch((e) => {
        if (live) {
          setPage(null);
          A.useArtifacts.getState().setError(errText(e));
        }
      })
      .finally(() => {
        if (live) setBusy("");
      });
    return () => {
      live = false;
      activeRef.current = { artId: "", token: "" };
    };
    // meta.versions 变了（加了一版）也要重做，所以依赖 updated
  }, [meta?.id, n, meta?.updated, rev]); // eslint-disable-line react-hooks/exhaustive-deps

  // 宿主消息
  useEffect(
    () =>
      attachHost({
        frame: () => frame.current,
        token: () => activeRef.current.token,
        artId: () => activeRef.current.artId,
        onError: (message, detail) =>
          setErrors((prev) =>
            prev.length >= 10 || prev.some((e) => e.message === message) ? prev : [...prev, { message, detail }],
          ),
        onEvent: (ev) => {
          if (!ev.ok) setStatus(`${ev.type === "download" ? "下载" : "存数据"}没成功：${ev.detail}`);
          else if (ev.type === "download") setStatus("");
        },
      }),
    [],
  );

  const onLoad = () => {
    loads.current++;
    // srcdoc 只该载入一次；再来一次说明成品自己跳到了别的页面
    if (loads.current > 1) {
      setStatus("成品想跳转到别的页面，已拦下并重新载入");
      setRev((r) => r + 1);
    }
  };

  const sorted = useMemo(() => {
    const mine = list.filter((m) => m.session && m.session === session);
    const rest = list.filter((m) => !(m.session && m.session === session));
    return { mine, rest };
  }, [list, session]);

  const pickVersion = async (v: number) => {
    setVerOpen(false);
    setBase(null);
    if (!meta || v === meta.current) return;
    try {
      A.useArtifacts.getState().put(await A.setCurrent(meta.id, v));
      setStatus("");
    } catch (e) {
      setStatus(errText(e));
    }
  };

  const openExternal = async () => {
    if (!meta) return;
    try {
      const v = meta.versions.find((x) => x.n === meta.current)!;
      const html = await buildPage(v.kind, await A.readSource(meta, v.n), {
        token: newToken(),
        id: meta.id,
        title: meta.title,
        version: v.n,
        standalone: true,
        data: await A.readData(meta.id),
        design: await designOf(v),
      });
      const path = await A.writeExport(meta, v.n, html);
      await native.call("ws.open", { path });
      setStatus("已在浏览器打开（那边改的数据不会回到 C2）");
    } catch (e) {
      setStatus("没打开：" + errText(e));
    }
  };

  const remove = async () => {
    if (!meta) return;
    const note = shortcut
      ? "快捷方式也会一并移除。"
      : !IS_WIN && meta.app
        ? `装成的 App（${meta.app.path}）和 App 的数据不动，要删先「卸载 App」。`
        : "";
    const yes = await ask({
      title: `删除「${meta.title}」？`,
      body: `${meta.versions.length} 个版本和它存的数据都会删掉，不能恢复。` + note,
      ok: "删除",
      danger: true,
    });
    if (!yes) return;
    try {
      await A.removeArtifact(meta.id);
      A.useArtifacts.getState().drop(meta.id);
      setStatus("");
    } catch (e) {
      setStatus("没删掉：" + errText(e));
    }
  };

  const rename = async () => {
    if (!meta) return;
    const t = await askText({ title: "成品名称", value: meta.title, ok: "保存" });
    if (t == null || !t.trim() || t.trim() === meta.title) return;
    try {
      A.useArtifacts.getState().put(await A.rename(meta.id, t));
    } catch (e) {
      setStatus(errText(e));
    }
  };

  const split = async () => {
    if (!notice) return;
    try {
      await A.splitToNew(notice);
      setStatus("");
    } catch (e) {
      setStatus(errText(e));
    }
  };

  // ---- 表格 ----
  /** 把在这版上的编辑存成新的一版；存完编辑就是新版原样，旧的编辑挖到 sheet.prev 留备份 */
  const sheetToVersion = async () => {
    if (!meta) return;
    try {
      await S.saveFrame(frame.current?.contentWindow);
      const r = await S.saveEditsAsVersion(meta);
      if (!r.edited) {
        setStatus(`v${meta.current} 上还没有编辑，不用存新版本`);
        return;
      }
      A.useArtifacts.getState().put(r.meta);
      setStatus(r.added ? `编辑存成了 v${r.meta.current}（${r.rows} 行）` : `和 v${r.meta.current} 一样，没有加新版本`);
      setRev((x) => x + 1);
    } catch (err) {
      setStatus("没存上：" + errText(err));
    }
  };
  /** 把表格现在的样子写成 CSV，以 @路径 放进输入框，发给 Claude 看 */
  const sheetToDraft = async () => {
    if (!meta) return;
    try {
      await S.saveFrame(frame.current?.contentWindow);
      const { csv, edited, rows } = await S.currentCsv(meta);
      const path = await A.writeExportFile(
        meta,
        `${A.safeName(meta.title)}-v${meta.current}${edited ? "-编辑" : ""}.csv`,
        csv,
      );
      useC2.getState().insertDraft(`${atPath("", path)} `);
      setStatus(`已把 ${rows} 行${edited ? "（带编辑）" : ""}放进输入框：${path}`);
    } catch (e) {
      setStatus("没放进去：" + errText(e));
    }
  };

  // ---- 装成 App ----
  const [appBusy, setAppBusy] = useState(false);
  const installApp = async () => {
    if (!meta || appBusy) return;
    setAppBusy(true);
    try {
      if (IS_WIN) {
        let desktop = !shortcut || !!shortcut.desktopPath;
        const body = (
          <div>
            <p>在开始菜单的「Urd 成品」里创建快捷方式。打开时使用当前版本，数据与这里共用。</p>
            <label>
              <input
                type="checkbox"
                defaultChecked={desktop}
                onChange={(e) => {
                  desktop = e.target.checked;
                }}
              />
              同时放一个到桌面
            </label>
          </div>
        );
        if (!(await ask({ title: `把「${meta.title}」装成应用？`, body, ok: "安装" }))) return;
        A.useArtifacts.getState().put(await I.installShortcut(meta, desktop));
        setStatus(`已装到开始菜单的「Urd 成品」${desktop ? "和桌面" : ""}`);
        return;
      }
      const v = meta.versions.find((x) => x.n === meta.current)!;
      const r = await I.install(meta, { design: await designOf(v), step: setStatus });
      A.useArtifacts.getState().put(r.meta);
      const dataDir = await I.dataDirOf(meta.id);
      setStatus(
        [
          `已把 v${r.meta.app!.n} 装成 App：${r.path}`,
          `数据在 ${dataDir}/data.json${r.seeded ? "（从 C2 里这个成品的数据复制了一份做起点，之后两边各存各的）" : ""}`,
          r.running ? "App 开着：退出后再打开才是新装的这版。" : "",
          r.moved ? `改过名，旧的 ${r.moved} 已挪进废纸篓。` : "",
        ]
          .filter(Boolean)
          .join("\n"),
      );
    } catch (e) {
      setStatus(errText(e));
    } finally {
      setAppBusy(false);
    }
  };
  const openApp = async () => {
    if (!meta) return;
    try {
      await I.openApp(meta);
      setStatus("");
    } catch (e) {
      setStatus(errText(e));
    }
  };
  const uninstallApp = async () => {
    if (!meta?.app) return;
    try {
      if (shortcut) {
        if (
          !(await ask({
            title: `卸载「${meta.title}」？`,
            body: "移除应用快捷方式和图标，保留成品和它存的数据。",
            ok: "卸载",
            danger: true,
          }))
        )
          return;
        A.useArtifacts.getState().put(await I.uninstallShortcut(meta.id));
        setStatus("已卸载，成品和数据都还在");
        return;
      }
      const info = await I.describe(meta);
      const body = (
        <div className="art-uninstall">
          <p>
            「只删 App」把这个挪进废纸篓：
            <br />
            <code>{info.appPath}</code>
            {!info.appExists && "（已经不在了）"}
          </p>
          <p>
            「连数据一起删」再加上 App 自己存的数据{info.dataBytes ? `（${sizeText(info.dataBytes)}）` : ""}：<br />
            <code>{info.dataPath}</code>
            {!info.dataExists && "（没有）"}
          </p>
          <p>
            C2 里的这个成品、各个版本和它在 C2 里存的数据都不动。都是挪进废纸篓，反悔了可以从废纸篓放回去。
            {info.running && " App 现在开着，先退出它再卸载。"}
          </p>
        </div>
      );
      const c = await choose({
        title: `卸载「${meta.title}」App？`,
        body,
        ok: "只删 App",
        extra: "连数据一起删",
        danger: true,
      });
      if (c === "cancel") return;
      const r = await I.uninstall(meta, c === "extra");
      A.useArtifacts.getState().put(r.meta);
      setStatus(r.trashed.length ? "已挪进废纸篓：\n" + r.trashed.join("\n") : "App 已经不在了，只清了记录");
    } catch (e) {
      setStatus("没卸载掉：" + errText(e));
    }
  };

  if (ok === false) return <div className="p-empty">这个窗口连不上本机，读不了成品。</div>;
  if (ok === null || !loaded) return <div className="p-empty">读取成品…</div>;
  if (!meta) {
    return (
      <div className="p-empty">
        还没有成品。
        <br />
        回复里的 HTML、SVG、Markdown、JSX、TSX、CSV 代码块上点「预览成品」，就会在这里打开。
        {error && (
          <div className="p-err" style={{ marginTop: 10, textAlign: "left" }}>
            {error}
          </div>
        )}
      </div>
    );
  }

  const row = (m: A.ArtMeta) => (
    <PopItem
      key={m.id}
      tick={m.id === openId}
      onClick={() => {
        A.useArtifacts.getState().open(m.id);
        setPickOpen(false);
        setStatus("");
      }}
      desc={`${KIND_LABEL[m.kind]} · v${m.current}${m.versions.length > 1 ? `／共 ${m.versions.length} 版` : ""} · ${when(m.updated)}`}
    >
      {m.title}
    </PopItem>
  );

  const requestFix = () => {
    const kind = meta.versions.find((v) => v.n === n)?.kind ?? meta.kind;
    const report = errors
      .map(({ message, detail }) => {
        const hint = message === "Script error." ? "（引擎没给出具体报错，可能是页面脚本顶层出错）" : "";
        return [message, hint, detail].filter(Boolean).join("\n");
      })
      .join("\n\n");
    const fence = "`".repeat((report.match(/`{3,}/g) ?? []).reduce((max, s) => Math.max(max, s.length + 1), 3));
    useC2
      .getState()
      .insertDraft(
        `请修复成品「${meta.title}」（${KIND_LABEL[kind]}，v${n}）的报错：\n${fence}\n${report}\n${fence}\n`,
      );
  };

  return (
    <div className="p-preview">
      <div className="p-preview-bar">
        <button
          ref={pickBtn}
          type="button"
          className="p-btn art-pick"
          onClick={() => setPickOpen((o) => !o)}
          aria-haspopup="menu"
          aria-expanded={pickOpen}
          title="换一个成品"
        >
          <span className="art-pick-name">{meta.title}</span>
          <ChevronDownIcon size={12} />
        </button>
        <button
          ref={verBtn}
          type="button"
          className="p-btn"
          onClick={() => setVerOpen((o) => !o)}
          aria-haspopup="menu"
          aria-expanded={verOpen}
          title="切换版本"
        >
          v{meta.current}
          {meta.versions.length > 1 ? ` / ${meta.versions.length}` : ""} <ChevronDownIcon size={12} />
        </button>
        {(() => {
          const d = meta.versions.find((x) => x.n === meta.current)?.design;
          return d ? (
            <span className="art-design" title={`这一版生成时用的是项目「${d.name}」的设计规范 v${d.v}`}>
              规范 v{d.v}
            </span>
          ) : null;
        })()}
        <span className="art-gap" />
        {meta.versions.find((x) => x.n === meta.current)?.kind === "sheet" && (
          <>
            <button type="button" className="p-btn" onClick={sheetToVersion} title="把在这版上的编辑存成新的一版">
              存成新版本
            </button>
            <button
              type="button"
              className="p-btn"
              onClick={sheetToDraft}
              title="把表格现在的样子存成 CSV，以 @路径 放进输入框"
            >
              附到输入框
            </button>
          </>
        )}
        {shortcut ? (
          <button type="button" className="p-btn" onClick={openApp} title="打开成品窗口">
            打开
          </button>
        ) : (
          !IS_WIN &&
          meta.app && (
            <button
              type="button"
              className="p-btn"
              onClick={openApp}
              title={`打开装好的 App（v${meta.app.n}）：${meta.app.path}`}
            >
              App
            </button>
          )
        )}
        <button
          type="button"
          className="p-btn"
          onClick={() => setRev((r) => r + 1)}
          title="重新载入"
          aria-label="重新载入"
        >
          <RefreshIcon size={13} />
        </button>
        <button
          type="button"
          className="p-btn"
          onClick={openExternal}
          title="在浏览器打开（单文件页面）"
          aria-label="在浏览器打开"
        >
          <ExternalIcon size={13} />
        </button>
      </div>
      <Popover
        open={pickOpen}
        onClose={() => setPickOpen(false)}
        anchor={pickBtn}
        side="below-left"
        label="成品列表"
        className="art-pop"
      >
        <div role="menu" className="pop-body" onKeyDown={menuKeys}>
          {sorted.mine.length > 0 && <div className="pop-label">这个对话</div>}
          {sorted.mine.map(row)}
          {sorted.mine.length > 0 && sorted.rest.length > 0 && <div className="pop-sep" />}
          {sorted.rest.length > 0 && sorted.mine.length > 0 && <div className="pop-label">其他</div>}
          {sorted.rest.map(row)}
          <div className="pop-sep" />
          <PopItem
            onClick={() => {
              setPickOpen(false);
              rename();
            }}
          >
            改名…
          </PopItem>
          {IS_WIN ? (
            <>
              {(!shortcut || missing) && (
                <PopItem
                  disabled={appBusy}
                  onClick={() => {
                    setPickOpen(false);
                    installApp();
                  }}
                  desc={missing ? `${missing}的快捷方式不在了` : "在开始菜单创建快捷方式，可同时放到桌面"}
                >
                  {shortcut ? "重新装成应用" : "装成应用"}
                </PopItem>
              )}
              {shortcut && (
                <>
                  <PopItem
                    onClick={() => {
                      setPickOpen(false);
                      openApp();
                    }}
                  >
                    打开成品窗口
                  </PopItem>
                  <PopItem
                    disabled={missing === "开始菜单"}
                    onClick={() => {
                      setPickOpen(false);
                      native.call("ws.reveal", { path: shortcut.path }).catch((e) => setStatus(errText(e)));
                    }}
                  >
                    在资源管理器里显示
                  </PopItem>
                  <PopItem
                    disabled={appBusy}
                    onClick={() => {
                      setPickOpen(false);
                      uninstallApp();
                    }}
                  >
                    卸载
                  </PopItem>
                </>
              )}
            </>
          ) : (
            <>
              <PopItem
                onClick={() => {
                  setPickOpen(false);
                  installApp();
                }}
                desc={
                  meta.app
                    ? `现在装的是 v${meta.app.n} · ${when(meta.app.at)}`
                    : "装到 ~/Applications/C2 成品，可以放进 Dock"
                }
              >
                {appBusy ? "正在装…" : meta.app ? `重新装成 App（v${meta.current}）` : `装成 App（v${meta.current}）`}
              </PopItem>
              {meta.app && (
                <PopItem
                  onClick={() => {
                    setPickOpen(false);
                    openApp();
                  }}
                >
                  打开 App
                </PopItem>
              )}
              {meta.app && (
                <PopItem
                  onClick={() => {
                    setPickOpen(false);
                    uninstallApp();
                  }}
                >
                  卸载 App…
                </PopItem>
              )}
            </>
          )}
          <PopItem
            danger
            disabled={IS_WIN && appBusy}
            onClick={() => {
              setPickOpen(false);
              remove();
            }}
          >
            删除这个成品…
          </PopItem>
        </div>
      </Popover>
      <Popover
        open={verOpen}
        onClose={() => setVerOpen(false)}
        anchor={verBtn}
        side="below-left"
        label="版本"
        className="art-pop"
      >
        <div role="menu" className="pop-body" onKeyDown={menuKeys}>
          {[...meta.versions].reverse().map((v) => (
            <PopItem
              key={v.n}
              tick={v.n === meta.current}
              onClick={() => pickVersion(v.n)}
              desc={`${KIND_LABEL[v.kind]} · ${v.chars} 字 · ${when(v.at)}${v.design ? ` · ${v.design.name} 规范 v${v.design.v}` : ""}`}
            >
              v{v.n}
            </PopItem>
          ))}
          {meta.versions.length >= 2 && (
            <>
              <div className="pop-sep" />
              <div className="pop-label">与当前版对比</div>
              {[...meta.versions]
                .reverse()
                .filter((v) => v.n !== n)
                .map((v) => (
                  <PopItem
                    key={v.n}
                    onClick={() => {
                      setVerOpen(false);
                      setBase(v.n);
                    }}
                  >
                    与 v{v.n} 对比
                  </PopItem>
                ))}
            </>
          )}
        </div>
      </Popover>
      {notice && notice.id === meta.id && (
        <div className="art-note">
          <span>{notice.text}</span>
          {notice.undo && (
            <button type="button" className="p-btn" onClick={split}>
              改存为新成品
            </button>
          )}
          <button
            type="button"
            className="p-btn"
            onClick={() => A.useArtifacts.getState().setNotice(null)}
            aria-label="关掉提示"
          >
            <CloseIcon size={13} />
          </button>
        </div>
      )}
      {(error || status) && <div className={error ? "p-err" : "p-muted art-status"}>{error || status}</div>}
      {errors.length > 0 && (
        <div className="p-err art-errors" role="alert">
          <span>{errors.map((e) => e.message).join("\n")}</span>
          <button type="button" className="p-btn" onClick={requestFix}>
            让 Claude 修
          </button>
        </div>
      )}
      {base !== null && (
        <>
          <div className="art-compare">
            <span>
              源码对比 · v{base} → v{n}
            </span>
            <button type="button" className="p-btn" onClick={() => setBase(null)}>
              返回预览
            </button>
          </div>
          <VersionDiff key={`${meta.id}:${base}:${n}`} meta={meta} base={base} />
        </>
      )}
      {/* 对比时保留页面，返回后表格编辑和其他运行状态不丢。 */}
      {page ? (
        <iframe
          hidden={base !== null}
          key={page.key}
          ref={frame}
          className="p-preview-frame"
          sandbox="allow-scripts"
          srcDoc={page.html}
          title={`成品：${meta.title}`}
          onLoad={onLoad}
        />
      ) : (
        base === null && <div className="p-empty">{busy || "没有内容"}</div>
      )}
    </div>
  );
}
