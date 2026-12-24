import { ApiError, signedOut } from "../../../web/src/api.ts";
import { handOver, native } from "../../../web/src/phone/native.ts";

/** Asks the server for something, straight from a browser, or through the app on a phone. */
let count = 0;
export async function ask(method: string, path: string, body?: unknown): Promise<string> {
  const raw = body instanceof Blob;
  let status: number, text: string;
  if (PHONE) ({ status, body: text } = await native<{ status: number; body: string }>("http", { method, path, ...(raw ? { file: await handOver(body, `send/${++count}`) } : body !== undefined && { json: body }) }));
  else {
    const r = await fetch(path, { method, headers: { "x-openmarks": "1", ...(body !== undefined && { "content-type": raw ? "application/octet-stream" : "application/json" }) }, body: raw ? body : body === undefined ? undefined : JSON.stringify(body) }).catch(() => null);
    [status, text] = r ? [r.status, await r.text().catch(() => "")] : [0, ""];
  }
  if (status >= 200 && status < 300) return text;
  let message: string | undefined;
  try { message = (JSON.parse(text) as { error?: string }).error; } catch { /* Not an answer from OpenSurvey, such as a web host's own error page. */ }
  if (!status || (!message && status >= 400)) throw new ApiError(0, PHONE ? "Can't reach your OpenSurvey website at the moment." : "Can't reach the server. Check your connection and try again.");
  // A phone keeps showing its own copy, and asks for the password in its window about syncing.
  if (status === 401 && !PHONE) signedOut();
  throw new ApiError(status, message ?? "Something went wrong. Try again.");
}
export const askJson = async <T>(method: string, path: string, body?: unknown) => JSON.parse(await ask(method, path, body)) as T;
/** Trying again later could work. */
export const passing = (e: unknown) => e instanceof ApiError && (e.status === 0 || e.status === 429 || e.status >= 500);
