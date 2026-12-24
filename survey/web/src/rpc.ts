/** Asking a worker to do something, and getting its answer. */
type Message = { id: number; value?: unknown; error?: string; status?: number; event?: unknown };

export function caller(start: () => Worker) {
  let worker: Worker | undefined, count = 0;
  const waiting = new Map<number, { ok: (v: never) => void; fail: (e: Error) => void; tell?: (event: never) => void }>();
  const all = (e: Error) => {
    for (const w of waiting.values()) w.fail(e);
    waiting.clear();
  };
  const open = () => {
    const w = start();
    w.onmessage = ({ data }: MessageEvent<Message>) => {
      const p = waiting.get(data.id);
      if (!p) return;
      if ("event" in data) return p.tell?.(data.event as never);
      waiting.delete(data.id);
      if (data.error === undefined) p.ok(data.value as never);
      else p.fail(Object.assign(new Error(data.error), { status: data.status }));
    };
    w.onerror = (e) => {
      console.error(e);
      all(new Error("Something went wrong while working on that. Reload the page and try again."));
    };
    return w;
  };
  return {
    /** `abort` tells the worker the answer is no longer wanted. */
    ask<T>(method: string, args: unknown, o: { tell?: (event: never) => void; abort?: AbortSignal } = {}): Promise<T> {
      worker ??= open();
      const id = ++count;
      return new Promise<T>((ok, fail) => {
        waiting.set(id, { ok, fail, tell: o.tell });
        worker!.postMessage({ id, method, args });
        o.abort?.addEventListener("abort", () => {
          if (!waiting.delete(id)) return;
          worker?.postMessage({ id, method: "abort" });
          fail(new DOMException("Stopped.", "AbortError"));
        }, { once: true });
      });
    },
    end() {
      worker?.terminate();
      worker = undefined;
      all(new DOMException("Stopped.", "AbortError"));
    },
  };
}
export interface Call { abort: AbortSignal; tell: (event: unknown) => void }
/** The worker's side. */
export function answer(methods: Record<string, (args: never, call: Call) => unknown>) {
  const running = new Map<number, AbortController>();
  addEventListener("message", async ({ data: { id, method, args } }: MessageEvent<{ id: number; method: string; args: never }>) => {
    if (method === "abort") return running.get(id)?.abort();
    const c = new AbortController();
    running.set(id, c);
    let out: Message, move: Transferable[] = [];
    try {
      const value = await methods[method]!(args, { abort: c.signal, tell: (event) => postMessage({ id, event }) });
      if (value instanceof ImageBitmap || value instanceof ArrayBuffer) move = [value];
      out = { id, value };
    } catch (e) {
      out = { id, error: (e as Error).message || "Something went wrong.", status: (e as { status?: number }).status };
      if (!(e as Error).message) console.error(e);
    }
    running.delete(id);
    postMessage(out, { transfer: move });
  });
}
