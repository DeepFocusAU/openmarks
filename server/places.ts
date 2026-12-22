import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { readPlaces, type PlaceList } from "../shared/places.ts";

let all: PlaceList | undefined;
/** The list is on this computer, so what people look for never leaves it. It's read on the first search. */
export const places = () => (all ??= readPlaces(gunzipSync(readFileSync(join(import.meta.dirname, "places", "au.tsv.gz"))).toString()));
