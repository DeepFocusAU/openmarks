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
  /** In metres, as recorded by a person. Any of these left out of a change stay as they are. */
  depth?: number | null;
  notes?: string;
  /** Web addresses. */
  links?: string[];
  extra?: Detail[];
}
/** Anything else worth keeping about a mark, such as a name of "Bottom" with a value of "Sand". */
export interface Detail { name: string; value: string }
export interface Mark extends Required<MarkInput> {
  id: number;
  photoIds: number[];
  documents: MarkDocument[];
  /** Who shared it. Only set on a mark that belongs to someone else, which can be looked at but not changed. */
  owner?: string;
  createdAt: string;
  updatedAt: string;
}
export interface Collection {
  id: number;
  name: string;
  description: string;
  /** For the symbols and names of its marks on the chart, such as #ff8800. Null uses the usual colours. */
  color: string | null;
  labelColor: string | null;
  /** The "Unsorted" collection, which catches marks that belong nowhere else. */
  isDefault: boolean;
  /** Who shared it. Only set on a collection that belongs to someone else. */
  owner?: string;
}
export type ItemKind = "mark" | "collection";
/** What other people have shared with this person. */
export interface SharedItems { marks: Mark[]; collections: Collection[] }
/** Who can see one of this person's own marks or collections. */
export interface Share { kind: ItemKind; id: number; everyone: boolean; users: number[] }
export interface Sharing { people: { id: number; username: string }[]; shares: Share[]; links: PublicLink[] }
/** Lets anyone who has the token look at one mark, without a login. */
export interface PublicLink { mark: number; token: string }
/** What a public link shows. It leaves out who made the mark, where it came from and the collections it's in. */
export interface PublicMark extends Pick<Mark, "name" | "type" | "lat" | "lng" | "description" | "confirmed" | "photoIds" | "documents"> {
  depth: { elevation: number | null; source: string | null };
}
/** Colours left out of a change stay as they are. */
export interface CollectionInput { name: string; description: string; color?: string | null; labelColor?: string | null }
export const EXPORT_FORMATS = ["gpx", "kml", "kmz"] as const;
/** What a depth file is measured in, and how many metres each is. */
export const DEPTH_UNITS = { m: 1, cm: 0.01, mm: 0.001, ft: 0.3048 } as const;
export type DepthUnit = keyof typeof DEPTH_UNITS;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

export interface DepthSample {
  /** Metres relative to the source's datum; negative is below it. Null where there is no data. */
  elevation: number | null;
  source: string | null;
}
export interface ChartLayer {
  id: string;
  name: string;
  attribution: string;
  datum: string;
  kind: "depth" | "image";
  maxzoom: number;
  bounds: [number, number, number, number];
  /** When it was loaded through the app. Null for a file placed in the data folder by hand. */
  added: string | null;
}
export interface LayerJob {
  id: string;
  name: string;
  /** From 0 to 1. */
  progress: number;
  error: string | null;
}
export interface LayerStatus {
  layers: ChartLayer[];
  jobs: LayerJob[];
  maxzoom: number;
  version: number;
}
export interface ImportResult {
  added: number;
  skipped: number;
  ignored: number;
  photos: number;
}
/** Everything a phone keeps a copy of. */
export interface SyncState {
  /** Different for every OpenMarks database, so that two are never mixed up. */
  library: string;
  marks: Mark[];
  collections: Collection[];
  layers: ChartLayer[];
}
export interface Device { id: number; name: string; createdAt: string; seenAt: string }
/** How a trip to Google ended. */
export type GoogleOutcome = "connected" | "unconnected" | "uninvited" | "off" | "taken" | "cancelled" | "expired" | "offline" | "secret" | "failed";
/** A named place from the built-in list. */
export interface Place { name: string; kind: string; near: string; lat: number; lng: number }
export interface Me { username: string; admin?: boolean }
export interface Person { id: number; username: string; email: string | null; admin: boolean; active: boolean; marks: number }
/** The token is null for an invite made before links could be shown again. */
export interface PendingInvite { id: number; note: string; expiresAt: number; token: string | null }
/** A file attached to a mark. */
export interface MarkDocument { id: number; name: string; mime: string; size: number }

export const copyName = (name: string) => `${name.slice(0, 195)}-copy`;
