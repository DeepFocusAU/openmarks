import type { Form, Kind, More } from "./aids.ts";

/** The size a symbol is drawn at. What it marks is under the small circle at its foot, this far from the top. */
const WIDTH = 44, HEIGHT = 48, FOOT = 40.5;
const INK = "#14232e", R = "#d3222a", G = "#0a8f4f", Y = "#ffcf1f", K = "#1c1c1c", W = "#ffffff", MAGENTA = "#b0127b";
const FLARES: Record<string, string> = { r: R, g: "#00a651", y: "#ffc400", b: "#2a55d8", w: "#ffdf3d" };

/** Bands of colour from the top down. */
const BANDS: Partial<Record<Kind, string[]>> = {
  port: [R], stbd: [G], pport: [R, G, R], pstbd: [G, R, G], north: [K, Y], south: [Y, K], east: [K, Y, K], west: [Y, K, Y], danger: [K, R, K], safe: [R, W, R, W, R], special: [Y],
  lead: [W], public: ["#f59ac0"], emergency: ["#2b57c4"], commercial: ["#f07a1c"], private: [Y], mooring: [W], moorings: [W], unknown: [W],
};
const up = (x: number, y: number, s = 5) => `M${x - s} ${y + s * 0.85}h${2 * s}L${x} ${y - s * 0.85}z`;
const down = (x: number, y: number, s = 5) => `M${x - s} ${y - s * 0.85}h${2 * s}L${x} ${y + s * 0.85}z`;
const cones = (d: string) => `<path d="${d}" fill="${K}" stroke="none"/>`;
const TOPS: Partial<Record<Kind, string>> = {
  north: cones(up(22, 4.5) + up(22, 13)), south: cones(down(22, 4.5) + down(22, 13)), east: cones(up(22, 4) + down(22, 13.5)), west: cones(down(22, 4.5) + up(22, 13)),
  danger: `<circle cx="22" cy="4.500" r="4" fill="${K}" stroke="none"/><circle cx="22" cy="13" r="4" fill="${K}" stroke="none"/>`,
  safe: `<circle cx="22" cy="11.500" r="4.500" fill="${R}"/>`,
  special: `<path d="M17.500 6.500l9 9m0-9l-9 9" stroke="${INK}" stroke-width="5"/><path d="M17.500 6.500l9 9m0-9l-9 9" stroke="${Y}" stroke-width="2.800"/>`,
};
const BODIES: Partial<Record<Form, string>> = {
  pile: "M18.500 18h7v23h-7z", pole: "M20.700 16h2.600v25h-2.600z", light: "M18.500 18h7v23h-7z", lead: "M18.500 18h7v23h-7z",
  cone: "M22 18 32 38H12z", can: "M13.500 20h17v18h-17z", pillar: "M20 18h4l2.500 13H31l1.500 7h-21l1.500-7h4.500z", spar: "M19.800 18h4.400l1.300 20h-7z",
  ball: "M12 38a10 10 0 1 1 20 0z", mooring: "M12 38c0-3 1-4 3-4.500C16 27 18 24 22 24s6 3 7 9.500c2 .5 3 1.500 3 4.500z",
};
const star = (x: number, y: number, r: number) => `M${Array.from({ length: 10 }, (_, i) => {
  const a = (i * Math.PI) / 5, k = i % 2 ? r * 0.42 : r;
  return `${(x + k * Math.sin(a)).toFixed(2)} ${(y - k * Math.cos(a)).toFixed(2)}`;
}).join("L")}z`;
const flare = (colour: string, x: number, y: number) => `<path d="M${x} ${y}l6-13c2.500-4.500 9 0 6.500 4.500z" fill="${FLARES[colour] ?? FLARES.w}" stroke="${MAGENTA}" stroke-width="1.100"/>`;
const badge = (fill: string, draw: string) => `<rect x="9" y="17" width="26" height="26" rx="6" fill="${fill}" stroke="#fff" stroke-width="2"/>${draw}`;
/** Facilities, hazards and anchorages aren't buoys or beacons, and are drawn as signs centred on their place. */
const SIGNS: Partial<Record<Kind, string>> = {
  ramp: badge("#1c5f9e", `<path d="M12.500 38.500h19L31.500 30z" fill="#fff" stroke="none"/><path d="M14 24.500h13l-2.500 5H17z" fill="#fff" stroke="none" transform="rotate(-20 21 27)"/>`),
  fuel: badge("#1c5f9e", `<path d="M15.500 39V22.500h9V39zM24.500 28h2.500v7.500a1.700 1.700 0 0 0 3.400 0V26l-3-3" fill="none" stroke="#fff" stroke-width="2"/><path d="M17.500 24.500h5v4h-5z" fill="#fff" stroke="none"/>`),
  pumpout: badge("#1c5f9e", `<path d="M18 38.500V22h5.500a5 5 0 0 1 0 10.500H18" fill="none" stroke="#fff" stroke-width="3"/>`),
  anchorage: `<path d="M22 22v17M16 26h12M13 32c1 5 4.500 7 9 7s8-2 9-7M22 22a2.800 2.800 0 1 1 .01 0" fill="none" stroke="#fff" stroke-width="5.500"/><path d="M22 22v17M16 26h12M13 32c1 5 4.500 7 9 7s8-2 9-7M22 22a2.800 2.800 0 1 1 .01 0" fill="none" stroke="${MAGENTA}" stroke-width="2.400"/>`,
  rock: `<circle cx="22" cy="30" r="9" fill="rgba(255,255,255,.75)" stroke="${K}" stroke-width="1.300" stroke-dasharray="1.500 2.200"/><path d="M22 24.500v11M16.500 30h11" stroke="${K}" stroke-width="2"/>`,
  wreck: `<ellipse cx="22" cy="30" rx="12" ry="7.500" fill="rgba(255,255,255,.75)" stroke="${K}" stroke-width="1.300" stroke-dasharray="1.500 2.200"/><path d="M13.500 30h17M17.500 27v6M22 25.500v9M26.500 27v6" stroke="${K}" stroke-width="1.800"/>`,
  obstruction: `<circle cx="22" cy="30" r="8" fill="rgba(255,255,255,.75)" stroke="${K}" stroke-width="1.600" stroke-dasharray="1.500 2.200"/><circle cx="22" cy="30" r="2.200" fill="${K}" stroke="none"/>`,
  unknown: `<circle cx="22" cy="30" r="5" fill="rgba(255,255,255,.8)" stroke="${INK}" stroke-width="1.400"/><circle cx="22" cy="30" r="1.400" fill="${INK}" stroke="none"/>`,
};
SIGNS.berth = SIGNS.anchorage;
SIGNS.noanchor = `${SIGNS.anchorage}<path d="M12 40 32 20" stroke="${R}" stroke-width="3"/>`;
const SIGN_MIDDLE = 30;
/** Signs are centred on their place. Everything else stands on it, so it's moved up by this much. */
export const isSign = (kind: Kind) => kind in SIGNS;
export const LIFT = HEIGHT / 2 - FOOT;

