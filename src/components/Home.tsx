// 界面第 4 批：新会话页（DSH classic 居中版 / studio 左上问候+用量与活跃热力面板版 + 可选水波纹背景）。
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { liveQuota, useC2 } from "../store";
import { expiryLeft, paceAtText, paceText, weekPace } from "../cloud/resets";
import { ChevronRightIcon } from "./icons";
import { Composer } from "./Composer";
import { Consents } from "./Consent";
import { useCorePrompt } from "./CoreConn";
import { Segments } from "./ui";
import { motionMs, motionReduced } from "../motion";

export type HomeLayout = "classic" | "studio";
export interface HomePrefs {
  layout: HomeLayout;
  ripple: boolean;
}

const HOME_KEY = "c2-refresh-home";
const HOME_DEFAULT: HomePrefs = { layout: "studio", ripple: false };

let currentHomePrefs: HomePrefs = (() => {
  try {
    const raw = JSON.parse(localStorage.getItem(HOME_KEY) || "{}");
    return {
      layout: raw.layout === "classic" || raw.layout === "studio" ? raw.layout : HOME_DEFAULT.layout,
      ripple: !!raw.ripple,
    };
  } catch {
    return { ...HOME_DEFAULT };
  }
})();

const homeListeners = new Set<(p: HomePrefs) => void>();
export function getHomePrefs(): HomePrefs {
  return currentHomePrefs;
}
export function saveHomePrefs(patch: Partial<HomePrefs>): HomePrefs {
  currentHomePrefs = { ...currentHomePrefs, ...patch };
  try {
    localStorage.setItem(HOME_KEY, JSON.stringify(currentHomePrefs));
  } catch {
    /* */
  }
  homeListeners.forEach((fn) => fn(currentHomePrefs));
  return currentHomePrefs;
}
export function useHomePrefs(): HomePrefs {
  const [p, setP] = useState<HomePrefs>(currentHomePrefs);
  useEffect(() => {
    homeListeners.add(setP);
    return () => {
      homeListeners.delete(setP);
    };
  }, []);
  return p;
}

function greeting(name: string) {
  const h = new Date().getHours();
  const g = h >= 5 && h < 12 ? "早上好" : h >= 12 && h < 18 ? "下午好" : "晚上好";
  return name ? `${g}，${name}` : g;
}

const fmtUsd = (n?: number) => (!n || n <= 0 ? "$0" : n < 0.01 ? "<$0.01" : `$${n.toFixed(2)}`);
const fmtTok = (n = 0) =>
  n >= 1_000_000
    ? (n / 1_000_000).toFixed(1).replace(/\.0$/, "") + "M"
    : n >= 1000
      ? (n / 1000).toFixed(1).replace(/\.0$/, "") + "k"
      : String(n);

