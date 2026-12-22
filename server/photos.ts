import sharp from "sharp";
import { HttpError, type Photo } from "./db.ts";

const MAX_SIDE = 2400;
const KEEP: Record<string, string> = { jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };

/** Keeps ordinary photos untouched, and shrinks or converts anything too large or unusual for a browser. */
export async function preparePhoto(bytes: Uint8Array): Promise<Photo> {
  try {
    const opts = { limitInputPixels: 100_000_000 };
    const meta = await sharp(bytes, opts).metadata();
    if (!["jpeg", "png", "webp", "gif", "heif", "tiff"].includes(meta.format ?? "")) throw new Error("unsupported");
    const thumb = await sharp(bytes, opts).rotate().resize(480, 360, { fit: "cover" }).flatten({ background: "#fff" }).jpeg({ quality: 78 }).toBuffer();
    const mime = KEEP[meta.format!];
    if (mime && Math.max(meta.width, meta.height) <= MAX_SIDE) return { mime, image: Buffer.from(bytes), thumb };
    const image = await sharp(bytes, opts).rotate().resize(MAX_SIDE, MAX_SIDE, { fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#fff" }).jpeg({ quality: 86 }).toBuffer();
    return { mime: "image/jpeg", image, thumb };
  } catch {
    throw new HttpError(400, "That photo couldn't be read. Try a JPEG or PNG.");
  }
}
