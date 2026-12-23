import { copyName, type ChartLayer, type Collection, type CollectionInput, type ItemKind, type Mark, type MarkDocument, type MarkInput, type SharedItems, type Sharing, type SyncState } from "../../../shared/types.ts";

/**
 * The phone's copy of the marks. It holds the website's version as last seen, plus the changes made here
 * since, in order. What the person sees is the two combined, so everything works without a connection.
 * The website is the master: where both changed the same thing, its version is kept and the person is told.
 *
 * Things made on the phone get negative numbers, which they keep here for good. `ids` says which number the
 * website gave them, so nothing on screen changes identity when a sync finishes.
 */

export interface Reply { status: number; body: string; etag?: string }
export interface Host {
  load(): Promise<string | null>;
  save(json: string): Promise<void>;
  /** Status 0 means the website couldn't be reached. */
  http(method: string, path: string, send?: { json?: unknown; file?: string; etag?: string }): Promise<Reply>;
}

type Kind = "m" | "p" | "d" | "c";
type Fields = Required<Omit<MarkInput, "collectionIds">>;
const FIELDS = ["name", "type", "lat", "lng", "description", "origin", "confirmed", "depth", "notes", "links", "extra"] as const satisfies (keyof Fields)[];
const LABELS: Record<string, string> = { name: "name", type: "type", lat: "position", description: "description", origin: "origin", confirmed: "confirmed", depth: "depth", notes: "notes", links: "web links", extra: "extra details" };
const LOOKS = ["name", "description", "color", "labelColor"] as const satisfies (keyof CollectionInput)[];

type Op = { n: number; at: string } & (
  | { op: "addMark"; id: number; key: string; input: MarkInput }
  | { op: "editMark"; id: number; set: Partial<Fields>; was: Partial<Fields>; add: number[]; remove: number[] }
  | { op: "deleteMark"; id: number; was: Fields }
  | ({ op: "addCollection"; id: number; key: string } & CollectionInput)
  | ({ op: "editCollection"; id: number; was: CollectionInput } & CollectionInput)
  | { op: "deleteCollection"; id: number }
  | { op: "addPhoto"; id: number; mark: number; key: string; file: string }
  | { op: "deletePhoto"; id: number }
  | { op: "addDocument"; id: number; mark: number; key: string; file: string; name: string; mime: string; size: number }
  | { op: "deleteDocument"; id: number }
);
type NewOp = Op extends infer O ? (O extends Op ? Omit<O, "n" | "at"> : never) : never;

export interface Notice { id: number; at: string; text: string }
interface Saved {
  library: string | null;
  etag: string | null;
  syncedAt: string | null;
  marks: Mark[];
  collections: Collection[];
  layers: ChartLayer[];
  ids: Record<string, [Kind, number]>;
  ops: Op[];
  notices: Notice[];
  /** What others share with this person. It is only ever replaced whole, so what they stop sharing goes. */
  shared: SharedItems & { etag: string | null };
  /** Who can see this person's own things, by the website's numbers. */
  sharing: Sharing;
  /** Counts everything made here, for numbering it. */
  count: number;
}
const EMPTY: Saved = { library: null, etag: null, syncedAt: null, marks: [], collections: [], layers: [], ids: {}, ops: [], notices: [], shared: { etag: null, marks: [], collections: [] }, sharing: { people: [], shares: [], links: [] }, count: 0 };

export type Phase = "idle" | "syncing" | "offline" | "signedOut" | "different" | "failed";
export interface SyncStatus { phase: Phase; pending: number; syncedAt: string | null; notices: Notice[]; message: string | null }

export class LibraryError extends Error {}
/** Ends a sync early. What is still waiting stays waiting. */
class Stop extends Error {
  phase: Phase;
  constructor(phase: Phase, message = "") {
    super(message);
    this.phase = phase;
  }
}

