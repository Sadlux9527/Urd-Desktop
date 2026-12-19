import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { clipboardFiles, IMAGE_LIMIT, shrink } from "../attach/image";
import { pasteWantsText } from "../attach/paste";

type Shot = { path: string; url: string };

async function pngBytes(file: File) {
  if (file.type === "image/png") return new Uint8Array(await file.arrayBuffer());
  const bmp = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bmp.width;
    canvas.height = bmp.height;
    canvas.getContext("2d")!.drawImage(bmp, 0, 0);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve));
    if (!blob) throw new Error("无法转换图片");
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    bmp.close();
  }
}

async function makeShot(file?: File): Promise<Shot | null> {
  const pasted = file && (await pngBytes(file));
  const path = pasted
    ? await invoke<string>("quick_entry_save", pasted)
    : await invoke<string | null>("quick_entry_capture");
  if (!path) return null;
  try {
    const bytes = pasted ?? new Uint8Array(await invoke<ArrayBuffer>("quick_entry_read", { path }));
    const thumb = await shrink(bytes, "image/png", { maxSide: 160, maxBytes: 100_000, quality: 0.85 });
    if (!thumb) throw new Error("无法生成预览");
    return { path, url: `data:${thumb.media_type};base64,${thumb.data}` };
  } catch (e) {
    await invoke("quick_entry_delete", { path }).catch(() => {});
    throw e;
  }
}

export function QuickEntry() {
  const bar = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [shots, setShots] = useState<Shot[]>([]);
  const limit = `最多附上 ${IMAGE_LIMIT} 张图片`;

  async function attach(files?: File[]) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const room = IMAGE_LIMIT - shots.length;
      const items = files ?? [undefined];
      for (const file of items.slice(0, room)) {
        const shot = await makeShot(file);
        if (shot) setShots((prev) => [...prev, shot]);
      }
      if (items.length > room) setError(limit);
    } catch (e) {
      if (e === "capture-timeout") setError("等待截图超时，可以重试或直接 Ctrl+V 粘贴图片");
      else if (e === "screenclip-unavailable") setError("打不开系统截图工具，截完图后直接 Ctrl+V 粘贴");
      else setError(typeof e === "string" && e ? e : "没能添加图片，请重试或直接粘贴图片");
    } finally {
      setBusy(false);
      input.current?.focus();
    }
  }

  async function remove(path: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await invoke("quick_entry_delete", { path });
      setShots((prev) => prev.filter((shot) => shot.path !== path));
    } catch {
      setError("没能删除图片，请重试");
    } finally {
      setBusy(false);
      input.current?.focus();
    }
  }

  useEffect(() => {
    const focus = () => input.current?.focus();
    window.addEventListener("focus", focus);
    let lastHeight = 0;
    const observer = new ResizeObserver(() => {
      const height = Math.ceil(bar.current!.getBoundingClientRect().height);
      if (!height || height === lastHeight) return;
      lastHeight = height;
      void invoke("quick_entry_resize", { height });
    });
    observer.observe(bar.current!);
    return () => {
      observer.disconnect();
      window.removeEventListener("focus", focus);
    };
  }, []);

  async function submit(field: HTMLTextAreaElement) {
    if (busy || (!field.value.trim() && !shots.length)) return;
    setBusy(true);
    setError("");
    try {
      await invoke("quick_entry_submit", { text: field.value, images: shots.map((shot) => shot.path) });
      setShots([]);
      field.value = "";
      field.style.height = "";
    } catch {
      setError("没能填入草稿，请再试一次");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="quick-entry" ref={bar}>
      <textarea
        ref={input}
        aria-label="快速输入"
        autoFocus
        rows={1}
        readOnly={busy}
        placeholder="想在新对话里聊什么？"
        onPaste={(e) => {
          if (pasteWantsText(e.clipboardData)) return;
          const files = clipboardFiles(e.clipboardData).filter((file) => file.type.startsWith("image/"));
          if (!files.length) return;
          e.preventDefault();
          void attach(files);
        }}
        onInput={({ currentTarget: field }) => {
          if (CSS.supports("field-sizing", "content")) return;
          field.style.height = "auto";
          field.style.height = `${field.scrollHeight}px`;
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Escape") {
            e.preventDefault();
            void invoke("quick_entry_hide");
          } else if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            void submit(e.currentTarget);
          }
        }}
      />
      {shots.length > 0 && (
        <div className="quick-shots">
          {shots.map(({ path, url }, i) => (
            <div className="thumb" key={path}>
              <img src={url} alt={`图片 ${i + 1}`} />
              <button disabled={busy} aria-label="去掉这张图" onClick={() => void remove(path)}>
                ×
              </button>
            </div>
          ))}
        </div>
      )}
      {error && (
        <div className="quick-error" role="alert">
          {error === "screen-permission" ? (
            <>
              请到「系统设置 → 隐私与安全性 → 屏幕与系统音频录制」允许 Urd。
              <button
                onClick={() =>
                  void invoke("quick_entry_settings").catch(() =>
                    setError("请手动打开系统设置，在屏幕与系统音频录制中允许 Urd"),
                  )
                }
              >
                前往系统设置
              </button>
            </>
          ) : (
            error
          )}
        </div>
      )}
      <div className="quick-hint">
        <strong>Urd</strong>
        <button
          disabled={busy || shots.length >= IMAGE_LIMIT}
          title={shots.length >= IMAGE_LIMIT ? limit : "截图"}
          onClick={() => void attach()}
        >
          截图
        </button>
        <span>Enter 填入新对话草稿 · Shift+Enter 换行 · Esc 隐藏</span>
      </div>
    </div>
  );
}
