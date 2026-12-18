const KEYWORD_CURVES: Record<string, readonly [number, number, number, number]> = {
  linear: [0, 0, 1, 1],
  ease: [0.25, 0.1, 0.25, 1],
  "ease-in": [0.42, 0, 1, 1],
  "ease-out": [0, 0, 0.58, 1],
  "ease-in-out": [0.42, 0, 0.58, 1],
};
const CURVES = new Map<string, readonly [number, number, number, number]>();

function parseCurve(easing: string): readonly [number, number, number, number] {
  const value = easing.trim();
  const held = CURVES.get(value) ?? KEYWORD_CURVES[value];
  if (held) return held;
  const m = /^cubic-bezier\(([^)]+)\)$/.exec(value);
  const parts = m ? m[1].split(",").map((p) => Number(p.trim())) : [];
  const points = (parts.length === 4 && parts.every(Number.isFinite) ? parts : [0, 0, 1, 1]) as unknown as readonly [
    number,
    number,
    number,
    number,
  ];
  CURVES.set(value, points);
  return points;
}

function bezierAt(t: number, a: number, b: number) {
  const r = 1 - t;
  return 3 * r * r * t * a + 3 * r * t * t * b + t * t * t;
}

export function easeValueAt(easing: string, p: number): number {
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  if (easing.trim() === "linear") return p;
  const [x1, y1, x2, y2] = parseCurve(easing);
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i += 1) {
    const mid = (lo + hi) / 2;
    if (bezierAt(mid, x1, x2) < p) lo = mid;
    else hi = mid;
  }
  return bezierAt((lo + hi) / 2, y1, y2);
}