// Blanks stand in for what an older app or website left out.
const fieldsOf = (m: Omit<MarkInput, "collectionIds">): Fields => ({
  name: m.name, type: m.type, lat: m.lat, lng: m.lng, description: m.description, origin: m.origin, confirmed: m.confirmed,
  depth: m.depth ?? null, notes: m.notes ?? "", links: m.links ?? [], extra: m.extra ?? [],
});
const looksOf = (c: CollectionInput) => ({ name: c.name, description: c.description, color: c.color ?? null, labelColor: c.labelColor ?? null });
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
const differ = (a: Partial<Fields>, b: Partial<Fields>, keys: readonly (keyof Fields)[] = FIELDS) => keys.filter((k) => !same(a[k], b[k]));
const show = (m: Partial<Fields>, k: keyof Fields) =>
  k === "lat" ? `position ${m.lat!.toFixed(5)}, ${m.lng!.toFixed(5)}` : k === "confirmed" ? (m.confirmed ? "confirmed" : "not confirmed")
    : k === "depth" ? (m.depth === null ? "no depth" : `depth ${m.depth} m`) : k === "links" ? `web links ${m.links!.join(" ") || "blank"}`
    : k === "extra" ? `extra details ${m.extra!.map((d) => `${d.name}: ${d.value}`).join(", ") || "blank"}` : `${LABELS[k]} “${String(m[k]) || "blank"}”`;
