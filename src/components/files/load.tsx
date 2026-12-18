// 文件页各种显示共用的：读文件、读不出来时怎么说。
import { useEffect, useState, type ReactNode } from "react";
import { openDefault } from "../../localpath";
import { baseName } from "../../paths";
import { FileKindIcon } from "../icons";

/** rev 变了说明文件变了 */
export interface ViewProps {
  path: string;
  rel: string;
  size: number;
  rev: string;
}

/** 读一次；deps 变了重读，新的好了才换掉旧的，滚动位置不动。 */
export function useLoaded<T>(load: () => Promise<T>, deps: unknown[]): { value?: T; err?: string } {
  const [got, setGot] = useState<{ value?: T; err?: string }>({});
  useEffect(() => {
    let dead = false;
    load().then(
      (value) => {
        if (!dead) setGot({ value });
      },
      (e) => {
        if (!dead) setGot({ err: e instanceof Error ? e.message : String(e) });
      },
    );
    return () => {
      dead = true;
    };
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  return got;
}

/** 这里显示不了的文件 */
export function NoView({ rel, size, why }: { rel: string; size?: number; why?: string }) {
  return (
    <div className="p-empty fv-none">
      <FileKindIcon name={rel} size={28} />
      <b>{baseName(rel)}</b>
      <span>
        {[
          size === undefined
            ? ""
            : size >= 1 << 20
              ? `${(size / (1 << 20)).toFixed(1)} MB`
              : size >= 1024
                ? `${Math.round(size / 1024)} KB`
                : `${size} 字节`,
          why ?? "这里显示不了",
        ]
          .filter(Boolean)
          .join(" · ")}
      </span>
      <button type="button" className="p-btn" onClick={() => void openDefault(rel)}>
        用默认应用打开
      </button>
    </div>
  );
}

/** 读取中、失败、成功三种 */
export function Loaded<T>({
  got,
  rel,
  size,
  children,
}: {
  got: { value?: T; err?: string };
  rel: string;
  size: number;
  children: (v: T) => ReactNode;
}) {
  if (got.err) return <NoView rel={rel} size={size} why={got.err} />;
  return got.value === undefined ? <div className="p-empty">读取中…</div> : children(got.value);
}
