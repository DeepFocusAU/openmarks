import { HttpError } from "./db.ts";
import { documentKind } from "../shared/documents.ts";
import type { MarkDocument } from "../shared/types.ts";

export const DOCUMENT_BYTES = 25 << 20;
const PER_MARK = 50;
/** Shown in the browser. Everything else is saved to the person's downloads. */
const VIEWABLE = new Set(["application/pdf", "text/plain", "image/jpeg", "image/png", "image/webp", "image/gif"]);

export interface NewDocument { name: string; mime: string; data: Buffer }

/** Checks a file before it's attached. `already` is how many the mark has. */
export function checkDocument(name: unknown, data: unknown, already: number): NewDocument {
  if (!Buffer.isBuffer(data) || !data.length) throw new HttpError(400, "That file is empty.");
  if (data.length > DOCUMENT_BYTES) throw new HttpError(413, "Documents can be up to 25 MB each.");
  if (already >= PER_MARK) throw new HttpError(400, `A mark can have up to ${PER_MARK} documents.`);
  return { ...documentKind(String(name ?? "")), data };
}

export const documentHeaders = (d: Pick<MarkDocument, "name" | "mime">) => ({
  "content-type": d.mime === "text/plain" ? "text/plain; charset=utf-8" : d.mime,
  "content-disposition": `${VIEWABLE.has(d.mime) ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(d.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`,
  "cache-control": "private, max-age=31536000, immutable",
});