const list = (parts: string[]) => (parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`);

export class Library {
  private s: Saved = structuredClone(EMPTY);
  private host: Host;
  private uuid: () => string;
  private running: Promise<void> | null = null;
  private again = false;
  private phase: Phase = "idle";
  private message: string | null = null;
  private writing: Promise<void> = Promise.resolve();
  private view: { marks: Mark[]; collections: Collection[] } | null = null;
  /** Called after anything changes. `data` is false when only the sync status did. */
  onChange: (data: boolean) => void = () => {};

  constructor(host: Host, uuid: () => string = () => crypto.randomUUID()) {
    this.host = host;
    this.uuid = uuid;
  }

  async open() {
    const text = await this.host.load();
    this.s = text ? { ...structuredClone(EMPTY), ...(JSON.parse(text) as Saved) } : structuredClone(EMPTY);
    this.view = null;
  }
  async clear() {
    await this.running?.catch(() => {});
    this.s = structuredClone(EMPTY);
    this.phase = "idle";
    await this.save();
  }
  /** Finishes only once the change is safely on the phone. */
  private save() {
    this.view = null;
    this.writing = this.writing.catch(() => {}).then(() => this.host.save(JSON.stringify(this.s)));
    return this.writing;
  }

  get status(): SyncStatus {
    return { phase: this.phase, pending: this.s.ops.length, syncedAt: this.s.syncedAt, notices: this.s.notices, message: this.message };
  }
  get layers() {
    return this.s.layers;
  }
  get marks() {
    return this.current().marks;
  }
  get collections() {
    return this.current().collections;
  }
  get shared(): SharedItems {
    const { marks, collections } = this.s.shared;
    return { marks, collections };
  }
  get sharing(): Sharing {
    const here = this.numbers(), { people, shares, links } = this.s.sharing;
    return { people, shares: shares.map((s) => ({ ...s, id: here(s.id, s.kind === "mark" ? "m" : "c") })), links: links.map((l) => ({ ...l, mark: here(l.mark, "m") })) };
  }
  /** Changes who can see something. Only the website can do this, so it needs a connection. */
  async share(kind: ItemKind, id: number, send: (websiteId: number) => Promise<unknown>) {
    if (this.remote(id) === null) await this.sync();
    const remote = this.remote(id);
    if (remote === null) throw new LibraryError(`This ${kind} has to reach your OpenMarks website before it can be shared. Connect and try again.`);
    await send(remote);
    await this.sync();
  }
  /** Every photo in use: its number here, and the website's number for it if it has one. */
  get photos(): { id: number; remote: number | null }[] {
    return [...this.marks, ...this.s.shared.marks].flatMap((m) => m.photoIds.map((id) => ({ id, remote: this.remote(id) })));
  }
  get documents(): { id: number; remote: number | null }[] {
    return [...this.marks, ...this.s.shared.marks].flatMap((m) => m.documents.map(({ id }) => ({ id, remote: this.remote(id) })));
  }
  private remote = (id: number): number | null => (id > 0 ? id : this.s.ids[id]?.[1] ?? null);

  /** Null for something the website doesn't have yet. */
  websiteId = (id: number) => this.remote(id);

  private current() {
    if (this.view) return this.view;
    const marks = new Map(this.s.marks.map((m) => [m.id, m]));
    let collections = this.s.collections;
    const home = collections.find((c) => c.isDefault)?.id;
    const settle = (ids: number[]) => (ids.length || home === undefined ? ids : [home]);
    for (const o of this.s.ops) {
      const m = "id" in o ? marks.get("mark" in o ? o.mark : o.id) : undefined;
      if (o.op === "addMark") marks.set(o.id, { ...fieldsOf(o.input), collectionIds: settle(o.input.collectionIds), id: o.id, photoIds: [], documents: [], createdAt: o.at, updatedAt: o.at });
      else if (o.op === "editMark" && m) marks.set(o.id, { ...m, ...o.set, collectionIds: settle(this.moved(m.collectionIds, o)), updatedAt: o.at });
      else if (o.op === "deleteMark") marks.delete(o.id);
      else if (o.op === "addCollection") collections = [...collections, { id: o.id, ...looksOf(o), isDefault: false }];
      else if (o.op === "editCollection") collections = collections.map((c) => (c.id === o.id ? { ...c, ...this.changes(o) } : c));
      else if (o.op === "deleteCollection") {
        collections = collections.filter((c) => c.id !== o.id);
        for (const x of marks.values()) if (x.collectionIds.includes(o.id)) marks.set(x.id, { ...x, collectionIds: settle(x.collectionIds.filter((c) => c !== o.id)) });
      } else if (o.op === "addPhoto" && m) marks.set(o.mark, { ...m, photoIds: [...m.photoIds, o.id] });
      else if (o.op === "addDocument" && m) marks.set(o.mark, { ...m, documents: [...m.documents, { id: o.id, name: o.name, mime: o.mime, size: o.size }] });
      else if (o.op === "deletePhoto") {
        for (const x of marks.values()) if (x.photoIds.includes(o.id)) marks.set(x.id, { ...x, photoIds: x.photoIds.filter((p) => p !== o.id) });
      }
      else if (o.op === "deleteDocument") {
        for (const x of marks.values()) if (x.documents.some((d) => d.id === o.id)) marks.set(x.id, { ...x, documents: x.documents.filter((d) => d.id !== o.id) });
      }
    }
    const order = new Intl.Collator("en", { sensitivity: "base" }).compare;
    return (this.view = {
      marks: [...marks.values()].sort((a, b) => order(a.name, b.name)),
      collections: [...collections].sort((a, b) => +a.isDefault - +b.isDefault || order(a.name, b.name)),
    });
  }
  /** What an edit to a collection changed, so that other changes made on the website survive. */
  private changes = (o: Op & { op: "editCollection" }): Partial<CollectionInput> => Object.fromEntries(LOOKS.filter((k) => k in o.was && !same(o[k], o.was[k])).map((k) => [k, o[k]]));
  private moved = (ids: number[], o: { add: number[]; remove: number[] }) => [...new Set([...ids, ...o.add])].filter((c) => !o.remove.includes(c));

  private async record(...ops: NewOp[]) {
    const at = new Date().toISOString();
    this.s.ops.push(...ops.map((o) => ({ ...o, n: ++this.s.count, at }) as Op));
    await this.save();
    this.onChange(true);
  }
  private newId = () => -++this.s.count;
  private mark(id: number): Mark {
    const m = this.marks.find((x) => x.id === id);
    if (!m) throw new LibraryError("That mark no longer exists.");
    return m;
  }
  private freeName(name: string, except?: number) {
    if (this.collections.some((c) => c.id !== except && c.name.toLowerCase() === name.toLowerCase())) throw new LibraryError("You already have a collection with that name.");
  }

  async saveMark(input: MarkInput, id?: number): Promise<Mark> {
    const clean: MarkInput = { ...fieldsOf({ ...(id === undefined ? {} : fieldsOf(this.mark(id))), ...input }), name: input.name.trim(), description: input.description.trim(), origin: input.origin.trim(), collectionIds: [...new Set(input.collectionIds)], notes: (input.notes ?? (id === undefined ? "" : this.mark(id).notes)).trim() };
    if (!clean.name) throw new LibraryError("Name is required.");
    if (id === undefined) {
      id = this.newId();
      await this.record({ op: "addMark", id, key: this.uuid(), input: clean });
    } else {
      const edit = this.edit(this.mark(id), clean);
      if (edit) await this.record(edit);
    }
    return this.mark(id);
  }
  /** Only what the person changed is sent, so edits to other parts of the same mark on the website survive. */
  private edit(m: Mark, input: MarkInput): NewOp | null {
    const next = { ...fieldsOf({ ...m, ...input }), collectionIds: input.collectionIds }, changed = new Set(differ(m, next));
    if (changed.has("lat") || changed.has("lng")) changed.add("lat").add("lng");
    const pick = (from: Fields) => Object.fromEntries([...changed].map((k) => [k, from[k]])) as Partial<Fields>;
    const add = next.collectionIds.filter((c) => !m.collectionIds.includes(c)), remove = m.collectionIds.filter((c) => !next.collectionIds.includes(c));
    if (!changed.size && !add.length && !remove.length) return null;
    return { op: "editMark", id: m.id, set: pick(next), was: pick(m), add, remove };
  }
  async deleteMark(id: number) {
    await this.record({ op: "deleteMark", id, was: fieldsOf(this.mark(id)) });
  }
  async bulk(c: { ids: number[]; addCollection?: number; removeCollection?: number; moveTo?: number; type?: Mark["type"]; confirmed?: boolean; delete?: boolean }) {
    const home = this.collections.find((x) => x.isDefault)?.id;
    const ops = [...new Set(c.ids)].flatMap((id): NewOp[] => {
      const m = this.mark(id);
      if (c.delete) return [{ op: "deleteMark", id, was: fieldsOf(m) }];
      let cols = m.collectionIds.filter((x) => x !== c.removeCollection);
      // Filing a mark somewhere takes it out of Unsorted.
      if (c.addCollection !== undefined) cols = [...new Set([...cols.filter((x) => x !== home || c.addCollection === home), c.addCollection])];
      if (c.moveTo !== undefined) cols = [c.moveTo];
      const edit = this.edit(m, { ...m, collectionIds: cols, type: c.type ?? m.type, confirmed: c.confirmed ?? m.confirmed });
      return edit ? [edit] : [];
    });
    if (ops.length) await this.record(...ops);
  }
  /** Copies marks with their photos and documents. `store` puts a copy of a file under its new number, and returns the file to send. */
  async copy(ids: number[], collection: number | undefined, store: (kind: "photos" | "documents", from: number, to: number) => Promise<string>): Promise<number[]> {
    const ops: NewOp[] = [], made: number[] = [];
    for (const id of new Set(ids)) {
      const m = this.mark(id), copy = this.newId();
      made.push(copy);
      ops.push({ op: "addMark", id: copy, key: this.uuid(), input: { ...fieldsOf(m), name: copyName(m.name), collectionIds: collection === undefined ? m.collectionIds : [collection] } });
      for (const p of m.photoIds) {
        const to = this.newId();
        ops.push({ op: "addPhoto", id: to, mark: copy, key: this.uuid(), file: await store("photos", p, to) });
      }
      for (const d of m.documents) {
        const to = this.newId();
        ops.push({ op: "addDocument", id: to, mark: copy, key: this.uuid(), file: await store("documents", d.id, to), name: d.name, mime: d.mime, size: d.size });
      }
    }
    // Recorded together, so that a file missing from the phone can't leave half the copies behind.
    if (ops.length) await this.record(...ops);
    return made;
  }
  async saveCollection(input: CollectionInput, id?: number): Promise<number> {
    const old = this.collections.find((c) => c.id === id), given = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));
    const next = looksOf({ ...old, ...given, name: input.name.trim(), description: input.description.trim() }), { name } = next;
    if (!name) throw new LibraryError("Name is required.");
    this.freeName(name, id);
    if (id === undefined) {
      id = this.newId();
      await this.record({ op: "addCollection", id, key: this.uuid(), ...next });
      return id;
    }
    if (!old || old.isDefault) throw new LibraryError("That collection can't be changed.");
    await this.record({ op: "editCollection", id, ...next, was: looksOf(old) });
    return id;
  }
  async deleteCollection(id: number) {
    if (this.collections.find((c) => c.id === id)?.isDefault !== false) throw new LibraryError("That collection can't be deleted.");
    await this.record({ op: "deleteCollection", id });
  }
  /** `store` keeps the picture on the phone under the number it's given, and returns the file to send later. */
  async addPhoto(mark: number, store: (id: number) => Promise<string>): Promise<number> {
    if (this.mark(mark).photoIds.length >= 50) throw new LibraryError("A mark can have up to 50 photos.");
    const id = this.newId();
    await this.record({ op: "addPhoto", id, mark, key: this.uuid(), file: await store(id) });
    return id;
  }
  deletePhoto(id: number) {
    return this.record({ op: "deletePhoto", id });
  }
  async addDocument(mark: number, about: { name: string; mime: string; size: number }, store: (id: number) => Promise<string>): Promise<MarkDocument> {
    if (!about.size) throw new LibraryError("That file is empty.");
    if (this.mark(mark).documents.length >= 50) throw new LibraryError("A mark can have up to 50 documents.");
    const id = this.newId();
    await this.record({ op: "addDocument", id, mark, key: this.uuid(), file: await store(id), ...about });
    return { id, ...about };
  }
  deleteDocument(id: number) {
    return this.record({ op: "deleteDocument", id });
  }
  async dismiss(id: number) {
    this.s.notices = this.s.notices.filter((n) => n.id !== id);
    await this.save();
    this.onChange(false);
  }

  /** Sends what is waiting and fetches what is new. A call during a sync makes it go round once more. */
  sync(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    return (this.running = this.run().finally(() => {
      this.running = null;
      this.onChange(false);
    }));
  }
  private async run() {
    this.phase = "syncing";
    this.message = null;
    this.onChange(false);
    try {
      do {
        this.again = false;
        await this.pull();
        while (this.s.ops.length) {
          await this.push(this.s.ops[0]!);
          this.onChange(true);
          if (this.s.ops.length === 0) await this.pull();
        }
        await this.pullSharing();
      } while (this.again);
      this.phase = "idle";
    } catch (e) {
      if (!(e instanceof Stop)) console.error("Sync failed", e);
      this.phase = e instanceof Stop ? e.phase : "failed";
      this.message = (e as Error).message || null;
    }
  }

  private async ask(method: string, path: string, send?: Parameters<Host["http"]>[2]): Promise<Reply & { error: string }> {
    const r = await this.host.http(method, path, send);
    if (r.status === 0) throw new Stop("offline");
    if (r.status === 401) throw new Stop("signedOut");
    let error = "";
    if (r.status >= 400) {
      // Something that isn't OpenMarks can answer at the same address, such as a hotel's Wi-Fi page.
      try { error = String((JSON.parse(r.body) as { error?: unknown }).error ?? ""); } catch { throw new Stop("offline"); }
      if (r.status >= 500 || r.status === 429 || r.status === 403) throw new Stop("failed", error);
    }
    return { ...r, error };
  }
  private parse<T>(body: string): T {
    try { return JSON.parse(body) as T; } catch { throw new Stop("offline"); }
  }

  private async pull() {
    const r = await this.ask("GET", "/api/sync", { etag: this.s.etag ?? undefined });
    if (r.status === 404) throw new Stop("failed", "The website needs an update before it can sync with this app.");
    this.s.syncedAt = new Date().toISOString();
    if (r.status === 304) return void (await this.save());
    const found = this.parse<SyncState>(r.body);
    if (!found.library || !Array.isArray(found.marks)) throw new Stop("offline");
    if (this.s.library && this.s.library !== found.library) throw new Stop("different");
    this.s.library = found.library;
    this.s.etag = r.etag ?? null;
    this.s.marks = found.marks.map(this.fromSite());
    const here = this.numbers();
    this.s.collections = found.collections.map((c) => ({ ...c, ...looksOf(c), id: here(c.id, "c") }));
    this.s.layers = found.layers;
    await this.save();
    this.onChange(true);
  }

  private async pullSharing() {
    const old = this.s.shared, r = await this.ask("GET", "/api/shared", { etag: old.etag ?? undefined });
    const mine = await this.ask("GET", "/api/shares");
    const next = { shared: old, sharing: this.s.sharing };
    // A website from before sharing answers 404.
    if (r.status === 404) next.shared = EMPTY.shared;
    else if (r.status !== 304) {
      const found = this.parse<SharedItems>(r.body);
      if (!Array.isArray(found.marks) || !Array.isArray(found.collections)) throw new Stop("offline");
      next.shared = { etag: r.etag ?? null, marks: found.marks.map((m) => ({ ...m, ...fieldsOf(m) })), collections: found.collections.map((c) => ({ ...c, ...looksOf(c) })) };
    }
    next.sharing = mine.status === 404 ? EMPTY.sharing : this.parse<Sharing>(mine.body);
    if (JSON.stringify(next) === JSON.stringify({ shared: old, sharing: this.s.sharing })) return;
    Object.assign(this.s, next);
    await this.save();
    this.onChange(true);
  }

  /** Website numbers to the ones used here. Marks, photos and collections are numbered separately there. */
  private numbers() {
    const back = new Map(Object.entries(this.s.ids).map(([id, [kind, remote]]) => [kind + remote, Number(id)]));
    return (id: number, kind: Kind) => back.get(kind + id) ?? id;
  }
  private fromSite() {
    const here = this.numbers();
    return (m: Mark): Mark => ({ ...m, ...fieldsOf(m), id: here(m.id, "m"), collectionIds: m.collectionIds.map((c) => here(c, "c")), photoIds: m.photoIds.map((p) => here(p, "p")), documents: m.documents.map((d) => ({ ...d, id: here(d.id, "d") })) });
  }

  private tell(text: string) {
    this.s.notices.push({ id: ++this.s.count, at: new Date().toISOString(), text });
  }
  /** Collections deleted on the website are left out, and the website files the mark under Unsorted if none remain. */
  private toSite(m: MarkInput) {
    const known = new Set(this.s.collections.map((c) => c.id));
    return { ...fieldsOf(m), collectionIds: m.collectionIds.filter((c) => known.has(c)).map((c) => this.remote(c)!) };
  }
  private put(mark: Mark) {
    const m = this.fromSite()(mark);
    this.s.marks = [...this.s.marks.filter((x) => x.id !== m.id), m];
  }

  /** Sends one change, then takes it off the list. If the phone stops in between, sending it again does no harm. */
  private async push(o: Op) {
    for (let tries = 0; !(await this.attempt(o)); tries++) {
      if (tries === 4) throw new Stop("failed", "A mark kept changing on the website. It will be tried again.");
      await this.pull();
    }
    this.s.ops = this.s.ops.filter((x) => x.n !== o.n);
    this.s.etag = null;
    await this.save();
  }
  /** False means the website changed in the meantime, so it needs another look first. */
  private async attempt(o: Op): Promise<boolean> {
    const on = (id: number) => this.s.marks.find((m) => m.id === id);
    const refused = (what: string, error: string) => this.tell(`${what} couldn't be saved on the website. ${error}`);
    switch (o.op) {
      case "addMark": {
        const r = await this.ask("POST", "/api/sync/marks", { json: { ...this.toSite(o.input), key: o.key, createdAt: o.at } });
        if (r.status < 300) {
          const mark = this.parse<Mark>(r.body);
          this.s.ids[o.id] = ["m", mark.id];
          this.put(mark);
        } else if (r.status !== 404) refused(`The mark ${list(FIELDS.filter((k) => k !== "lng").map((k) => show(o.input, k)))}`, r.error);
        return true;
      }
      case "editMark": {
        const now = on(o.id);
        if (!now) {
          this.tell(`A mark you changed here was deleted on the website, so it's gone here too. Your change was: ${list(differ(o.set, {}).filter((k) => k !== "lng").map((k) => show(o.set, k))) || "its collections"}.`);
          return true;
        }
        const keys = Object.keys(o.set) as (keyof Fields)[];
        const moved = keys.includes("lat") && (now.lat !== o.was.lat || now.lng !== o.was.lng) && (now.lat !== o.set.lat || now.lng !== o.set.lng);
        const lost = keys.filter((k) => (k === "lat" || k === "lng" ? moved : !same(now[k], o.was[k]) && !same(now[k], o.set[k])));
        const kept = Object.fromEntries(keys.filter((k) => !lost.includes(k)).map((k) => [k, o.set[k]])) as Partial<Fields>;
        const next: MarkInput = { ...fieldsOf(now), ...kept, collectionIds: this.moved(now.collectionIds, o) };
        const r = await this.ask("PUT", `/api/sync/marks/${this.remote(o.id)}`, { json: { ...this.toSite(next), unchangedSince: now.updatedAt } });
        if (r.status === 409 || r.status === 404) return false;
        if (r.status < 300) {
          this.put(this.parse<Mark>(r.body));
          if (lost.length) this.tell(`“${now.name}” was changed both here and on the website, and the website's version was kept. Yours was: ${list(lost.filter((k) => k !== "lng").map((k) => show(o.set, k)))}.`);
        } else refused(`Your change to “${now.name}”`, r.error);
        return true;
      }
      case "deleteMark": {
        const now = on(o.id);
        if (!now) return true;
        if (differ(now, o.was, FIELDS.filter((k) => k in o.was)).length) {
          this.tell(`You deleted “${o.was.name}” here, but it had been changed on the website, so it was kept.`);
          return true;
        }
        const r = await this.ask("DELETE", `/api/sync/marks/${this.remote(o.id)}?${new URLSearchParams({ unchangedSince: now.updatedAt })}`);
        if (r.status === 409) return false;
        if (r.status < 300 || r.status === 404) this.s.marks = this.s.marks.filter((m) => m.id !== o.id);
        else refused(`Deleting “${now.name}”`, r.error);
        return true;
      }
      case "addCollection": {
        const r = await this.ask("POST", "/api/sync/collections", { json: { key: o.key, ...looksOf(o) } });
        if (r.status >= 300) refused(`The collection “${o.name}”`, r.error);
        else {
          const { id } = this.parse<{ id: number }>(r.body);
          this.s.ids[o.id] = ["c", id];
          // One of the same name on the website is now this one, so marks here have to point at it.
          const swap = (c: number) => (c === id ? o.id : c);
          this.s.marks = this.s.marks.map((m) => ({ ...m, collectionIds: m.collectionIds.map(swap) }));
          for (const x of this.s.ops) {
            if (x.op === "addMark") x.input.collectionIds = x.input.collectionIds.map(swap);
            if (x.op === "editMark") [x.add, x.remove] = [x.add.map(swap), x.remove.map(swap)];
          }
          const old = this.s.collections.find((c) => c.id === id);
          this.s.collections = [...this.s.collections.filter((c) => c.id !== id && c.id !== o.id), { id: o.id, ...looksOf(old ?? o), isDefault: false }];
        }
        return true;
      }
      case "editCollection": {
        const now = this.s.collections.find((c) => c.id === o.id);
        if (!now) return true;
        const mine = this.changes(o), kept = Object.fromEntries(Object.entries(mine).filter(([k]) => same(now[k as "name"], o.was[k as "name"])));
        const next = { ...looksOf(now), ...kept };
        if (Object.entries(mine).some(([k, v]) => !same(next[k as "name"], v))) this.tell(`The collection “${now.name}” was changed both here and on the website, and the website's version was kept. Yours was “${o.name}”.`);
        const r = await this.ask("PUT", `/api/collections/${this.remote(o.id)}`, { json: next });
        if (r.status < 300) this.s.collections = this.s.collections.map((c) => (c.id === o.id ? { ...c, ...next } : c));
        else if (r.status !== 404) refused(`The new name “${o.name}” for the collection “${now.name}”`, r.error);
        return true;
      }
      case "deleteCollection": {
        if (!this.s.collections.some((c) => c.id === o.id)) return true;
        const r = await this.ask("DELETE", `/api/collections/${this.remote(o.id)}`);
        if (r.status >= 300 && r.status !== 404) return refused("Deleting a collection", r.error), true;
        const home = this.s.collections.find((c) => c.isDefault)!.id;
        this.s.collections = this.s.collections.filter((c) => c.id !== o.id);
        this.s.marks = this.s.marks.map((m) => {
          const left = m.collectionIds.filter((c) => c !== o.id);
          return { ...m, collectionIds: left.length ? left : [home] };
        });
        return true;
      }
      case "addPhoto":
      case "addDocument": {
        const now = on(o.mark), photo = o.op === "addPhoto", what = photo ? "A photo" : `The document “${o.name}”`;
        // Deleted here later on: there's nothing to add it to, and nothing to tell.
        const gone = () => { if (!this.s.ops.some((x) => x.op === "deleteMark" && x.id === o.mark)) this.tell(`${what} you added wasn't kept, because its mark was deleted on the website.`); };
        if (!now) return gone(), true;
        const query = new URLSearchParams(photo ? { key: o.key } : { key: o.key, name: o.name });
        const r = await this.ask("POST", `/api/sync/marks/${this.remote(o.mark)}/${photo ? "photos" : "documents"}?${query}`, { file: o.file });
        if (r.status < 300) {
          const made = this.parse<MarkDocument>(r.body);
          this.s.ids[o.id] = [photo ? "p" : "d", made.id];
          this.s.marks = this.s.marks.map((m) => (m.id !== o.mark ? m : photo ? { ...m, photoIds: [...m.photoIds, o.id] } : { ...m, documents: [...m.documents, { ...made, id: o.id }] }));
        } else if (r.status === 404) {
          // Either the mark was deleted there, or the file itself was after its first reply went missing.
          await this.pull();
          if (!on(o.mark)) gone();
        } else refused(`${what} for “${now.name}”`, r.error);
        return true;
      }
      case "deleteDocument": {
        const remote = this.remote(o.id);
        if (remote === null) return true;
        const r = await this.ask("DELETE", `/api/documents/${remote}`);
        if (r.status >= 300 && r.status !== 404) return refused("Deleting a document", r.error), true;
        this.s.marks = this.s.marks.map((m) => ({ ...m, documents: m.documents.filter((d) => d.id !== o.id) }));
        return true;
      }
      case "deletePhoto": {
        const remote = this.remote(o.id);
        if (remote === null) return true;
        const r = await this.ask("DELETE", `/api/photos/${remote}`);
        if (r.status >= 300 && r.status !== 404) return refused("Deleting a photo", r.error), true;
        this.s.marks = this.s.marks.map((m) => ({ ...m, photoIds: m.photoIds.filter((p) => p !== o.id) }));
        return true;
      }
    }
  }
}
