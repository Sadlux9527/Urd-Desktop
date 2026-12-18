import fuzzysort from "fuzzysort";

/** 按名字找：从头匹配的最前，其次名字里有的，再次说明里有的，各档保持原来的顺序；最后是字母按顺序出现的（cpt 找到 compact），像的在前。 */
export function fuzzy<T>(q: string, list: T[], name: (x: T) => string, more: (x: T) => string = () => ""): T[] {
  q = q.trim().toLowerCase();
  if (!q) return list;
  const tiers: T[][] = [[], [], []],
    rest: T[] = [];
  for (const x of list) {
    const n = name(x).toLowerCase();
    (n.startsWith(q) ? tiers[0] : n.includes(q) ? tiers[1] : more(x).toLowerCase().includes(q) ? tiers[2] : rest).push(
      x,
    );
  }
  return [...tiers.flat(), ...fuzzysort.go(q, rest, { key: name, limit: 0, threshold: 0 }).map((r) => r.obj)];
}
