import type { RemoteImageAttachment } from "@catmobile/protocol";

const MAX_EDGE_PX = 1600;
const JPEG_QUALITY = 0.82;

export async function compressImageFile(file: File): Promise<RemoteImageAttachment> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("解码图片失败"));
    el.src = dataUrl;
  });

  const scale = Math.min(1, MAX_EDGE_PX / Math.max(img.width || 1, img.height || 1));
  const targetW = Math.max(1, Math.round(img.width * scale));
  const targetH = Math.max(1, Math.round(img.height * scale));

  const canvas = document.createElement("canvas");
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 上下文不可用");
  ctx.drawImage(img, 0, 0, targetW, targetH);

  const mimeType = file.type === "image/png" ? "image/png" : "image/jpeg";
  const outUrl = canvas.toDataURL(mimeType, mimeType === "image/jpeg" ? JPEG_QUALITY : undefined);
  const base64 = outUrl.split(",")[1] ?? "";
  const estimatedBytes = Math.floor((base64.length * 3) / 4);

  return {
    kind: "image",
    name: file.name || "photo.jpg",
    mimeType,
    size: estimatedBytes,
    data: base64
  };
}