/** DSH home-ripple：极轻的互动点阵水波纹画布，无波纹时自动停止 RAF 不占 CPU。 */
function RippleCanvas() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const reduced = document.documentElement.dataset.motion === "reduced";
    if (reduced) return;

    type Wave = { x: number; y: number; t0: number; amp: number };
    const waves: Wave[] = [];
    let raf = 0;
    let lastMove = 0;

    const resize = () => {
      const parent = canvas.parentElement;
      if (!parent) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = parent.clientWidth;
      const h = parent.clientHeight;
      canvas.width = Math.max(1, Math.floor(w * dpr));
      canvas.height = Math.max(1, Math.floor(h * dpr));
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const draw = (now: number) => {
      raf = 0;
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      ctx.clearRect(0, 0, w, h);

      // 清理衰减完毕的波
      for (let i = waves.length - 1; i >= 0; i--) {
        if (now - waves[i].t0 > 1800) waves.splice(i, 1);
      }
      if (!waves.length) return;

      const dark = document.documentElement.dataset.mode === "dark";
      const baseColor = dark ? "250, 249, 245" : "22, 22, 22";
      const step = 28;
      for (let y = step / 2; y < h; y += step) {
        for (let x = step / 2; x < w; x += step) {
          let energy = 0;
          for (const wv of waves) {
            const dt = (now - wv.t0) / 1000;
            const dist = Math.hypot(x - wv.x, y - wv.y);
            const front = dt * 240;
            const band = Math.abs(dist - front);
            if (band < 64) {
              const fade = Math.max(0, 1 - dt / 1.8) * (1 - band / 64);
              energy += Math.cos((band / 64) * Math.PI * 0.5) * fade * wv.amp;
            }
          }
          if (energy > 0.03) {
            const r = 1.1 + Math.min(2.2, energy * 2.2);
            ctx.fillStyle = `rgba(${baseColor}, ${Math.min(0.24, energy * 0.22).toFixed(3)})`;
            ctx.beginPath();
            ctx.arc(x, y, r, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
      raf = requestAnimationFrame(draw);
    };

    const spawn = (x: number, y: number, amp: number) => {
      waves.push({ x, y, t0: performance.now(), amp });
      if (waves.length > 8) waves.shift();
      if (!raf) raf = requestAnimationFrame(draw);
    };

    const parent = canvas.parentElement!;
    const onMove = (e: PointerEvent) => {
      const now = performance.now();
      if (now - lastMove < 120) return;
      lastMove = now;
      const r = parent.getBoundingClientRect();
      spawn(e.clientX - r.left, e.clientY - r.top, 0.7);
    };
    const onDown = (e: PointerEvent) => {
      const r = parent.getBoundingClientRect();
      spawn(e.clientX - r.left, e.clientY - r.top, 1.3);
    };

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(parent);
    parent.addEventListener("pointermove", onMove, { passive: true });
    parent.addEventListener("pointerdown", onDown, { passive: true });
    // 初次打开轻漾一圈
    spawn(parent.clientWidth * 0.5, parent.clientHeight * 0.42, 0.85);

    return () => {
      if (raf) cancelAnimationFrame(raf);
      ro.disconnect();
      parent.removeEventListener("pointermove", onMove);
      parent.removeEventListener("pointerdown", onDown);
    };
  }, []);

  return <canvas ref={ref} className="home-ripple-canvas" aria-hidden="true" />;
}

/** DSH Studio 首页仪表盘卡片（home-panel.css + home-overview.css）：6 格统计 + 12 周会话活跃热力图 + 套餐额度分页 */
// wait 为 undefined 的格子不等用量（比如活跃对话数），不画占位也不播揭示
function Stat({ k, v, wait }: { k: string; v: string; wait?: boolean }) {
  return (
    <div
      className="home-stat"
      data-skeleton={wait ? "" : undefined}
      data-was-skeleton={wait === false ? "" : undefined}
    >
      <span className="home-stat-k">{k}</span>
      <span className="home-stat-v">{wait ? "" : v}</span>
    </div>
  );
}

function HomeUsagePanel() {
  const { usage, sessions } = useC2(useShallow((s) => ({ usage: s.usage, sessions: s.sessions })));
  const { openSettings } = useC2.getState();
  const corePrompt = useCorePrompt();
  const [tab, setTab] = useState<"overview" | "quota">("overview");
  const [hoverDay, setHoverDay] = useState<{ label: string; count: number } | null>(null);

  const quota = liveQuota(usage);
  const q5 = quota.find((q) => q.name === "five_hour");
  const q7 = quota.find((q) => q.name === "seven_day");
  const today = usage?.today;
  const week = usage?.week;
  const month = usage?.month;

  const hitRate = useMemo(() => {
    const src = week || today || month;
    if (!src) return "—";
    const total = (src.input || 0) + (src.cache_write || 0) + (src.cache_read || 0);
    return total ? `${Math.round((100 * (src.cache_read || 0)) / total)}%` : "—";
  }, [today, week, month]);

  // 过去 36 周按日统计会话活跃度热力格
  const heat = useMemo(() => {
    const counts = new Map<string, number>();
    const fmtKey = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    for (const c of sessions) {
      if (!c.updated_at) continue;
      const k = fmtKey(new Date(c.updated_at * 1000));
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    const end = new Date();
    end.setHours(0, 0, 0, 0);
    const days = 36 * 7;
    const cells: { key: string; label: string; count: number; level: number }[] = [];
    let max = 1;
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(end.getTime() - i * 86400_000);
      const key = fmtKey(d);
      const count = counts.get(key) || 0;
      if (count > max) max = count;
      cells.push({
        key,
        label: `${d.getMonth() + 1}月${d.getDate()}日`,
        count,
        level: 0,
      });
    }
    for (const c of cells) {
      if (c.count === 0) c.level = 0;
      else c.level = Math.min(4, Math.max(1, Math.ceil((c.count / max) * 4)));
    }
    const activeDays = cells.filter((c) => c.count > 0).length;
    return { cells, activeDays };
  }, [sessions]);

  const activeSessions = sessions.filter((c) => !c.archived).length;

  // 用量还没到：数字位放占位块一起呼吸；到了以后占位块淡掉、数字从模糊里显出来，只播一次（DSH home-panel 骨架与揭示）
  const loading = !usage && !corePrompt.halted;
  const waited = useRef(loading);
  const [revealing, setRevealing] = useState(false);
  // layout effect：和占位块撤掉落在同一帧，底色才有过渡可走
  useLayoutEffect(() => {
    if (loading) {
      waited.current = true;
      return;
    }
    if (!waited.current) return;
    waited.current = false;
    if (motionReduced()) return;
    setRevealing(true);
    const t = setTimeout(() => setRevealing(false), motionMs("--dsh-claude-duration-fade", 300));
    return () => clearTimeout(t);
  }, [loading]);

  // 没有账号、连接停了：用量不会自己来，不放一直呼吸的占位块。原因和入口在顶上的连接条里，这里不再说一遍
  if (corePrompt.halted) return null;

  return (
    <section
      className="home-panel"
      aria-label="用量与活跃概览"
      aria-busy={loading}
      data-computing={loading ? "" : undefined}
      data-revealing={revealing ? "" : undefined}
    >
      <div className="home-panel-head">
        <Segments<"overview" | "quota">
          small
          label="概览视图"
          value={tab}
          onChange={setTab}
          options={[
            { value: "overview", label: "概览" },
            { value: "quota", label: "套餐额度" },
          ]}
        />
        <button type="button" className="home-panel-link" onClick={() => openSettings("account")}>
          详细统计 <ChevronRightIcon size={12} />
        </button>
      </div>

      {tab === "overview" ? (
        <div className="home-overview">
          <div className="home-stats">
            <Stat k="24 小时费用" wait={loading} v={today ? fmtUsd(today.cost_usd) : "—"} />
            <Stat k="7 天请求" wait={loading} v={week?.requests != null ? `${week.requests} 次` : "—"} />
            <Stat k="缓存命中" wait={loading} v={hitRate} />
            <Stat k="活跃对话" v={`${activeSessions} 个`} />
            <Stat k="30 天费用" wait={loading} v={month ? fmtUsd(month.cost_usd) : "—"} />
            <Stat k="30 天输出" wait={loading} v={month ? fmtTok(month.output || 0) : "—"} />
          </div>

          <div className="home-heat-wrap">
            <div className="home-heat" onMouseLeave={() => setHoverDay(null)}>
              {heat.cells.map((c) => (
                <div
                  key={c.key}
                  className={`home-heat-cell lv-${c.level}`}
                  title={`${c.label} · ${c.count} 个对话`}
                  onMouseEnter={() => setHoverDay({ label: c.label, count: c.count })}
                />
              ))}
            </div>
            <div className="home-fun">
              <span>
                {hoverDay
                  ? `${hoverDay.label}：${hoverDay.count} 个活跃对话`
                  : `近 36 周有 ${heat.activeDays} 天使用记录`}
              </span>
              <span className="home-heat-legend" aria-hidden="true">
                少 <i className="lv-0" />
                <i className="lv-1" />
                <i className="lv-2" />
                <i className="lv-3" />
                <i className="lv-4" /> 多
              </span>
            </div>
          </div>
        </div>
      ) : (
        <div className="home-quota-tab">
          {q5 || q7 ? (
            <div className="home-quota-list">
              {[
                { label: "5 小时滚动窗口", q: q5 },
                { label: "本周（7 天）窗口", q: q7 },
              ].map(
                ({ label, q }) =>
                  q && (
                    <div key={label} className="home-quota-item">
                      <div className="home-quota-row">
                        <span>{label}</span>
                        <b>{Math.round(q.utilization)}%</b>
                      </div>
                      <div className="sp-bar">
                        <i
                          style={{
                            width: `${Math.min(100, q.utilization)}%`,
                            background:
                              q.utilization >= 85
                                ? "var(--dsh-claude-tone-red)"
                                : q.utilization >= 65
                                  ? "var(--dsh-claude-tone-orange)"
                                  : "var(--accent)",
                          }}
                        />
                      </div>
                      {q.resets_at > 0 && (
                        <div className="home-quota-reset">
                          {q.reset
                            ? "已重置，下次对话后更新"
                            : `重置时间：${new Date(q.resets_at * 1000).toLocaleString()}`}
                        </div>
                      )}
                      {(() => {
                        // 5 小时：重置前会用完说几点用完（提醒），不会就说重置时用到多少；每周：用得比时间快时提醒
                        if (q.reset) return null;
                        const warn =
                          q.name === "five_hour"
                            ? usage?.forecast
                              ? paceText(usage.forecast)
                              : ""
                            : weekPace(q, q.utilization);
                        const calm = q.name === "five_hour" && !usage?.forecast ? paceAtText(usage?.forecast_pct) : "";
                        return warn || calm ? (
                          <div className={"home-quota-pace" + (warn ? "" : " calm")}>{warn || calm}</div>
                        ) : null;
                      })()}
                    </div>
                  ),
              )}
            </div>
          ) : (
            <div className="home-quota-empty">暂无套餐窗口数据，连接后自动同步。</div>
          )}
          {usage?.expires_at &&
            (() => {
              const left = expiryLeft(usage.expires_at);
              return (
                <div className={"home-fun" + (left.tone ? ` is-${left.tone}` : "")}>
                  C2 有效期至 {new Date(usage.expires_at * 1000).toLocaleDateString()} · {left.text}
                </div>
              );
            })()}
        </div>
      )}
    </section>
  );
}

export function HomeView() {
  const member = useC2((s) => s.member);
  const hp = useHomePrefs();
  const isStudio = hp.layout === "studio";

  return (
    <div className={"home" + (isStudio ? " is-studio" : " is-classic") + (hp.ripple ? " has-ripple" : "")}>
      {hp.ripple && <RippleCanvas />}
      <div className="home-stack">
        <div className="home-hero-head">
          <h1 className="home-greeting">
            <img className="home-mark" src={isStudio ? "./urd-small.svg" : "./urd.svg"} alt="" />
            <span className="home-greeting-text">{greeting(member)}</span>
          </h1>
        </div>

        {isStudio && <HomeUsagePanel />}

        <div className="home-composer-seat">
          <Consents />
          <Composer home />
        </div>
      </div>
    </div>
  );
}
