import { useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { buildPage, newToken } from "../artifacts/build";
import { attachHost } from "../artifacts/host";
import { get, readSource } from "../artifacts/store";
import * as native from "../native";
import { designFor } from "../project/store";

interface Page {
  title: string;
  html: string;
  token: string;
}

export function StandaloneArtifact({ id }: { id: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [page, setPage] = useState<Page | null>(null);
  const [message, setMessage] = useState("");

  useEffect(() => {
    let request = 0,
      current = "",
      token = "";
    const detach = attachHost({ frame: () => frame.current, token: () => token, artId: () => id });
    const refresh = async () => {
      const seq = ++request;
      try {
        const meta = await get(id);
        if (seq !== request) return;
        if (!meta) {
          current = "";
          token = "";
          setPage(null);
          setMessage("这个成品已经删除了");
          return;
        }
        const version = meta.versions.find((v) => v.n === meta.current)!;
        const revision = `${meta.current}:${version.at}`;
        if (revision === current) return;
        const source = await readSource(meta, meta.current);
        const next = newToken();
        const html = await buildPage(version.kind, source, {
          id,
          title: meta.title,
          version: meta.current,
          token: next,
          design: await designFor(version.design),
        });
        if (seq !== request) return;
        current = revision;
        token = next;
        setPage({ title: meta.title, html, token });
      } catch (e) {
        if (seq !== request) return;
        current = "";
        token = "";
        setPage(null);
        setMessage(e instanceof Error ? e.message : String(e));
      }
    };
    void refresh();
    window.addEventListener("focus", refresh);
    // 键盘焦点留在 iframe 内时，宿主页面不一定收到 DOM focus。
    const listener = isTauri()
      ? getCurrentWebviewWindow()
          .listen("tauri://focus", refresh)
          .catch(() => {})
      : undefined;
    return () => {
      request++;
      detach();
      window.removeEventListener("focus", refresh);
      void listener?.then((off) => off?.()).catch(() => {});
    };
  }, [id]);

  if (!page)
    return (
      <div className="p-empty">
        <p>{message || "载入中…"}</p>
        {message && (
          <div className="p-empty-acts">
            <button type="button" className="btn" onClick={() => void native.call("win.close").catch(() => {})}>
              关闭
            </button>
          </div>
        )}
      </div>
    );
  return (
    <iframe
      key={page.token}
      ref={frame}
      sandbox="allow-scripts"
      srcDoc={page.html}
      title={`成品：${page.title}`}
      style={{ display: "block", width: "100%", height: "100%", border: 0, background: "white" }}
    />
  );
}
