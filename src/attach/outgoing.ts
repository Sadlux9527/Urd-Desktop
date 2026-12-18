// 带附件发送前要算的东西。都是纯计算：什么时候问人、画页图、发出去留在 Composer。
import { IMAGE_LIMIT, ocrPending, ocrTodo, type Att } from "./extract";
import { buildBlock, joinMessage, type SentAttachment } from "./format";
import { buildPickBlock, type PickedElement } from "../pick";

/** 每个附件附哪几页的图、PPT 附几张（pagesToAttach 算出来的） */
export type PicPlan = { pages: Record<string, number[]>; slides: Record<string, number> };

/** 还没识别完、也没附图的页：发出去 Claude 看不到它们 */
export function blindPages(atts: Att[], plan: PicPlan) {
  return atts
    .filter(ocrPending)
    .map((a) => ({ a, ns: ocrTodo(a).filter((n) => !plan.pages[a.id]?.includes(n)) }))
    .filter((x) => x.ns.length);
}

/** 每个附件按要附图的页拼成块（文字里会写明附了哪几页的图） */
export const attachmentBlocks = (atts: Att[], plan: PicPlan) =>
  atts.map((a) => ({ a, b: buildBlock(a, plan.pages[a.id]) }));

/** 整条消息：项目卡、带回来的卡、点选的元素、附件块依次在前，打的字在后 */
export function composeMessage(
  typed: string,
  parts: { cards: { text: string }[]; carried: SentAttachment[]; picked: PickedElement[]; blocks: { text: string }[] },
) {
  return joinMessage(typed, [
    ...parts.cards,
    ...parts.carried.map((c) => ({ text: c.raw })),
    ...parts.picked.map((p) => ({ text: buildPickBlock(p).raw })),
    ...parts.blocks,
  ]);
}

/** 输入框里的图，加上勾了「附图」的点选截图，共用 6 张上限；附件的页图排在它们后面 */
export function ownPictures(imgs: { media_type: string; data: string }[], picked: PickedElement[]) {
  const pics = imgs.map(({ media_type, data }) => ({ media_type, data }));
  for (const p of picked)
    if (p.withImage && p.png && pics.length < IMAGE_LIMIT) pics.push({ media_type: "image/png", data: p.png });
  return pics;
}
