import { useSyncExternalStore } from "react";
import { api } from "../../../web/src/api.ts";
import type { DepthSample } from "../../../shared/types.ts";
import { Library } from "./library.ts";
import { surveyDepths } from "./map/chart.ts";
import { askJson, passing } from "./net.ts";
import { shelf } from "./shelf.ts";

export const library = new Library(shelf, { json: askJson, passing }, PHONE);
/** Draws the screen again whenever anything in the database changes. */
export const useLibrary = () => {
  useSyncExternalStore(library.watch, () => library.version);
  return library;
};

/** Everything that asks how deep it is gets the finest survey's answer first, and otherwise the chart's. */
const chartDepth = api.depth;
export const chartHas = { depth: false };
api.depth = async (points, signal) => {
  const found: DepthSample[] = await surveyDepths(points).catch(() => points.map(() => ({ elevation: null, source: null })));
  const left = found.flatMap((d, i) => (d.elevation === null ? [i] : []));
  if (left.length && chartHas.depth) {
    const more = await chartDepth(left.map((i) => points[i]!), signal);
    left.forEach((i, k) => { found[i] = more[k]!; });
  }
  signal?.throwIfAborted();
  return found;
};
