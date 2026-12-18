import { useEffect, useRef } from "react";
import {
  buildWaitLoader,
  releaseWaitLoader,
  resyncWaitLoader,
  setWaitLoaderOutputting,
  startWaitLoader,
} from "../wait-loader";

/**
 * 等待圆点（DSH chat-wait 的 loader）：四种走法随机开场，模型输出时保持，
 * 一段输出结束且离上次交接超过 2500ms 时换成另一种。子元素由 wait-loader.ts 自己建，React 不管。
 * demo：设置页预览用，每隔一段时间假装「一段输出结束」，好让四种走法轮流出现。
 */
export function WaitDots({ outputting = false, demo = false }: { outputting?: boolean; demo?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const el = ref.current!;
    buildWaitLoader(el);
    startWaitLoader(el);
    // 设置里的「动效」一变，停回静止画面或接着走
    const mo = new MutationObserver(() => resyncWaitLoader(el));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-motion"] });
    return () => {
      mo.disconnect();
      releaseWaitLoader(el);
    };
  }, []);

  useEffect(() => {
    if (!demo) setWaitLoaderOutputting(ref.current!, outputting);
  }, [outputting, demo]);

  useEffect(() => {
    if (!demo) return;
    const el = ref.current!;
    let on = false;
    const i = window.setInterval(() => {
      on = !on;
      setWaitLoaderOutputting(el, on);
    }, 1400);
    return () => clearInterval(i);
  }, [demo]);

  return <span className="wait-dots" ref={ref} aria-hidden="true" />;
}
