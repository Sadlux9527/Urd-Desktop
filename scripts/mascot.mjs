// 生成输入框上沿的吉祥物：兀尔德之泉里的天鹅（输入框上沿就是水面）。
//   node scripts/mascot.mjs                  写 public/mascot/swan.png（一行一个动作，一格 52×36）
//   node scripts/mascot.mjs --preview <png>  另出一张放大的对照图（浅色、深色底各一半）
// 动作的行号和帧数要和 src/components/Mascot.tsx 的 SHEETS 一致。
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";

const W = 52,
  H = 36;
const C = {
  white: "#ffffff",
  soft: "#e4e0f4",
  shade: "#bdb6e0",
  line: "#4a4382",
  ink: "#2a2550",
  beak: "#e58a2e",
  past: "#b5832c",
  now: "#dba640",
  next: "#f6d385",
  water: "#8f88c9",
  chick: "#cfc8dc",
  chickShade: "#a69dbd",
  cloud: "#8c86a8",
  rain: "#6f8fd6",
};

// ── 画布 ──
const layer = () => new Array(W * H).fill(null);
const put = (l, x, y, c) => {
  x = Math.round(x);
  y = Math.round(y);
  if (x >= 0 && x < W && y >= 0 && y < H) l[y * W + x] = c;
};
const at = (l, x, y) => (x >= 0 && x < W && y >= 0 && y < H ? l[y * W + x] : null);
const art = (l, x, y, rows, key, flip = false) =>
  rows.forEach((r, j) =>
    [...r].forEach((ch, i) => {
      if (key[ch]) put(l, flip ? x + r.length - 1 - i : x + i, y + j, key[ch]);
    }),
  );
/** 叠一层：自动描边，压在空白处用深色，压在身体上用浅紫；skip 里的格子不描。 */
function stack(base, l, { line = C.line, inner = C.shade, skip = () => false } = {}) {
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      if (at(l, x, y) || skip(x, y)) continue;
      if (at(l, x - 1, y) || at(l, x + 1, y) || at(l, x, y - 1) || at(l, x, y + 1))
        put(base, x, y, at(base, x, y) ? inner : line);
    }
  l.forEach((c, i) => {
    if (c) base[i] = c;
  });
}

// ── 天鹅（朝左） ──
const BODY = [
  // 行：[起, 止]，从 y=24 起
  [[43, 45]],
  [
    [30, 36],
    [41, 45],
  ],
  [[27, 45]],
  [[24, 44]],
  [[21, 44]],
  [[19, 43]],
  [[18, 43]],
  [[18, 42]],
  [[18, 41]],
  [[19, 40]],
  [[20, 39]],
];
function body(dy, tail = 0) {
  const l = layer();
  BODY.forEach((spans, j) =>
    spans.forEach(([a, b]) => {
      for (let x = a; x <= b; x++) {
        const y = 24 + j + dy - (x > 41 ? tail : 0);
        put(l, x, y, j >= 9 ? C.shade : j >= 7 ? C.soft : C.white);
      }
    }),
  );
  return l;
}
const WINGS = {
  fold: {
    x: 25,
    y: 26,
    rows: [
      "......wwwwwwww......",
      "...wwwwwwwwwwwwww...",
      ".wwwwwwwwwwwwwwwwww.",
      "wwwwwwwwwwwwwwwwwwww",
      "wwwwwswwwwswwwwsww..",
      ".sswwwsswwwsswws....",
      "...ssssssssss.......",
    ],
  },
  half: {
    x: 26,
    y: 18,
    rows: [
      "..............ww....",
      "...........wwwwww...",
      ".........wwwwwwwwww.",
      ".......wwwwwwwwwws..",
      ".....wwwwwwwwwwwwww.",
      "....wwwwwwwwwwwwws..",
      "...wwwwwwwwwwwwww...",
      "..wwwwwwwwwwwwss....",
      ".wwwwwwwwwwwss......",
      ".wwwwwwwwsss........",
      ".swwwwsss...........",
      "..ssss..............",
    ],
  },
  up: {
    x: 25,
    y: 9,
    rows: [
      ".............ww...",
      "............www.ww",
      "..........wwwwwwww",
      ".........wwwwwwws.",
      "........wwwwwwwwww",
      ".......wwwwwwwwws.",
      "......wwwwwwwwwww.",
      ".....wwwwwwwwwws..",
      "....wwwwwwwwwwww..",
      "...wwwwwwwwwwws...",
      "..wwwwwwwwwwww....",
      "..wwwwwwwwwws.....",
      ".wwwwwwwwwww......",
      ".wwwwwwwwws.......",
      ".wwwwwwwws........",
      ".swwwwwws.........",
      "..swwwss..........",
      "...sss............",
    ],
  },
};
const HEAD = {
  open: ["....www.", "...wwwww", "..kwewww", "oookwwww", ".oo.www."],
  shut: ["....www.", "...wwwww", "..kwwwww", "oookkkww", ".oo.www."],
  down: ["...www..", "..wwwww.", "..wwewww", "..kkwwww", ".ook.ww.", "ooo.....", "oo......"],
  sad: ["...www..", "..wwwww.", "..wwwwww", "..kkkwww", ".ook.ww.", "ooo.....", "oo......"],
};
const HEADKEY = { w: C.white, e: C.ink, k: C.ink, o: C.beak };
/** pts 是三次贝塞尔的四个点：从胸口到后脑；头贴在末端。 */
function neck(l, pts, dy) {
  const [a, b, c, d] = pts;
  for (let i = 0; i <= 80; i++) {
    const t = i / 80,
      u = 1 - t;
    const p = (k) => u * u * u * a[k] + 3 * u * u * t * b[k] + 3 * u * t * t * c[k] + t * t * t * d[k];
    const x = Math.round(p(0)),
      y = Math.round(p(1) + dy * (1 - t));
    const r = t < 0.18 ? 2 : 1;
    for (let j = -r; j <= r; j++)
      for (let k = -r; k <= r; k++) if (r === 1 || Math.abs(j) + Math.abs(k) < 4) put(l, x + j, y + k, C.white);
  }
}
const REST = [
  [22, 29],
  [10, 23],
  [32, 18],
  [19, 11],
];
function swan(
  base,
  { dy = 0, hy = dy, pts = REST, face = "open", flip = false, wing = "fold", tail = 0, over = false } = {},
) {
  const b = body(dy, tail);
  stack(base, b);
  const wl = layer(),
    w = WINGS[wing];
  art(wl, w.x, w.y + dy, w.rows, { w: C.white, s: C.soft });
  const n = layer();
  const end = [pts[3][0], pts[3][1] + hy];
  neck(n, [pts[0], pts[1], pts[2], end], dy);
  art(n, flip ? end[0] - 2 : end[0] - 5, end[1] - 2, HEAD[face], HEADKEY, flip);
  const drawNeck = () => stack(base, n, { skip: (x, y) => !over && y >= 26 + dy && !!at(b, x, y) });
  if (over) {
    stack(base, wl);
    drawNeck();
  } else {
    drawNeck();
    stack(base, wl);
  }
  return end;
}

