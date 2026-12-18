// 回答中按 Esc 连按两次才停止，防止误按一次打断长任务；主输入框和分屏共用。
import { useEffect, useRef, useState } from "react";

export const DOUBLE_ESC_MS = 1500;

/** active：正在回答；scope：哪个对话。两样变了、或中间做了别的事（disarm），上一次按的就不算了 */
export function useEscStop(active: boolean, scope: string | null, onStop: () => void) {
  const [armed, setArmed] = useState(false);
  const timer = useRef(0);
  const disarm = () => {
    clearTimeout(timer.current);
    timer.current = 0;
    setArmed(false);
  };
  useEffect(() => {
    disarm();
    return () => clearTimeout(timer.current);
  }, [active, scope]);
  const press = () => {
    if (timer.current) {
      disarm();
      onStop();
      return;
    }
    timer.current = window.setTimeout(disarm, DOUBLE_ESC_MS);
    setArmed(true);
  };
  return { armed, press, disarm };
}
