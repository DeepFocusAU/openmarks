import { handOver, native } from "../../../web/src/phone/native.ts";

/** Hands a file to the person: as a download, or through the phone's own way of sharing. */
export async function save(file: Blob, name: string, end: string) {
  const as = `${name.replace(/[\\/:*?"<>|]+/g, " ").trim() || "OpenSurvey"}.${end}`;
  if (PHONE) return void (await native("share", { file: await handOver(file, `share/${as}`), mime: file.type }));
  const a = document.createElement("a");
  a.href = URL.createObjectURL(file);
  a.download = as;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}