// ── 点缀 ──
function ripples(l, f, speed = 1, reach = 0) {
  const s = Math.floor(f * speed);
  for (let x = 10 - reach; x <= 48; x++) if ((((x + s) % 12) + 12) % 12 < 8) put(l, x, 35, C.water);
  for (let x = 16; x < 44; x++) put(l, x, 35, C.water);
}
const spark = (l, x, y, size, c = C.now) => {
  put(l, x, y, size ? C.next : c);
  for (let i = 1; i <= size; i++) {
    put(l, x + i, y, c);
    put(l, x - i, y, c);
    put(l, x, y + i, c);
    put(l, x, y - i, c);
  }
};
const CHICK = [".ccc....", "kccec...", "occcc..c", ".cccccc.", ".ccccccc", "..sssss."];
const chick = (base, x, y, flip = false) => {
  const l = layer();
  art(
    l,
    x,
    y,
    CHICK.map((r) => r.replace("kccec", "ceccc").replace("occcc", "occcc")),
    { c: C.chick, s: C.chickShade, e: C.ink, o: C.beak },
    flip,
  );
  stack(base, l, { inner: C.line });
};

// ── 动作 ──
const wave = (f, n, lag = 0) => ((f - lag + n) % n < n / 2 ? 0 : 1);
const A = {
  idle: [
    24,
    (l, f) => {
      ripples(l, f, 0.5);
      swan(l, { dy: wave(f, 24), hy: wave(f, 24, 3), face: f === 18 || f === 19 ? "shut" : "open" });
    },
  ],
  "idle-look": [
    32,
    (l, f) => {
      ripples(l, f, 0.5);
      const back = f >= 8 && f < 25,
        mid = f === 6 || f === 7 || f === 25 || f === 26;
      const pts = back
        ? [
            [22, 29],
            [10, 23],
            [27, 19],
            [22, 11],
          ]
        : mid
          ? [
              [22, 29],
              [10, 23],
              [30, 19],
              [20, 12],
            ]
          : REST;
      swan(l, {
        dy: wave(f, 32, 4),
        hy: wave(f, 32, 7),
        pts,
        flip: back,
        face: mid || f === 16 || f === 17 ? "shut" : "open",
      });
    },
  ],
  "idle-wave": [
    16,
    (l, f) => {
      ripples(l, f, 1);
      const wing = f < 2 || f > 13 ? "fold" : f === 2 || f === 13 || f % 4 < 2 ? "half" : "up";
      swan(l, {
        wing,
        tail: wing === "up" ? 1 : 0,
        hy: wing === "up" ? -1 : 0,
        face: wing === "fold" ? "open" : "shut",
      });
    },
  ],
  thinking: [
    36,
    (l, f) => {
      ripples(l, f, 0.5);
      swan(l, {
        dy: wave(f, 36),
        hy: wave(f, 36, 3),
        pts: [
          [22, 29],
          [10, 23],
          [26, 14],
          [17, 13],
        ],
        face: "down",
      });
      // 过去、现在、未来，三颗依次亮起
      const on = Math.floor(f / 9);
      [C.past, C.now, C.next].forEach((c, i) => {
        const x = 29 + i * 7,
          y = 14 - i * 3 - (on === i ? 1 : 0),
          o = layer();
        if (on < i) {
          put(l, x, y, C.water);
          return;
        }
        art(o, x - 1, y - 1, [".c.", "ccc", ".c."], { c });
        if (on === i) art(o, x - 1, y - 1, ["ccc", "ccc", "ccc"], { c });
        stack(l, o);
      });
    },
  ],
  typing: [
    12,
    (l, f) => {
      ripples(l, f, 1, 10);
      const d = [0, 0, 1, 2, 2, 1][Math.floor(f / 2)];
      const end = swan(l, {
        hy: d,
        pts: [
          [22, 29],
          [10, 24],
          [26, 16],
          [17, 14],
        ],
        face: "down",
        tail: f % 6 < 3 ? 0 : 1,
      });
      // 从泉里抽出一根金线
      const x0 = end[0] - 5,
        y0 = end[1] + 5;
      for (let y = y0; y < 35; y++)
        put(l, x0 + Math.round(Math.sin(((y - f) * Math.PI) / 6) * 1.2), y, (y + 36 - f) % 6 < 2 ? C.next : C.now);
      for (let x = 0; x < x0; x++)
        put(l, x, 34 + Math.round(Math.sin(((x + f) * Math.PI) / 6) * 0.9), (x + f) % 6 < 2 ? C.next : C.now);
    },
  ],
  conducting: [
    24,
    (l, f) => {
      ripples(l, f, 1, 10);
      chick(l, 27, 20 + wave(f, 12));
      chick(l, 35, 21 + wave(f, 12, 4));
      swan(l, { hy: [0, 1, 1, 0][Math.floor(f / 6)] });
      chick(l, 2, 29 + wave(f, 12, 2));
    },
  ],
  notification: [
    16,
    (l, f) => {
      ripples(l, f, 1);
      const flap = f % 8 < 4;
      swan(l, {
        pts: [
          [22, 29],
          [16, 24],
          [21, 16],
          [19, 8],
        ],
        hy: flap ? 0 : -1,
        wing: flap ? "half" : "up",
      });
      const o = layer(),
        y = f % 8 < 4 ? 5 : 4;
      art(o, 6, y, ["cc", "cc", "cc", "cc", "cc", "..", "cc", "cc"], { c: C.now });
      stack(l, o);
    },
  ],
  error: [
    24,
    (l, f) => {
      ripples(l, f, 0.5);
      swan(l, {
        dy: 0,
        hy: wave(f, 24),
        pts: [
          [22, 30],
          [20, 17],
          [12, 17],
          [11, 26],
        ],
        face: "sad",
      });
      const o = layer();
      art(
        o,
        4 + wave(f, 24, 6),
        4,
        ["....ccc......", "...ccccc.cc..", ".cccccccccccc", "cccccccccccccc", "cssccsssccssc."],
        { c: C.cloud, s: C.water },
      );
      stack(l, o);
      [5, 9, 13].forEach((x, i) => {
        const y = 10 + ((Math.floor(f / 2) + i * 4) % 12);
        if (y < 16) {
          put(l, x, y, C.rain);
          put(l, x, y + 1, C.rain);
        }
      });
    },
  ],
  happy: [
    32,
    (l, f) => {
      ripples(l, f, 1);
      const p = f % 8,
        up = p >= 4;
      swan(l, {
        dy: up ? -1 : 0,
        hy: up ? -1 : 0,
        wing: up ? "up" : "half",
        face: "shut",
        pts: [
          [22, 29],
          [10, 23],
          [30, 17],
          [19, 10],
        ],
        tail: up ? 1 : 0,
      });
      [
        [6, 8, 0],
        [10, 20, 5],
        [28, 4, 10],
        [4, 27, 15],
        [48, 10, 3],
        [21, 3, 18],
      ].forEach(([x, y, d]) => {
        const t = (f + d) % 16;
        if (t < 10) spark(l, x, y - Math.floor(t / 4), t < 2 ? 0 : t < 7 ? 2 : 1);
      });
    },
  ],
  compacting: [
    20,
    (l, f) => {
      ripples(l, f, 0.5, 10);
      const end = swan(l, {
        hy: [0, 1, 2, 1][Math.floor(f / 5)],
        pts: [
          [22, 29],
          [10, 24],
          [27, 16],
          [18, 14],
        ],
        face: "down",
      });
      // 把线绕成线团
      for (let y = end[1] + 5; y < 28; y++) put(l, end[0] - 5 - Math.round((y - end[1] - 5) / 4), y, C.now);
      const o = layer();
      for (let y = -4; y <= 4; y++)
        for (let x = -4; x <= 4; x++)
          if (x * x + y * y <= 18) {
            const s = Math.floor(f / 2),
              k = (((x + y < 1 ? x - y + s : x + y - s) % 5) + 5) % 5; // 两个方向的线圈
            put(o, 7 + x, 30 + y, k === 0 ? C.past : k < 4 ? C.now : C.next);
          }
      stack(l, o);
    },
  ],
  sleeping: [
    32,
    (l, f) => {
      ripples(l, f, 0.25);
      const d = wave(f, 32);
      swan(l, {
        dy: d,
        hy: d,
        pts: [
          [21, 29],
          [13, 19],
          [21, 18],
          [27, 23],
        ],
        face: "shut",
        flip: true,
        over: true,
      });
      const m = layer();
      art(m, 6, 5, ["..cc...", ".cc....", "ccc....", "ccc....", "cccc..c", ".ccccc.", "..ccc.."], { c: C.next });
      stack(l, m);
      if (f % 32 < 22) spark(l, 18, 6, f % 32 > 6 && f % 32 < 16 ? 1 : 0);
      if ((f + 14) % 32 < 22) spark(l, 14, 14, (f + 14) % 32 > 6 && (f + 14) % 32 < 16 ? 1 : 0);
    },
  ],
};

