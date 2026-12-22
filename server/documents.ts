import { HttpError } from "./db.ts";
import type { MarkDocument } from "../shared/types.ts";

export const DOCUMENT_BYTES = 25 << 20;
const PER_MARK = 50;
const OFFICE = "application/vnd.openxmlformats-officedocument";
/** Nothing here can run in a browser as a page of this site, which is why web pages and SVG are missing. */
const TYPES: Record<string, string> = {
  pdf: "application/pdf", txt: "text/plain", md: "text/plain", log: "text/plain", csv: "text/csv", rtf: "application/rtf",
  doc: "application/msword", docx: `${OFFICE}.wordprocessingml.document`, xls: "application/vnd.ms-excel", xlsx: `${OFFICE}.spreadsheetml.sheet`,
  ppt: "application/vnd.ms-powerpoint", pptx: `${OFFICE}.presentationml.presentation`,
  odt: "application/vnd.oasis.opendocument.text", ods: "application/vnd.oasis.opendocument.spreadsheet", odp: "application/vnd.oasis.opendocument.presentation",
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", heic: "image/heic", tif: "image/tiff", tiff: "image/tiff",
  gpx: "application/gpx+xml", kml: "application/vnd.google-earth.kml+xml", kmz: "application/vnd.google-earth.kmz", zip: "application/zip",
};
/** Shown in the browser. Everything else is saved to the person's downloads. */
const VIEWABLE = new Set(["application/pdf", "text/plain", "image/jpeg", "image/png", "image/webp", "image/gif"]);

export interface NewDocument { name: string; mime: string; data: Buffer }

/** Checks a file before it's attached. `already` is how many the mark has. */
export function checkDocument(name: unknown, data: unknown, already: number): NewDocument {
  if (!Buffer.isBuffer(data) || !data.length) throw new HttpError(400, "That file is empty.");
  if (data.length > DOCUMENT_BYTES) throw new HttpError(413, "Documents can be up to 25 MB each.");
  if (already >= PER_MARK) throw new HttpError(400, `A mark can have up to ${PER_MARK} documents.`);
  // Folders, control characters and the marks that make a name read backwards have no place in a file name.
  const whole = String(name ?? "").split(/[\\/]/).at(-1)!.replace(/[\p{Cc}\p{Cf}"]/gu, "").trim();
  const dot = whole.lastIndexOf("."), ending = whole.slice(dot + 1).toLowerCase();
  const mime = dot > 0 && Object.hasOwn(TYPES, ending) ? TYPES[ending] : undefined;
  if (!mime) throw new HttpError(400, "That kind of file can't be attached. Use a PDF, Office document, text file, picture, GPX, KML, KMZ or ZIP.");
  return { name: `${whole.slice(0, dot).slice(0, 150)}.${ending}`, mime, data };
}

export const documentHeaders = (d: Pick<MarkDocument, "name" | "mime">) => ({
  "content-type": d.mime === "text/plain" ? "text/plain; charset=utf-8" : d.mime,
  "content-disposition": `${VIEWABLE.has(d.mime) ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(d.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`,
  "cache-control": "private, max-age=31536000, immutable",
});
