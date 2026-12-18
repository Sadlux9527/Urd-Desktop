// 上下文卡片用的两个数，C2 都不直接报，这里在本机攒：
// 1. 首 token 用时：历史里没有逐字增量，只有开着对话时能量到。按对话存下来，重启后还在。
// 2. 固定部分（系统提示词 + 工具定义）有多大：从每个对话的第一轮倒推一个上界，取最近几个对话里最小的。

import type { SessionStats } from "./timeline";

const load = <T>(key: string): [string, T][] => {
  try {
    const v = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};
/** 最近用过的排最后，只留最后 max 个。 */
function keep<T>(key: string, map: Map<string, T>, id: string, v: T, max: number) {
  map.delete(id);
  map.set(id, v);
  while (map.size > max) map.delete(map.keys().next().value!);
  try {
    localStorage.setItem(key, JSON.stringify([...map]));
  } catch {
    /* 存不下就只留内存 */
  }
}

// ---- 首 token ----
const TTFT_KEY = "c2-refresh-ttft";
const ttft = new Map(load<[ms: number, n: number]>(TTFT_KEY));
export function noteTtft(session: string, ms: number) {
  const [sum, n] = ttft.get(session) ?? [0, 0];
  keep(TTFT_KEY, ttft, session, [sum + ms, n + 1], 200);
}
/** 这个对话平均多久出第一个 token（毫秒）；没量到过是 0。 */
export function avgTtft(session: string | null): number {
  const t = session ? ttft.get(session) : undefined;
  return t && t[1] > 0 ? t[0] / t[1] : 0;
}

// ---- 固定部分 ----
const BASE_KEY = "c2-refresh-ctx-base";
/** 量到的对话不到 3 个时，也拿这个数一起比。12-03 拿本机 31 个对话算过，聊得最短的几个落在 17k～23k。 */
const BASE_DEFAULT = 20_000;
/** 第一轮就干了很多活的对话，上界太松，不收。 */
const BASE_LOOSE = 40_000;
const bases = new Map(load<number>(BASE_KEY));

/** 粗算一段文字的 token：汉字约 1.1 个，其余约 3.6 个字符 1 个。 */
export function roughTokens(text: string): number {
  const cjk = text.match(/[⺀-鿿＀-￯]/g)?.length ?? 0;
  return cjk * 1.1 + (text.length - cjk) / 3.6;
}

/**
 * 第一轮结束时报的用量 → 固定部分的上界，两种算法取小的：
 * 一轮末的上下文减掉模型写的和我们看得见的；每次请求的平均输入（越往后越大，平均值不会小于第一次）减掉用户发的。
 */
export function noteFirstTurn(
  session: string,
  s: { context: number; sent: number; output: number; requests: number },
  seen: { user: number; results: number },
) {
  if (!s.context || bases.has(session)) return;
  const bound = Math.round(
    Math.min(
      s.context - s.output - seen.user - seen.results,
      s.requests > 1 ? s.sent / (s.requests - 1) - seen.user : Infinity,
    ),
  );
  if (bound > 5_000 && bound < BASE_LOOSE) keep(BASE_KEY, bases, session, bound, 20);
}

/** 系统提示词和工具定义大约占多少；不会超过现在的上下文。 */
export function fixedTokens(context: number): number {
  return Math.min(context, ...bases.values(), ...(bases.size < 3 ? [BASE_DEFAULT] : []));
}

// ---- 上下文满不满：按自动压缩的触发点算 ----
/** 模型窗口。现在能选的模型都是 1M。 */
const MODEL_WINDOW = 1_000_000;
/** Claude Code 在窗口前约 33k 就压缩（官方文档：400k → 367k，1M → 967k）。 */
const COMPACT_RESERVE = 33_000;
/** 没设阈值时服务器提前压缩的位置。 */
const SERVER_DEFAULT = 150_000;

/** 圆环、详情面板、/context 共用：100% 在哪，以及到了那里会不会自动压缩。cc 是服务器上的 Claude Code 设置，没读到是 null。 */
export function contextScale(context: number, cc: Record<string, any> | null) {
  const auto = !!cc && cc.autoCompactEnabled !== false;
  const picked = Number(cc?.autoCompactWindow) || 0;
  const limit = !auto ? MODEL_WINDOW : picked ? Math.min(picked, MODEL_WINDOW) - COMPACT_RESERVE : SERVER_DEFAULT;
  const pct = Math.min(100, Math.round((context / limit) * 100));
  const note = !cc
    ? "还没读到自动压缩的设置，先按模型窗口 1M 算。"
    : !auto
      ? "自动压缩已关闭，按模型窗口 1M 算。"
      : context >= limit
        ? "已到自动压缩的位置，接下来随时会压缩。"
        : `到 ${tok(limit)} 左右自动压缩（${picked ? `阈值选的是 ${tok(picked)}` : "服务器默认"}）。`;
  const color =
    pct >= 85
      ? "var(--dsh-claude-tone-red)"
      : pct >= 65
        ? "var(--dsh-claude-tone-orange)"
        : pct >= 45
          ? "var(--dsh-claude-tone-yellow)"
          : "var(--dsh-claude-tone-green)";
  return {
    limit,
    auto,
    pct,
    note,
    color,
    left: Math.max(0, limit - context),
    leftLabel: auto ? "离自动压缩还有" : "剩余",
  };
}

// ---- 卡片和「详情」面板共用的几行；没有数据的不给 ----
export const tok = (n: number) =>
  n >= 1_000_000
    ? (n / 1_000_000).toFixed(1) + "M"
    : n >= 1000
      ? (n / 1000).toFixed(1).replace(/\.0$/, "") + "k"
      : String(Math.round(n));

export function dur(ms: number): string {
  const s = ms / 1000;
  if (s < 10) return `${+s.toFixed(1)}秒`;
  const t = Math.round(s),
    h = Math.floor(t / 3600),
    m = Math.floor((t % 3600) / 60);
  return h ? `${h}小时${m}分` : m ? `${m}分${t % 60}秒` : `${t}秒`;
}

export type StatRow = { k: string; v: string; tip: string };
export function timeRows(s: SessionStats, session: string | null): StatRow[] {
  const first = avgTtft(session),
    tps = s.modelMs > 0 ? s.output / (s.modelMs / 1000) : 0;
  return [
    ...(s.modelMs ? [{ k: "模型用时", v: dur(s.modelMs), tip: "等模型思考和输出的时间，按每一步的先后时间算" }] : []),
    ...(s.toolMs
      ? [{ k: "工具调用用时", v: dur(s.toolMs), tip: "等命令、读写文件、子任务返回的时间；等你确认或回答的时间不算" }]
      : []),
    ...(first
      ? [
          {
            k: "首 token 平均（TTFT）",
            v: dur(first),
            tip: "发出后到出第一个字的平均时间，只算在这个客户端里实时看着跑的几轮",
          },
        ]
      : []),
    ...(tps >= 0.5
      ? [
          {
            k: "输出速度（TPS）",
            v: `${Math.round(tps)} tok/s`,
            tip: "输出 token ÷ 模型用时，等第一个字的时间也算在内，所以比纯生成速度低",
          },
        ]
      : []),
  ];
}
export function tokenRows(s: SessionStats): StatRow[] {
  const sent = s.input + s.cacheRead + s.cacheWrite;
  if (!sent && !s.output) return [];
  return [
    ...(sent
      ? [{ k: "缓存命中", v: `${Math.round((s.cacheRead / sent) * 100)}%`, tip: "缓存读取占全部输入的比例" }]
      : []),
    { k: "未缓存输入", v: `${tok(s.input)} tok`, tip: "没走缓存、按原价算的输入" },
    { k: "缓存读取", v: `${tok(s.cacheRead)} tok`, tip: "从缓存里读的输入" },
    ...(s.cacheWrite ? [{ k: "缓存写入", v: `${tok(s.cacheWrite)} tok`, tip: "这次新写进缓存的输入" }] : []),
    { k: "输出", v: `${tok(s.output)} tok`, tip: "模型写出来的，含思考" },
  ];
}
