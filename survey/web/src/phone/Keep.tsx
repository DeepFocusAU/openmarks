import { useState, useSyncExternalStore } from "react";
import { Icon, Problem } from "../../../../web/src/ui.tsx";
import type { Dataset } from "../library.ts";
import { fileSize } from "../../../../web/src/MarkDetail.tsx";
import { surveys } from "./surveys.ts";

/** Keeps a survey's data on the phone, so that its map works without a connection. */
export function Keep({ data }: { data: Dataset[] }) {
  const list = useSyncExternalStore(surveys.watch, () => surveys.list);
  const [problem, setProblem] = useState<string | null>(null);
  if (!data.length) return null;
  const mine = data.map((d) => list.find((k) => k.id === d.id)), all = data.reduce((n, d) => n + d.bytes, 0);
  const here = mine.every((k) => k?.state === "done"), busy = mine.some((k) => k?.state === "copying" || k?.state === "waiting"), stopped = mine.find((k) => k?.state === "stopped");
  const progress = data.reduce((n, d, i) => n + d.bytes * (mine[i]?.progress ?? 0), 0) / (all || 1);
  const run = (work: Promise<unknown>[]) => { setProblem(null); Promise.all(work).catch((e: Error) => setProblem(e.message)); };
  const keep = () => run(data.map((d) => surveys.keep(d.id, d.bytes))), drop = () => run(data.map((d) => surveys.drop(d.id)));
  return (
    <div className="boxed keep">
      <div className="row spread"><span><strong>{here ? "Kept on this phone" : busy ? "Copying to this phone" : "Not kept on this phone"}</strong>
        <small className="block">{here ? "Its map works without a connection." : busy ? `${Math.floor(progress * 100)}% of ${fileSize(all)}` : "Only the parts you've looked at show without a connection."}</small></span>
        {mine.some(Boolean) && <button type="button" className="link" onClick={drop}>{busy ? "Stop" : "Remove"}</button>}</div>
      {busy && <progress value={progress} max={1} aria-label="Copying to this phone" />}
      {!here && !busy && <button type="button" className="btn" onClick={keep}><Icon name="download" />Keep on this phone ({fileSize(all)})</button>}
      <Problem text={problem ?? stopped?.error ?? null} />
    </div>
  );
}
