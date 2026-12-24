import type { MarkType } from "../../shared/types.ts";

/** Each type has its own shape as well as its own colour, so neither has to be read alone. */
export const GLYPHS: Record<MarkType, { color: string; draw: string }> = {
  // Diver-down flag
  "dive site": { color: "#c8281e", draw: `<path d="M9.500 9h13v10.500h-13zM9.500 9v15" stroke="INK" stroke-width="1.800" fill="INK"/><path d="M10 9.600 22 19" stroke="BASE" stroke-width="2.600"/>` },
  // Stepped reef
  reef: { color: "#1d7a4c", draw: `<path d="M7.500 21.500c1.500-5 3.200-6.500 4.700-6.500 1.300 0 1.600-4.500 4-4.500s2.600 5.500 4 5.500c1.500 0 3 1.500 4.300 5.500z" fill="INK"/>` },
  // Sinking hull
  wreck: { color: "#26323d", draw: `<g transform="rotate(-18 16 16)"><path d="M7 16.500h18l-3 5.500H10z" fill="INK"/><path d="M13 16V9.500M13 10.500l5 5" stroke="INK" stroke-width="1.900"/></g>` },
  // Spear
  spear: { color: "#c25a00", draw: `<path d="M9 23 21 11" stroke="INK" stroke-width="2.200" stroke-linecap="round"/><path d="M24 8l-1.600 7.300-5.700-5.700z" fill="INK"/><path d="M12.200 15.800l4 4" stroke="INK" stroke-width="1.700" stroke-linecap="round"/>` },
  other: { color: "#5b6b78", draw: `<circle cx="16" cy="16" r="4.200" fill="INK"/>` },
};

export const typeLabel = (t: MarkType) => t[0]!.toUpperCase() + t.slice(1);

/** Whether dark ink reads better than white on this colour. */
export const isLight = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
  return r * 0.299 + g * 0.587 + b * 0.114 > 165;
};

/** Confirmed marks are solid. Unconfirmed marks are an outline. */
export function symbolSvg(type: MarkType, confirmed: boolean, size = 32, own?: string | null): string {
  const { draw } = GLYPHS[type], color = own ?? GLYPHS[type].color, light = isLight(color);
  // A pale colour needs a dark symbol, and a dark edge to show against the white.
  const edge = light ? "#26323d" : color, ink = confirmed ? (light ? "#26323d" : "#fff") : edge, base = confirmed || light ? color : "#fff";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 32 32" fill="none">
    <circle cx="16" cy="16" r="15" fill="#fff"/>
    <circle cx="16" cy="16" r="12.600" fill="${base}" stroke="${confirmed || !light ? color : edge}" stroke-width="2" ${confirmed ? "" : 'stroke-dasharray="3.400 2.200"'}/>
    ${draw.replaceAll("INK", ink).replaceAll("BASE", base)}</svg>`;
}
export const symbolUrl = (type: MarkType, confirmed: boolean, size?: number, own?: string | null) =>
  `data:image/svg+xml,${encodeURIComponent(symbolSvg(type, confirmed, size, own))}`;
