// 图片缩小：太大的服务器不收，Claude 那边也会缩，先缩省流量。
import { bytesToB64 } from "../native";

export interface Img {
  media_type: string;
  data: string;
}

export const IMAGE_LIMIT = 6;

export function clipboardFiles(data: DataTransfer | null) {
  return [...(data?.items ?? [])]
    .filter((i) => i.kind === "file")
    .map((i) => i.getAsFile())
    .filter((f): f is File => !!f);
}

/** 服务器收的格式 */
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
/** 扩展名 → 格式 */
export const IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  avif: "image/avif",
  heic: "image/heic",
  bmp: "image/bmp",
  ico: "image/x-icon",
  tif: "image/tiff",
  tiff: "image/tiff",
};
/** 一张图最多多大 */
export const IMAGE_BYTES = 5 * 1024 * 1024;

/** 格式能直接发、边长和大小都在上限内的原样返回，其余缩到 maxSide 以内转成 JPEG。边长不到 minSide 的返回 null。解不开就抛异常。 */
export async function shrink(
  bytes: Uint8Array,
  mime: string,
  o: { maxSide: number; maxBytes: number; quality: number; minSide?: number },
): Promise<Img | null> {
  const bmp = await createImageBitmap(new Blob([bytes as BlobPart], { type: mime }));
  try {
    const { width: w, height: h } = bmp,
      side = Math.max(w, h);
    if (side < (o.minSide ?? 0)) return null;
    if (IMAGE_TYPES.includes(mime) && side <= o.maxSide && bytes.length <= o.maxBytes)
      return { media_type: mime, data: bytesToB64(bytes) };
    const k = Math.min(1, o.maxSide / side);
    const c = document.createElement("canvas");
    c.width = Math.round(w * k);
    c.height = Math.round(h * k);
    const g = c.getContext("2d")!;
    g.fillStyle = "#fff";
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise<Blob | null>((ok) => c.toBlob(ok, "image/jpeg", o.quality));
    c.width = c.height = 0; // 早点放掉位图内存
    if (!blob) return null;
    return { media_type: "image/jpeg", data: bytesToB64(new Uint8Array(await blob.arrayBuffer())) };
  } finally {
    bmp.close();
  }
}

/** 超过上限的图缩到能发：先留到 2000 像素，截图里的小字还看得清；还是太大再缩。动图只剩第一帧。 */
export async function shrinkToSend(bytes: Uint8Array, mime: string): Promise<Img> {
  for (const [maxSide, quality] of [
    [2000, 0.9],
    [1568, 0.85],
  ]) {
    const out = await shrink(bytes, mime, { maxSide, quality, maxBytes: IMAGE_BYTES });
    if (out && out.data.length * 0.75 <= IMAGE_BYTES) return out;
  }
  throw new Error("缩小后还是太大");
}
