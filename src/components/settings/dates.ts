export const day = (s: number) =>
  new Date(s * 1000).toLocaleDateString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" });
export const when = (s: number) =>
  new Date(s * 1000).toLocaleString("zh-CN", { dateStyle: "short", timeStyle: "short" });
