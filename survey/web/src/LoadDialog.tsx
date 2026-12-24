import { useRef, useState } from "react";
import type { LngLat } from "../../../shared/geo.ts";
import { DEPTH_UNITS, type DepthUnit } from "../../../shared/types.ts";
import { Dialog, Problem, Segmented, Toggle } from "../../../web/src/ui.tsx";
import type { Survey } from "../../shared/types.ts";
import type { Kind, Look, Named } from "./data/load.ts";
import { SYSTEMS } from "./data/project.ts";
import type { Roles } from "./data/table.ts";
import { look as inspect, start } from "./loader.ts";
import { TECHNOLOGY } from "./looks.tsx";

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
  const stop = useRef<AbortController>(null);
  const choose = async (list: File[]) => {
    if (!list.length) return;
    stop.current?.abort();
    const abort = (stop.current = new AbortController()), named = list.map((f) => ({ name: f.name, data: f }));
    setFiles(named);
    setLook(null);
    setProblem(null);
    setBusy(true);
    try {
      const l = await inspect(named, near, abort.signal);
      setLook(l);
      setName(l.files[0]!.replace(/\.\w+$/, "").replace(/_/g, " ").slice(0, 200));
      setEpsg(l.epsg);
      setKind(l.kind);
      setDown("down" in l && l.down);
      setValue(l.kind === "value" && survey.technology === "magnetometer" ? "nT" : "");
      if (l.form === "points") setRoles(l.roles);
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
    start(survey.id, name.trim() || look.files[0]!, files, { epsg, kind, down, metres: DEPTH_UNITS[unit], unit: value.trim(), roles, gap: metres });
    onClose();
  };
  const columns = look?.form === "points" ? look.table.columns : [];
  const column = (k: keyof Roles, label: string) => <label className="field"><span>{label}</span><select value={roles[k]} onChange={(e) => setRoles({ ...roles, [k]: Number(e.target.value) })}>{k === "z" && <option value={-1}>None</option>}{columns.map((c, i) => c.kind === "number" && <option key={i} value={i}>{c.name}</option>)}</select></label>;
  return (
    <Dialog title="Load survey data" onClose={() => { stop.current?.abort(); onClose(); }}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); go(); }}>
        <label className="drop" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void choose([...e.dataTransfer.files]); }}>
          <input type="file" multiple onChange={(e) => { void choose([...e.target.files!]); e.target.value = ""; }} />
          {files.length ? files.map((f) => f.name).join(", ") : "Choose files, or drop them here"}
        </label>
        {!files.length && <p className="hint">Points as XYZ, CSV or text. Depth grids as GeoTIFF or ASC. Sonar mosaics, charts and other pictures as GeoTIFF, or as JPG or PNG with their world file. Every other column in a points file is kept with its point.</p>}
        {busy && <p className="hint" role="status">Looking at it…</p>}
        {look && (
          <>
            <label className="field"><span>Name</span><input value={name} onChange={(e) => setName(e.target.value)} required maxLength={200} /></label>
            {look.form !== "points" && <p className="hint">{look.form === "picture" ? "A picture" : "A grid of measurements"}, {look.width.toLocaleString("en-AU")} by {look.height.toLocaleString("en-AU")}.</p>}
            {look.form !== "picture" && <Segmented label="What it measures" value={kind} onChange={(k) => setKind(k)} options={[["depth", "Depths"], ["value", "Other readings"]]} />}
            {look.form === "points" && (
              <>
                <div className="preview"><table><thead><tr>{columns.map((c, i) => <th key={i} className={Object.values(roles).includes(i) ? "used" : undefined}>{c.name}</th>)}</tr></thead><tbody>{look.table.rows.slice(0, 3).map((r, i) => <tr key={i}>{r.map((v, k) => <td key={k}>{v}</td>)}</tr>)}</tbody></table></div>
                <div className="row thirds">{column("x", "Easting or longitude")}{column("y", "Northing or latitude")}{column("z", kind === "depth" ? "Depth" : "Reading")}</div>
              </>
            )}
            <label className="field"><span>Coordinate system</span>
              <select value={epsg ?? ""} onChange={(e) => setEpsg(Number(e.target.value) || null)} required><option value="">Choose…</option>{GROUPS.map((g) => <optgroup key={g} label={g}>{SYSTEMS.filter((s) => s.group === g).map((s) => <option key={s.epsg} value={s.epsg}>{s.name}</option>)}</optgroup>)}{epsg && !SYSTEMS.some((s) => s.epsg === epsg) && <option value={epsg}>EPSG:{epsg}</option>}</select>
              {!("known" in look && look.known) && <small>The file doesn't say, so this is a guess from its numbers and where the map is. AGD66 and GDA94 differ by about 200 m here.</small>}
            </label>
            {kind === "depth" && <div className="row pair"><label className="field"><span>Depths are in</span><select value={unit} onChange={(e) => setUnit(e.target.value as DepthUnit)}><option value="m">Metres</option><option value="cm">Centimetres</option><option value="mm">Millimetres</option><option value="ft">Feet</option></select></label></div>}
            {kind === "depth" && <Toggle label="Depths are positive numbers" hint="Off when the sea floor is below zero, as heights are." checked={down} onChange={setDown} />}
            {kind === "value" && <label className="field"><span>Unit</span><input value={value} onChange={(e) => setValue(e.target.value)} maxLength={20} placeholder={survey.technology === "magnetometer" ? "nT" : "Such as dB"} /></label>}
            {look.form === "points" && <details><summary>If the surface has holes, or fills in too much</summary><label className="field"><span>Join points up to this many metres apart</span><input value={gap} onChange={(e) => setGap(e.target.value)} inputMode="decimal" placeholder="Worked out from the points" /></label></details>}
          </>
        )}
        <Problem text={problem} />
        <button className="btn primary" disabled={!look || busy}>Load into {survey.name}</button>
        {!files.length && survey.technology !== "other" && <small>This survey is {TECHNOLOGY[survey.technology].name.toLowerCase()}. Files straight from the instrument, such as XTF or .all, need exporting first.</small>}
      </form>
    </Dialog>
  );
}
