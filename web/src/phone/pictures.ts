import { ApiError } from "../api.ts";

const draw = async (from: ImageBitmap, width: number, height: number, quality: number, cover: boolean): Promise<Blob> => {
  const c = new OffscreenCanvas(width, height), g = c.getContext("2d")!;
  const k = (cover ? Math.max : Math.min)(width / from.width, height / from.height), w = from.width * k, h = from.height * k;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, width, height);
  g.imageSmoothingQuality = "high";
  g.drawImage(from, (width - w) / 2, (height - h) / 2, w, h);
  return c.convertToBlob({ type: "image/jpeg", quality });
};
/** The same sizes the website keeps, made here so that a photo is ready before it's sent. */
export async function shrink(file: Blob): Promise<{ image: Blob; thumb: Blob }> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new ApiError(400, "That photo couldn't be read. Try a JPEG or PNG.");
  }
  try {
    const k = Math.min(1, 2400 / Math.max(bitmap.width, bitmap.height));
    return {
      image: await draw(bitmap, Math.max(1, Math.round(bitmap.width * k)), Math.max(1, Math.round(bitmap.height * k)), 0.86, false),
      thumb: await draw(bitmap, 480, 360, 0.78, true),
    };
  } finally {
    bitmap.close();
  }
}
