export const MARK_TYPES = ["dive site", "reef", "wreck", "spear", "other"] as const;
export type MarkType = (typeof MARK_TYPES)[number];

export interface MarkInput {
  name: string;
  type: MarkType;
  lat: number;
  lng: number;
  description: string;
  origin: string;
  confirmed: boolean;
  collectionIds: number[];
}
export interface Mark extends MarkInput {
  id: number;
  photoIds: number[];
  createdAt: string;
  updatedAt: string;
}
export interface Collection {
  id: number;
  name: string;
  description: string;
  /** The "Unsorted" collection, which catches marks that belong nowhere else. */
  isDefault: boolean;
}
export const EXPORT_FORMATS = ["gpx", "kml", "kmz"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

export interface DepthSample {
  /** Metres relative to the source's datum; negative is below it. Null where there is no data. */
  elevation: number | null;
  source: string | null;
}
export interface DepthSource {
  id: string;
  name: string;
  attribution: string;
  datum: string;
  maxzoom: number;
  bounds: [number, number, number, number];
}
export interface ImportResult {
  added: number;
  skipped: number;
  ignored: number;
  photos: number;
}
