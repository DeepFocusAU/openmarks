import { HttpError } from "./errors.ts";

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

/** The tidied name and the type of a file, going by its ending. */
export function documentKind(name: string): { name: string; mime: string } {
  // Folders, control characters and the marks that make a name read backwards have no place in a file name.
  const whole = name.split(/[\\/]/).at(-1)!.replace(/[\p{Cc}\p{Cf}"]/gu, "").trim();
  const dot = whole.lastIndexOf("."), ending = whole.slice(dot + 1).toLowerCase();
  const mime = dot > 0 && Object.hasOwn(TYPES, ending) ? TYPES[ending] : undefined;
  if (!mime) throw new HttpError(400, "That kind of file can't be attached. Use a PDF, Office document, text file, picture, GPX, KML, KMZ or ZIP.");
  return { name: `${whole.slice(0, dot).slice(0, 150)}.${ending}`, mime };
}
