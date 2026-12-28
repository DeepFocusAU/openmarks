import { useState } from "react";
import { MARK_TYPES, type ChartLayer, type LayerStatus } from "../../shared/types.ts";
import { PALETTES, type DepthScale, type Palette } from "./chart.ts";
import { AidKey } from "./nav/AidCard.tsx";
import { GROUPS, type Group } from "./nav/aids.ts";
import type { Settings } from "./settings.ts";
import { typeLabel } from "./symbols.ts";
import { Icon, Problem, Segmented, Slider, Symbol, Toggle } from "./ui.tsx";

interface Props {
  settings: Settings;
  change: (patch: Partial<Settings>) => void;
  scale: DepthScale;
  status: LayerStatus;
  view3d: boolean;
  /** Layers are shared by everyone, so only the admin can change them. */
  admin: boolean;
  onAdd: () => void;
  onRemove: (id: string) => Promise<void>;
  onZoomTo: (l: ChartLayer) => void;
  onClose: () => void;
}
const PALETTE_NAMES: Record<Palette, string> = { chart: "Chart", relief: "Rainbow", contrast: "Contrast", viridis: "Viridis", turbo: "Turbo", jet: "Jet" };
const PRESETS: [string, [number, number]][] = [["Under 5 m", [0, 5]], ["5 to 18 m", [5, 18]], ["18 to 40 m", [18, 40]]];
const POINTS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

/** Two depths in metres, in either order. A field left empty or half-typed changes nothing. */
function Range({ label, value, onChange }: { label: string; value: [number, number]; onChange: (v: [number, number]) => void }) {
  const field = (i: 0 | 1, name: string) => (
    <input key={`${i}-${value[i]}`} type="number" inputMode="decimal" min={0} max={11000} step="any" defaultValue={value[i]} aria-label={`${label} ${name}`}
      onBlur={(e) => {
        const n = e.target.valueAsNumber;
        if (n >= 0 && n !== value[i]) onChange(i ? [value[0], n] : [n, value[1]]);
        else e.target.value = String(value[i]);
      }}
      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
  );
  return <div className="range">{field(0, "from")}<span>to</span>{field(1, "to")}<span>m</span></div>;
}