// ── PNG ──
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
function png(w, h, data) {
  const table = Array.from({ length: 256 }, (_, n) => {
    for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
    return n >>> 0;
  });
  const crc = (b) => {
    let c = ~0;
    for (const x of b) c = table[(c ^ x) & 255] ^ (c >>> 8);
    return ~c >>> 0;
  };
  const chunk = (type, d) => {
    const b = Buffer.alloc(d.length + 12);
    b.writeUInt32BE(d.length, 0);
    b.write(type, 4, "latin1");
    d.copy(b, 8);
    b.writeUInt32BE(crc(b.subarray(4, d.length + 8)), d.length + 8);
    return b;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 6, 0, 0, 0], 8);
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) data.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
const frame = (draw, f) => {
  const l = layer();
  draw(l, f);
  return l;
};

const names = Object.keys(A),
  cols = Math.max(...names.map((n) => A[n][0]));
const sheet = Buffer.alloc(cols * W * names.length * H * 4);
names.forEach((n, row) => {
  for (let f = 0; f < A[n][0]; f++)
    frame(A[n][1], f).forEach((c, i) => {
      if (c) sheet.set([...rgb(c), 255], ((row * H + Math.floor(i / W)) * cols * W + f * W + (i % W)) * 4);
    });
});
mkdirSync("public/mascot", { recursive: true });
writeFileSync("public/mascot/swan.png", png(cols * W, names.length * H, sheet));
console.log(cols, names.map((n, i) => `${i} ${n} ${A[n][0]}`).join(", "));

const out = process.argv[process.argv.indexOf("--preview") + 1];
if (process.argv.includes("--preview")) {
  const S = 4,
    per = 3,
    pw = W * S * per * 2,
    ph = names.length * H * S,
    d = Buffer.alloc(pw * ph * 4);
  for (let y = 0; y < ph; y++)
    for (let x = 0; x < pw; x++) d.set([...rgb(x < pw / 2 ? "#faf9f5" : "#262624"), 255], (y * pw + x) * 4);
  names.forEach((n, row) => {
    for (let k = 0; k < per * 2; k++)
      frame(A[n][1], Math.floor(((k % per) * A[n][0]) / per)).forEach((c, i) => {
        if (!c) return;
        for (let a = 0; a < S; a++)
          for (let b = 0; b < S; b++)
            d.set(rgb(c), (((row * H + Math.floor(i / W)) * S + a) * pw + (k * W + (i % W)) * S + b) * 4);
      });
  });
  writeFileSync(out, png(pw, ph, d));
}
