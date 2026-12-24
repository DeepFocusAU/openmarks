import { useRef, useState } from "react";
import type { LngLat } from "../../../shared/geo.ts";
import { DEPTH_UNITS, type DepthUnit } from "../../../shared/types.ts";
import { Dialog, Problem, Segmented, Toggle } from "../../../web/src/ui.tsx";
import type { Survey } from "../../shared/types.ts";
import type { Kind, Look, Named } from "./data/load.ts";
import { SYSTEMS } from "./data/project.ts";
import type { Roles } from "./data/table.ts";
import { readTide, type Corrections } from "./data/correct.ts";
import { look as inspect, start } from "./loader.ts";
import { TECHNOLOGY } from "./looks.tsx";

/** Files with their folder's name in front when they were in one, since recordings in different folders have files with the same names. */
async function within(list: DataTransferItemList): Promise<Named[]> {
  const out: Named[] = [], open = async (e: FileSystemEntry, folder: string): Promise<void> => {
    if (e.isFile) return void out.push(await new Promise<File>((ok, no) => (e as FileSystemFileEntry).file(ok, no)).then((data) => ({ name: folder ? `${folder} ${data.name}` : data.name, data })));
    const reader = (e as FileSystemDirectoryEntry).createReader();
    // It hands over a hundred at a time.
    for (;;) {
      const some = await new Promise<FileSystemEntry[]>((ok, no) => reader.readEntries(ok, no));
      if (!some.length) return;
      for (const one of some) await open(one, e.name);
    }
  };
  for (const e of [...list].map((i) => i.webkitGetAsEntry())) if (e) await open(e, "");
  return out;
}
const PARTS = { depths: "depths", sides: "side scan", echo: "bottom echo" } as const;
const ZONES = [["0", "The same as the file"], ["10", "10 hours ahead (AEST, when the file is in UTC)"], ["11", "11 hours ahead (daylight saving, when the file is in UTC)"], ["8", "8 hours ahead (Perth, when the file is in UTC)"], ["9.5", "9½ hours ahead (Darwin and Adelaide, when the file is in UTC)"], ["10.5", "10½ hours ahead (Adelaide daylight saving)"]] as const;
const GROUPS = [...new Set(SYSTEMS.map((s) => s.group))];
/** Loads soundings, grids or pictures into a survey. The work itself goes on in the background after this closes. */
export function LoadDialog({ survey, near, onClose }: { survey: Survey; near: LngLat; onClose: () => void }) {
  const [files, setFiles] = useState<Named[]>([]);
  const [look, setLook] = useState<Look | null>(null);
  const [name, setName] = useState("");
  const [epsg, setEpsg] = useState<number | null>(null);
  const [kind, setKind] = useState<Kind>("depth");
  const [down, setDown] = useState(false);
  const [unit, setUnit] = useState<DepthUnit>("m");
  const [value, setValue] = useState("");
  const [roles, setRoles] = useState<Roles>({ x: 0, y: 1, z: 2 });
  const [gap, setGap] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [parts, setParts] = useState({ depths: true, sides: true, echo: false });
  const [fix, setFix] = useState({ offset: "", tide: "", ahead: "0", day: "", clean: false });
  const [layback, setLayback] = useState("");
  const [swap, setSwap] = useState(false);
  const stop = useRef<AbortController>(null);
  const choose = async (list: Named[]) => {
    if (!list.length) return;
    stop.current?.abort();
    // Half of a Humminbird recording is in a folder beside the other half, so they're chosen one after the other.
    const half = (f: Named) => /\.(son|dat|idx)$/i.test(f.name), more = files.some(half) && list.every(half) && !files.some((f) => list.some((g) => g.name === f.name));
    const abort = (stop.current = new AbortController()), named = more ? [...files, ...list] : list;
    setFiles(named);
    setLook(null);
    setProblem(null);
    setBusy(true);
    try {
      const l = await inspect(named, near, abort.signal);
      setLook(l);
      // The files in a Humminbird recording all have the same names, but its .DAT file and its folder don't.
      setName((named.find((f) => /\.dat$/i.test(f.name))?.name ?? l.files[0]!.replace(/ B00\d\.son$/i, "")).replace(/\.\w+$/, "").replace(/_/g, " ").slice(0, 200));
      setEpsg(l.epsg);
      setKind(l.kind);
      setDown("down" in l && l.down);
      setValue(l.kind === "value" && survey.technology === "magnetometer" ? "nT" : "");
      if (l.form === "points") setRoles(l.roles);
      setSwap(false);
      setLayback("");
      setFix({ offset: "", tide: "", ahead: l.form === "log" && l.dated ? "10" : "0", day: /^\d{4}-\d\d-\d\d$/.test(survey.surveyedFrom ?? "") ? survey.surveyedFrom! : "", clean: l.form === "log" });
      if (l.form === "log") setParts({ depths: l.depths, sides: l.sides, echo: false });
    } catch (e) {
      if (abort.signal.aborted) return;
      setProblem((e as Error).message);
    }
    setBusy(false);
  };
  const go = () => {
    if (!look || !epsg) return setProblem("Choose the coordinate system the file uses.");
    if (look.form === "points" && new Set([roles.x, roles.y, roles.z]).size < 3) return setProblem("Choose a different column for each.");
    const metres = gap.trim() ? Number(gap) : null;
    if (metres !== null && !(metres > 0)) return setProblem("Enter how many metres apart points can be joined, or leave it blank.");
    const offset = fix.offset.trim() ? Number(fix.offset) : 0, corrections: Corrections = corrects ? { offset, tide: fix.tide, ahead: Number(fix.ahead), day: fix.day, clean: fix.clean } : {};
    if (corrects) {
      if (!Number.isFinite(offset)) return setProblem("Enter how many metres the sounder is under the water, such as 0.6.");
      try {
        readTide(fix.tide);
      } catch (e) {
        return setProblem((e as Error).message);
      }
    }
    const called = name.trim() || look.files[0]!;
    if (look.form === "log") {
      const back = layback.trim() ? Number(layback) : 0, wanted = (["sides", "depths", "echo"] as const).filter((p) => parts[p] && look[p]);
      if (!Number.isFinite(back)) return setProblem("Enter how many metres the sonar was behind its position, or leave it blank.");
      if (!wanted.length) return setProblem("Choose what to take from the log.");
      wanted.forEach((part, i) => start(survey.id, wanted.length > 1 ? `${called.slice(0, 180)}, ${PARTS[part]}` : called, files, {
        epsg, part, kind: part === "sides" ? "image" : part === "echo" ? "value" : "depth", down: false, metres: 1, unit: "", gap: metres, ...(part === "sides" ? { swap, layback: back } : corrections), borrowed: i > 0,
      }));
    } else start(survey.id, called, files, { epsg, kind, down, metres: DEPTH_UNITS[unit], unit: value.trim(), roles, gap: metres, ...corrections });
    onClose();
  };
  const log = look?.form === "log" ? look : null, corrects = log ? parts.depths && log.depths : look?.form === "points" && kind === "depth" && roles.z >= 0;
  const clock = log ? (log.dated ? "date" : log.timed ? "clock" : null) : look?.form === "points" ? (look.table.columns.some((c) => c.kind === "date") ? "date" : look.table.columns.some((c) => c.kind === "clock") ? "clock" : null) : null;
  const columns = look?.form === "points" ? look.table.columns : [];
  const column = (k: keyof Roles, label: string) => <label className="field"><span>{label}</span><select value={roles[k]} onChange={(e) => setRoles({ ...roles, [k]: Number(e.target.value) })}>{k === "z" && <option value={-1}>None</option>}{columns.map((c, i) => c.kind === "number" && <option key={i} value={i}>{c.name}</option>)}</select></label>;
  return (
    <Dialog title="Load survey data" onClose={() => { stop.current?.abort(); onClose(); }}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); go(); }}>
        <label className="drop" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void within(e.dataTransfer.items).then(choose, (err: Error) => setProblem(err.message)); }}>
          <input type="file" multiple onChange={(e) => { void choose([...e.target.files!].map((data) => ({ name: data.name, data }))); e.target.value = ""; }} />
          {files.length ? files.length > 6 ? `${files.length} files` : files.map((f) => f.name).join(", ") : "Choose files, or drop them here"}
        </label>
        {!files.length && <p className="hint">Sonar logs from Lowrance (SL2, SL3) and Humminbird (the .DAT file and its folder), side scan as XTF or JSF, and NMEA recordings. Points as XYZ, CSV or text. Depth grids as GeoTIFF or ASC. Sonar mosaics, charts and other pictures as GeoTIFF, or as JPG or PNG with their world file. Every other column in a points file is kept with its point.</p>}
        {busy && <p className="hint" role="status">Looking at it…</p>}
        {look && (
          <>
            <label className="field"><span>Name</span><input value={name} onChange={(e) => setName(e.target.value)} required maxLength={200} /></label>
            {log && <>
              <p className="hint">A {log.system} log{log.from && `, from ${new Date(log.from).toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })}`}.</p>
              {log.sides && <Toggle label="Side scan picture" hint="Both sides laid along the sea floor, without the water between." checked={parts.sides} onChange={(sides) => setParts({ ...parts, sides })} />}
              {log.depths && <Toggle label="Depths" checked={parts.depths} onChange={(depths) => setParts({ ...parts, depths })} />}
              {log.echo && <Toggle label="How strongly the bottom echoes" hint="Rock and shell echo more than mud and weed. It isn't calibrated, so compare only within one log." checked={parts.echo} onChange={(echo) => setParts({ ...parts, echo })} />}
              {!log.sides && !log.depths && <p className="hint">OpenSurvey can't find depths or side scan echoes in it.</p>}
            </>}
            {(look.form === "grid" || look.form === "picture") && <p className="hint">{look.form === "picture" ? "A picture" : "A grid of measurements"}, {look.width.toLocaleString("en-AU")} by {look.height.toLocaleString("en-AU")}.</p>}
            {(look.form === "grid" || look.form === "points") && <Segmented label="What it measures" value={kind} onChange={(k) => setKind(k)} options={[["depth", "Depths"], ["value", "Other readings"]]} />}
            {look.form === "points" && (
              <>
                <div className="preview"><table><thead><tr>{columns.map((c, i) => <th key={i} className={Object.values(roles).includes(i) ? "used" : undefined}>{c.name}</th>)}</tr></thead><tbody>{look.table.rows.slice(0, 3).map((r, i) => <tr key={i}>{r.map((v, k) => <td key={k}>{v}</td>)}</tr>)}</tbody></table></div>
                <div className="row thirds">{column("x", "Easting or longitude")}{column("y", "Northing or latitude")}{column("z", kind === "depth" ? "Depth" : "Reading")}</div>
              </>
            )}
            {!(log?.known) && <label className="field"><span>Coordinate system</span>
              <select value={epsg ?? ""} onChange={(e) => setEpsg(Number(e.target.value) || null)} required><option value="">Choose…</option>{GROUPS.map((g) => <optgroup key={g} label={g}>{SYSTEMS.filter((s) => s.group === g).map((s) => <option key={s.epsg} value={s.epsg}>{s.name}</option>)}</optgroup>)}{epsg && !SYSTEMS.some((s) => s.epsg === epsg) && <option value={epsg}>EPSG:{epsg}</option>}</select>
              {!("known" in look && look.known) && <small>The file doesn't say, so this is a guess from its numbers and where the map is. AGD66 and GDA94 differ by about 200 m here.</small>}
            </label>}
            {!log && kind === "depth" && <div className="row pair"><label className="field"><span>Depths are in</span><select value={unit} onChange={(e) => setUnit(e.target.value as DepthUnit)}><option value="m">Metres</option><option value="cm">Centimetres</option><option value="mm">Millimetres</option><option value="ft">Feet</option></select></label></div>}
            {!log && kind === "depth" && <Toggle label="Depths are positive numbers" hint="Off when the sea floor is below zero, as heights are." checked={down} onChange={setDown} />}
            {kind === "value" && <label className="field"><span>Unit</span><input value={value} onChange={(e) => setValue(e.target.value)} maxLength={20} placeholder={survey.technology === "magnetometer" ? "nT" : "Such as dB"} /></label>}
            {corrects && <details className="more"><summary>Tide, sounder depth and spikes</summary><div className="form">
              <label className="field"><span>Sounder's depth below the water, in metres</span><input value={fix.offset} onChange={(e) => setFix({ ...fix, offset: e.target.value })} inputMode="decimal" placeholder="Already included" /></label>
              <label className="field"><span>Tide, in metres above chart datum</span><textarea rows={4} value={fix.tide} onChange={(e) => setFix({ ...fix, tide: e.target.value })} spellCheck={false} placeholder={clock ? "One height, or a table:\n2024-01-05 06:12 1.45\n2024-01-05 12:31 0.38" : "One height for the whole survey"} />
                <small>{clock ? "Highs and lows are enough: the heights between them follow the usual curve. " : "The file has no times, so a tide table can't be used. "}Left blank, depths stay as they were measured.</small></label>
              {clock && fix.tide.trim().includes("\n") && <label className="field"><span>The tide table's clock is</span><select value={fix.ahead} onChange={(e) => setFix({ ...fix, ahead: e.target.value })}>{ZONES.map(([v, name]) => <option key={v} value={v}>{name}</option>)}</select></label>}
              {clock === "clock" && fix.tide.trim().includes("\n") && <label className="field"><span>Day of the survey</span><input type="date" value={fix.day} onChange={(e) => setFix({ ...fix, day: e.target.value })} /></label>}
              <Toggle label="Leave out spikes" hint="Single depths that nothing around them agrees with, such as fish and bubbles. The original file keeps them." checked={fix.clean} onChange={(clean) => setFix({ ...fix, clean })} />
            </div></details>}
            {log?.sides && parts.sides && <details className="more"><summary>If the side scan is in the wrong place</summary><div className="form">
              <Toggle label="Swap left and right" checked={swap} onChange={setSwap} />
              <label className="field"><span>Metres the sonar was behind its recorded position</span><input value={layback} onChange={(e) => setLayback(e.target.value)} inputMode="decimal" placeholder="0" /></label>
            </div></details>}
            {(look.form === "points" || corrects) && <details className="more"><summary>If the surface has holes, or fills in too much</summary><div className="form"><label className="field"><span>Join points up to this many metres apart</span><input value={gap} onChange={(e) => setGap(e.target.value)} inputMode="decimal" placeholder="Worked out from the points" /></label></div></details>}
          </>
        )}
        <Problem text={problem} />
        <button className="btn primary" disabled={!look || busy}>Load into {survey.name}</button>
        {!files.length && survey.technology !== "other" && <small>This survey is {TECHNOLOGY[survey.technology].name.toLowerCase()}. Raw multibeam files, such as .all or .s7k, need exporting first.</small>}
      </form>
    </Dialog>
  );
}
