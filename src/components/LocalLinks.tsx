// 回复里本机链接和图片的交互：点击打开、右键菜单（打开 / 在文件管理器中显示 / 复制路径）、点图看大图。
// markdown.ts 只产出静态 HTML，这里挂在 Chat、分屏的滚动容器上做事件委托。
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { absPath, copyLocalPath, openDefault, openLocal, revealLocal, type LocalRef } from "../localpath";
import { FILE_MANAGER, baseName } from "../paths";
import { PopItem, Popover, menuKeys } from "./ui";

function refOf(el: HTMLElement): LocalRef | null {
  const path = el.dataset.path;
  if (!path) return null;
  const line = el.dataset.line ? Number(el.dataset.line) : undefined;
  return { path, line: Number.isFinite(line) ? line : undefined };
}

const targetOf = (t: EventTarget | null) =>
  t instanceof Element ? t.closest<HTMLElement>(".local-link, .local-img") : null;

export function useLocalLinks() {
  const [menu, setMenu] = useState<{ ref: LocalRef; x: number; y: number; open: boolean } | null>(null);
  const [view, setView] = useState<{ src: string; alt: string; path: string } | null>(null);

  /** 交给容器的 onClick；处理了返回 true */
  const onClick = (e: MouseEvent): boolean => {
    const el = targetOf(e.target);
    if (!el) return false;
    const img = (e.target as Element).closest<HTMLImageElement>("img.local-img-el");
    if (img) {
      e.preventDefault();
      setView({ src: img.src, alt: img.alt, path: el.dataset.path || "" });
      return true;
    }
    if (!el.classList.contains("local-link")) return false;
    e.preventDefault();
    const ref = refOf(el);
    if (ref) void openLocal(ref);
    return true;
  };

  const onContextMenu = (e: MouseEvent) => {
    const el = targetOf(e.target);
    const ref = el && refOf(el);
    if (!ref) return;
    e.preventDefault();
    setMenu({ ref, x: e.clientX, y: e.clientY, open: true });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const el = e.target instanceof HTMLElement && e.target.classList.contains("local-link") ? e.target : null;
    const ref = el && refOf(el);
    if (!ref) return;
    e.preventDefault();
    void openLocal(ref);
  };

  const close = () => setMenu((m) => m && { ...m, open: false });
  const overlay = (
    <>
      <Popover open={!!menu?.open} onClose={close} at={menu ? { x: menu.x, y: menu.y } : undefined} label="本机文件">
        {menu && (
          <div role="menu" onKeyDown={menuKeys}>
            <PopItem
              onClick={() => {
                close();
                void openLocal(menu.ref);
              }}
            >
              打开
            </PopItem>
            <PopItem
              onClick={() => {
                close();
                void openDefault(menu.ref.path);
              }}
            >
              用默认应用打开
            </PopItem>
            <PopItem
              onClick={() => {
                close();
                void revealLocal(menu.ref.path);
              }}
            >
              在 {FILE_MANAGER} 中显示
            </PopItem>
            <PopItem
              onClick={() => {
                close();
                copyLocalPath(menu.ref.path);
              }}
              desc={absPath(menu.ref.path)}
            >
              复制路径
            </PopItem>
          </div>
        )}
      </Popover>
      <ImageViewer view={view} onClose={() => setView(null)} />
    </>
  );
  return { onClick, onContextMenu, onKeyDown, overlay };
}

/** 大图：模态 <dialog>，点背景、Esc、关闭按钮都能关。WebKit 还不支持 closedby，点背景用脚本补。 */
function ImageViewer({
  view,
  onClose,
}: {
  view: { src: string; alt: string; path: string } | null;
  onClose: () => void;
}) {
  const dlg = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = dlg.current;
    if (!d) return;
    if (view && !d.open) d.showModal();
    if (!view && d.open) d.close();
  }, [view]);
  const onBackdrop = (e: MouseEvent<HTMLDialogElement>) => {
    if ("closedBy" in HTMLDialogElement.prototype || e.target !== e.currentTarget) return;
    const r = e.currentTarget.getBoundingClientRect();
    const inside = r.top <= e.clientY && e.clientY <= r.bottom && r.left <= e.clientX && e.clientX <= r.right;
    if (!inside) e.currentTarget.close();
  };
  const name = view ? baseName(view.path) : "";
  return (
    <dialog
      ref={dlg}
      className="local-viewer"
      closedby="any"
      aria-label={name ? `图片：${name}` : "图片"}
      onClose={onClose}
      onClick={onBackdrop}
    >
      {view && (
        <>
          <div className="local-viewer-bar">
            <span className="local-viewer-name" title={absPath(view.path)}>
              {name}
            </span>
            <button type="button" className="p-btn" onClick={() => void openDefault(view.path)}>
              用默认应用打开
            </button>
            <button type="button" className="p-btn" onClick={() => void revealLocal(view.path)}>
              在 {FILE_MANAGER} 中显示
            </button>
            <button type="button" className="p-btn" onClick={() => dlg.current?.close()} autoFocus>
              关闭
            </button>
          </div>
          <img src={view.src} alt={view.alt} />
        </>
      )}
    </dialog>
  );
}
