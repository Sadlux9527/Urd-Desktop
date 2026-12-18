// 输入框里自动带上的项目卡片（计划阶段 3）：
//   新对话：项目约定 + 有效决定 + 设计规范，一张「项目」卡
//   每条消息：按正在打的字检索最相关的几块固定资料，每块一张「资料」卡
// 都显示在输入框上方，点 × 去掉；发出去时拼在消息最前面（和文件附件同一种块，历史里认得回来）。
import { useEffect, useRef, useState } from "react";
import type { SentAttachment } from "../attach/format";
import { useC2 } from "../store";
import * as P from "./store";

const DEBOUNCE = 400;

export function useProjectCards(folder: string | null | undefined, isNew: boolean, text: string) {
  const rev = P.useProject((s) => s.rev);
  const account = useC2((s) => s.prefs.active || "");
  const session = useC2((s) => s.current);
  const scope = folder ? `${account}::${session ?? ""}::${folder}` : "";
  const [ok, setOk] = useState(false);
  const [ctx, setCtx] = useState<{ scope: string; rev: number; item: SentAttachment } | null>(null);
  const [hits, setHits] = useState<{ scope: string; rev: number; query: string; items: SentAttachment[] } | null>(null);
  const [dropped, setDropped] = useState<{ scope: string; keys: Set<string> }>({ scope: "", keys: new Set() });
  const seq = useRef(0);

  useEffect(() => {
    P.available()
      .then(setOk)
      .catch(() => setOk(false));
  }, []);
  // 换了项目或账号：立刻清空旧作用域结果与忽略记录，绝不因 400ms 防抖或异步延迟带出旧项目资料
  useEffect(() => {
    setDropped({ scope, keys: new Set() });
    setHits(null);
    setCtx(null);
  }, [scope]);

  useEffect(() => {
    if (!ok || !folder || !isNew) {
      setCtx(null);
      return;
    }
    let live = true;
    const myScope = scope;
    P.contextBlock(folder)
      .then((b) => {
        if (live) setCtx(b ? { scope: myScope, rev, item: b } : null);
      })
      .catch(() => {
        if (live) setCtx(null);
      });
    return () => {
      live = false;
    };
  }, [ok, folder, isNew, rev, scope]);

  const q = text.trim();
  useEffect(() => {
    const my = ++seq.current;
    const myScope = scope;
    if (!ok || !folder || q.length < 2 || q.startsWith("/") || q.startsWith("!")) {
      setHits(null);
      return;
    }
    const t = setTimeout(() => {
      P.searchBlocks(folder, q)
        .then((h) => {
          if (seq.current === my) setHits({ scope: myScope, rev, query: q, items: h });
        })
        .catch(() => {
          if (seq.current === my) setHits(null);
        });
    }, DEBOUNCE);
    return () => clearTimeout(t);
  }, [ok, folder, q, rev, scope]);

  const activeDrop = dropped.scope === scope ? dropped.keys : null;
  const activeCtx = isNew && ctx?.scope === scope && ctx.rev === rev ? ctx.item : null;
  const activeHits = hits?.scope === scope && hits.rev === rev && hits.query === q ? hits.items : [];
  const cards = [activeCtx, ...activeHits].filter((c): c is SentAttachment => !!c && !activeDrop?.has(c.key ?? c.raw));
  return {
    cards,
    remove(i: number) {
      const c = cards[i];
      if (!c) return;
      setDropped((d) => {
        const next = new Set(d.scope === scope ? d.keys : []);
        next.add(c.key ?? c.raw);
        return { scope, keys: next };
      });
    },
    /** 发出去以后：清掉检索结果和去掉记录 */
    reset() {
      seq.current++;
      setHits(null);
      setDropped({ scope, keys: new Set() });
    },
  };
}