function Metres({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  return <input key={value} type="number" inputMode="decimal" min={0.5} max={1000} step="any" defaultValue={value} aria-label="Metres between contours"
    onBlur={(e) => { const n = e.target.valueAsNumber; if (n >= 0.5 && n <= 1000) onChange(n); else e.target.value = String(value); }} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />;
}

export function ChartPanel({ settings: s, change, scale, status, view3d, admin, onAdd, onRemove, onZoomTo, onClose }: Props) {
  const depthAt = (i: number) => `${+scale.stops.at(i)!.depth.toFixed(1)} m`;
  const depth = status.layers.some((l) => l.kind === "depth");
  return (
    <section className="card layers" aria-label="Chart layers">
      <header className="card-head"><h2>Chart</h2><button type="button" className="icon-btn" aria-label="Close chart layers" onClick={onClose}><Icon name="close" /></button></header>
      <Toggle label="Night mode" checked={s.night} onChange={(night) => change({ night })} />
      <fieldset>
        <p className="card-label">Background</p>
        <Segmented label="Background" value={s.backdrop} onChange={(backdrop) => change({ backdrop })} options={[["chart", "Chart"], ["satellite", "Satellite"], ["ocean", "Ocean"]]} />
        {s.backdrop !== "chart" && <small>{s.backdrop === "satellite" ? "Needs the internet. NSW is shown in detail when you zoom in." : "Shaded sea floor for the whole world. Needs the internet."}{depth && s.shading && " Turn off Depth colours to see it under your surveys."}</small>}
      </fieldset>
      <fieldset>
        <Toggle label="Navigation marks" checked={s.nav} onChange={(nav) => change({ nav })} />
        {s.nav && (
          <>
            <div className="nav-groups">{(Object.keys(GROUPS) as Group[]).map((g) => <Toggle key={g} label={GROUPS[g]} checked={s[g]} onChange={(on) => change({ [g]: on })} />)}</div>
            <AidKey />
            <small>From open data, which can be out of date. Tap a symbol to see its source.</small>
          </>
        )}
      </fieldset>
      {depth && (
        <>
          <fieldset>
            <Toggle label="Depth colours" checked={s.shading} onChange={(shading) => change({ shading })} />
            {s.shading && (
              <>
                <div className="palettes" role="group" aria-label="Colours">
                  {(Object.keys(PALETTES) as Palette[]).map((p) => (
                    <button type="button" key={p} aria-pressed={s.palette === p} onClick={() => change({ palette: p })}>
                      <i style={{ background: `linear-gradient(90deg, ${PALETTES[p].join(", ")})` }} />{PALETTE_NAMES[p]}
                    </button>
                  ))}
                </div>
                <Segmented label="Colour the depths" value={s.colours} onChange={(colours) => change({ colours })} options={[["all", "All depths"], ["view", "On screen"], ["custom", "Range"]]} />
                {s.colours === "custom" && <Range label="Colour range" value={s.colourRange} onChange={(colourRange) => change({ colourRange })} />}
                {s.colours === "view" && <><p className="shown-range"><span>{depthAt(0)}</span><i style={{ background: `linear-gradient(90deg, ${PALETTES[s.palette].join(", ")})` }} /><span>{depthAt(-1)}</span></p><small>Spreads the colours over the depths you can see, to bring out low reef.</small></>}
              </>
            )}
          </fieldset>
          <fieldset>
            <Toggle label="Highlight depths" checked={s.highlight} onChange={(highlight) => change({ highlight })} />
            {s.highlight && (
              <>
                <Range label="Highlight" value={s.highlightRange} onChange={(highlightRange) => change({ highlightRange })} />
                <div className="chips">
                  {PRESETS.map(([name, range]) => <button type="button" key={name} aria-pressed={range.every((v, i) => v === s.highlightRange[i])} onClick={() => change({ highlightRange: range })}>{name}</button>)}
                </div>
              </>
            )}
          </fieldset>
          <fieldset>
            <p className="card-label">Depth contours</p>
            <Segmented label="Depth contours" value={s.contours} onChange={(contours) => change({ contours })} options={[["off", "Off"], ["fewer", "Fewer"], ["normal", "Normal"], ["more", "More"], ["custom", "Own"]]} />
            {s.contours === "custom" && <><label className="range">Every <Metres value={s.contourStep} onChange={(contourStep) => change({ contourStep })} /> m</label><small>Zoomed out, only some of the lines are drawn, so they stay apart.</small></>}
          </fieldset>
          <fieldset>
            <Toggle label="Seabed relief" checked={s.relief} onChange={(relief) => change({ relief })} />
            {s.relief && (
              <>
                <Slider label="Strength" value={s.reliefStrength} min={10} max={100} step={5} text={`${s.reliefStrength}%`} onChange={(reliefStrength) => change({ reliefStrength })} />
                <Slider label="Light from" value={s.light} min={0} max={345} step={15} text={`${POINTS[Math.round(s.light / 45) % 8]} ${s.light}°`} onChange={(light) => change({ light })} />
              </>
            )}
            {view3d && <Slider label="3D height" value={s.exaggeration} min={1} max={15} text={`${s.exaggeration}×`} onChange={(exaggeration) => change({ exaggeration })} />}
          </fieldset>
        </>
      )}
      <fieldset>
        <p className="card-label">Depth surveys and images</p>
        {!status.layers.length && <p className="hint">{PHONE ? "None loaded yet. Add a GeoTIFF on the website to see depths." : "None loaded yet. Add a GeoTIFF to see depths."}</p>}
        <ul className="sources">
          {status.layers.map((l) => (
            <Source key={l.id} layer={l} opacity={s.images[l.id] ?? 100} onOpacity={(v) => change({ images: { ...s.images, [l.id]: v } })} onRemove={admin ? () => onRemove(l.id) : undefined} onZoomTo={() => onZoomTo(l)} />
          ))}
          {status.jobs.map((j) => (
            <li key={j.id}>
              <span className="name">{j.name}</span>
              {j.error ? <><Problem text={j.error} />{admin && <button type="button" className="link" onClick={() => onRemove(j.id)}>Dismiss</button>}</>
                : <><progress value={j.progress} max={1} aria-label={`Converting ${j.name}`} /><small>Converting, {Math.floor(j.progress * 100)}%. You can keep using the chart.</small></>}
            </li>
          ))}
        </ul>
        {admin && <button type="button" className="btn" onClick={onAdd}><Icon name="plus" />Add GeoTIFF</button>}
      </fieldset>
      <fieldset>
        <Toggle label="Mark names" checked={s.labels} onChange={(labels) => change({ labels })} />
        <ul className="legend">{MARK_TYPES.map((t) => <li key={t}><Symbol type={t} confirmed />{typeLabel(t)}</li>)}<li><Symbol type="other" confirmed={false} />Not confirmed</li></ul>
      </fieldset>
      <fieldset>
        <p className="card-label">Position format</p>
        <Segmented label="Position format" value={s.coords} onChange={(coords) => change({ coords })} options={[["ddm", "33° 24.900' S"], ["dd", "-33.41500"]]} />
        <Toggle label="Show UTM as well" checked={s.utm} onChange={(utm) => change({ utm })} />
      </fieldset>
    </section>
  );
}

function Source({ layer: l, opacity, onOpacity, onRemove, onZoomTo }: { layer: ChartLayer; opacity: number; onOpacity: (v: number) => void; onRemove?: () => Promise<void>; onZoomTo: () => void }) {
  const [asking, setAsking] = useState(false);
  return (
    <li>
      <div className="row">
        <button type="button" className="name" title="Show on the chart" onClick={onZoomTo}>{l.name}<small>{l.kind === "image" ? "Image" : "Depth"}</small></button>
        {onRemove && <button type="button" className="icon-btn" aria-label={`Remove ${l.name}`} onClick={() => setAsking(!asking)}><Icon name="trash" /></button>}
      </div>
      {asking && <div className="row"><button type="button" className="btn" onClick={() => setAsking(false)}>Keep it</button><button type="button" className="btn danger" onClick={onRemove}>Remove layer</button></div>}
      {l.kind === "image" && <Slider label="Opacity" value={opacity} min={0} max={100} step={5} text={opacity ? `${opacity}%` : "Hidden"} onChange={onOpacity} />}
    </li>
  );
}
