import { distance } from "./geo.ts";
import type { Place } from "./types.ts";

/** "St. Peter's" and "st peters" should find each other. */
export const plain = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f'’.]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export type PlaceList = (Place & { key: string })[];
/** Reads the unzipped contents of server/places/au.tsv.gz. */
export const readPlaces = (tsv: string): PlaceList =>
  tsv.trimEnd().split("\n").map((line) => {
    const [name, kind, near, lat, lng] = line.split("\t") as [string, string, string, string, string];
    return { name, kind, near, lat: Number(lat), lng: Number(lng), key: plain(name) };
  });

/** Finds places by name. Better matches come first, then those closest to `from`. A nearby town can be added: "shark point clovelly". */
export function findPlaces(places: PlaceList, text: string, from: { lat: number; lng: number } | null, limit = 8): Place[] {
  const q = plain(text), words = q.split(" ");
  if (q.length < 2) return [];
  const hits: { place: Place; rank: number; far: number }[] = [];
  for (const { key, ...place } of places) {
    let rank: number;
    if (key === q) rank = 0;
    else if (key.startsWith(q)) rank = 1;
    else if (` ${key}`.includes(` ${q}`)) rank = 2;
    else {
      const context = ` ${key} ${plain(place.near)}`;
      if (!` ${key}`.includes(` ${words[0]!}`) || !words.every((w) => context.includes(` ${w}`))) continue;
      rank = 2;
    }
    hits.push({ place, rank, far: from ? distance([from.lng, from.lat], [place.lng, place.lat]) : 0 });
  }
  // Someone looking at Sydney wants the Long Reef there, so an exact name far away doesn't beat a good match close by.
  const near = (h: { far: number }) => (h.far < 100_000 ? 0 : 1);
  return hits.sort((a, b) => near(a) - near(b) || a.rank - b.rank || a.far - b.far).slice(0, limit).map((h) => h.place);
}