/** Draws a symbol from its name, which symbolOf in aids.ts makes: what it stands on, its kind, its topmark and the colour of its light. */
export function navSvg(icon: string, size = 1): string {
  const [, own, kind, top, lit] = icon.split("/") as [string, Form, Kind, NonNullable<More["top"]> | "", string];
  const form = kind === "moorings" ? "mooring" : own;
  const frame = (draw: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH * size}" height="${HEIGHT * size}" viewBox="0 0 ${WIDTH} ${HEIGHT}" stroke="${INK}" stroke-width="1.300" stroke-linejoin="round" stroke-linecap="round" fill="none">${draw}</svg>`;
  if (SIGNS[kind]) return frame(`<g transform="translate(0 ${HEIGHT / 2 - SIGN_MIDDLE})">${SIGNS[kind]}</g>`);
  if (form === "major" || ((form === "light" || form === "pile") && (kind === "light" || kind === "sector"))) {
    const r = form === "major" ? 9 : 6.5;
    return frame(`${flare(lit, 24, FOOT - 4)}<path d="${star(22, FOOT, r)}" fill="#fff" stroke="#fff" stroke-width="3.500"/><path d="${star(22, FOOT, r)}" fill="${kind === "sector" ? MAGENTA : K}" stroke="none"/><circle cx="22" cy="${FOOT}" r="1.500" fill="#fff" stroke="none"/>`);
  }
  if (form === "board") {
    const fill = BANDS[kind]?.[0] ?? W;
    return frame(kind === "special" ? `<g transform="translate(0 29.500)">${TOPS.special}</g>` : `<path d="${kind === "stbd" ? up(22, FOOT - 0.5, 8) : "M15 33.500h14v14H15z"}" fill="${fill}" stroke="#fff" stroke-width="1.600"/>`);
  }
  const body = BODIES[form] ?? BODIES.pile!, bands = BANDS[kind] ?? [W], sideways = kind === "safe";
  const stops = bands.map((c, i) => `<stop offset="${i / bands.length}" stop-color="${c}"/><stop offset="${(i + 1) / bands.length}" stop-color="${c}"/>`).join("");
  const mark = kind === "lead" ? `<path d="${top === "down" ? down(22, 11, 6.5) : top === "square" ? "M16 5h12v12H16z" : up(22, 11, 6.5)}" fill="#f26a1b"/>`
    : TOPS[kind] ?? (top === "top" ? `<path d="${kind === "port" ? "M17.500 7h9v8h-9z" : up(22, 11)}" fill="${bands[0]}"/>` : "");
  const floats = !["pile", "pole", "lead", "light"].includes(form);
  return frame(`<defs><linearGradient id="b" x1="0" y1="0" x2="${sideways ? 1 : 0}" y2="${sideways ? 0 : 1}">${stops}</linearGradient></defs>
    ${lit ? flare(lit, 27, 21) : ""}
    <path d="${body}" stroke="rgba(255,255,255,.9)" stroke-width="4"/><path d="${body}" fill="url(#b)"/>${form === "mooring" ? `<circle cx="22" cy="21.500" r="2.300" fill="#fff"/>` : mark}
    <path d="M${floats ? 9 : 14} ${floats ? 38 : 41}h${floats ? 26 : 16}"/><circle cx="22" cy="${FOOT}" r="2.500" fill="#fff"/>`);
}
export const navUrl = (icon: string, size?: number) => `data:image/svg+xml,${encodeURIComponent(navSvg(icon, size))}`;
