import type { MarkDocument } from "../../../shared/types.ts";
import { BLANK, type Category, type First, type Look, type Outcome, type Survey, type SurveyFields, type Target, type TargetFields } from "../../shared/types.ts";
import type { Result } from "./data/load.ts";

/**
 * This browser's or phone's copy of the database, kept between visits. Only what has changed since is fetched, so a hundred thousand targets open at once.
 * Changes are shown straight away and then sent. On a phone without a connection they wait here, in order, until there is one.
 */
export interface Dataset { id: number; surveyId: number; name: string; kind: "depth" | "value" | "image"; state: "loading" | "ready"; bytes: number; createdAt: string; createdBy: string; boundary: Result["boundary"] | null; facts: Result["facts"] & { look?: Look } }
type Row = [id: number, name: string, lat: number, lng: number, depth: number | null, category: number | null, group: number | null, kind: number | null, survey: number | null, source: string, ranking: number, outcome: Outcome, notWreck: number,
  description: string, notes: string, links: string[], extra: TargetFields["extra"], first: First | [], createdAt: string, updatedAt: string, createdBy: string, updatedBy: string, photos: number[], documents: MarkDocument[], published: string | null];
interface Page { library: string; restart?: true; rev: number; next: [number, number] | null; targets: (Row | [number, null])[]; total?: number; categories?: Category[]; surveys?: Survey[]; datasets?: Dataset[]; gone?: [string, number][] }

export interface Change { id: number; set: Partial<TargetFields & { deleted: boolean }> }
interface Sent { batch: number; changed: number; conflicts: { id: number; name: string; fields: string[] }[]; missing: number[] }
export type NewTarget = Pick<TargetFields, "name" | "lat" | "lng"> & Partial<TargetFields> & { from?: First; createdAt?: string };
type Op = { key: string; at: string } & (
  | { op: "add"; ids: number[]; targets: NewTarget[] }
  | { op: "change"; changes: (Change & { was: Partial<TargetFields> })[] }
  | { op: "photo"; target: number; file: Blob }
  | { op: "document"; target: number; file: Blob; name: string }
);
type NewOp = Op extends infer O ? (O extends Op ? Omit<O, "key" | "at"> : never) : never;

/** Where the copy is kept between visits. */
export interface Shelf {
  load(): Promise<{ targets: Target[]; rest: Rest | undefined }>;
  /** `targets` are the ones to put, or to take away when null. `whole` replaces everything. */
  save(rest: Rest, targets: Map<number, Target | null>, whole: boolean): Promise<void>;
}
export interface Rest { library: string | null; rev: number; categories: Category[]; surveys: Survey[]; datasets: Dataset[]; ops: Op[]; ids: [number, number][]; notices: string[]; count: number }
export interface Net { json<T>(method: string, path: string, body?: unknown): Promise<T>; passing(e: unknown): boolean }

const MANY = 1000;
const FIELD_NAMES: Record<string, string> = { lat: "position", lng: "position", categoryId: "category", groupId: "category", kindId: "category", surveyId: "survey", notWreck: "result", outcome: "result", extra: "extra details", links: "web links" };
const target = (r: Row): Target => ({
  id: r[0], name: r[1], lat: r[2], lng: r[3], depth: r[4], categoryId: r[5], groupId: r[6], kindId: r[7], surveyId: r[8], source: r[9], ranking: r[10], outcome: r[11], notWreck: !!r[12], description: r[13], notes: r[14], links: r[15], extra: r[16],
  first: Array.isArray(r[17]) ? {} : r[17], createdAt: r[18], updatedAt: r[19], createdBy: r[20], updatedBy: r[21], photoIds: r[22], documents: r[23], publishedAt: r[24],
});
const chunks = <T>(list: T[], n = MANY) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, (i + 1) * n));
const same = (a: unknown, b: unknown) => a === b || (typeof a === "object" && JSON.stringify(a) === JSON.stringify(b));

export type Phase = "idle" | "syncing" | "offline" | "signedOut" | "failed";
export class Library {
  /** As the server last said. */
  private base = new Map<number, Target>();
  /** The same with this copy's own changes that are still on their way. */
  private seen = new Map<number, Target>();
  private sorted: Target[] | null = null;
  categories = new Map<number, Category>();
  surveys = new Map<number, Survey>();
  datasets = new Map<number, Dataset>();
  private ops: Op[] = [];
  /** The server's number for each target that was made here. */
  private ids = new Map<number, number>();
  notices: string[] = [];
  private lib: string | null = null;
  private rev = 0;
  private count = 0;
  private dirty = new Map<number, Target | null>();
  private whole = false;
  private saving: Promise<void> = Promise.resolve();
  phase: Phase = "idle";
  message: string | null = null;
  /** While a first copy is on its way: how many targets there are, and how many have come. */
  fetching: { done: number; total: number } | null = null;
  syncedAt = 0;
  version = 0;
  private readonly watchers = new Set<() => void>();
  user = "";

  /** `patient` keeps changes for later when the server can't be reached. Otherwise they're put back, and the person is told. */
  constructor(private readonly shelf: Shelf, private readonly net: Net, private readonly patient: boolean) {}

  watch = (fn: () => void) => {
    this.watchers.add(fn);
    return () => void this.watchers.delete(fn);
  };
  private changed(list = false) {
    if (list) this.sorted = null;
    if (this.holding && Date.now() - this.told < 3000) return;
    this.told = Date.now();
    this.version++;
    for (const w of this.watchers) w();
  }
  private holding = 0;
  private told = 0;
  /** Drawing tens of thousands of targets again after every thousand would take longer than the work itself, so it's done now and then, and at the end. */
  private async many<T>(count: number, work: () => Promise<T>): Promise<T> {
    if (count <= MANY) return work();
    this.holding++;
    this.told = Date.now();
    try {
      return await work();
    } finally {
      this.holding--;
      this.changed(true);
    }
  }
  get targets(): Target[] {
    if (this.sorted) return this.sorted;
    // So that 2 comes before 10.
    const keyed = Array.from(this.seen.values(), (t) => [t.name.toLowerCase().replace(/\d+/g, (n) => n.padStart(6, "0")), t] as const);
    keyed.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1].id - b[1].id));
    return (this.sorted = keyed.map((k) => k[1]));
  }
  /** Finds a target by its number, also by the one it had before the server gave it another. */
  get(id: number) {
    return this.seen.get(this.where(id));
  }
  where = (id: number) => (id < 0 && !this.seen.has(id) ? this.ids.get(id) ?? id : id);
  get pending() {
    return this.ops.reduce((n, o) => n + (o.op === "add" ? o.targets.length : o.op === "change" ? o.changes.length : 1), 0);
  }

  async open() {
    const { targets, rest } = await this.shelf.load();
    if (rest) {
      this.base = new Map(targets.map((t) => [t.id, t]));
      this.take(rest);
      this.show();
    }
    this.changed(true);
  }
  private take(r: Rest) {
    [this.lib, this.rev, this.ops, this.count, this.notices] = [r.library, r.rev, r.ops, r.count, r.notices];
    this.ids = new Map(r.ids);
    this.categories = new Map(r.categories.map((c) => [c.id, c]));
    this.surveys = new Map(r.surveys.map((s) => [s.id, s]));
    this.datasets = new Map(r.datasets.map((d) => [d.id, d]));
  }
  private save() {
    const rest: Rest = { library: this.lib, rev: this.rev, categories: [...this.categories.values()], surveys: [...this.surveys.values()], datasets: [...this.datasets.values()], ops: this.patient ? [...this.ops] : [], ids: this.patient ? [...this.ids] : [], notices: this.notices, count: this.count };
    const [dirty, whole] = [this.dirty, this.whole];
    [this.dirty, this.whole] = [new Map(), false];
    // A browser that refuses storage still works. It only has to fetch everything again the next time.
    const next = this.saving.then(() => this.shelf.save(rest, dirty, whole));
    this.saving = next.catch((e: Error) => console.warn("The copy in this browser couldn't be saved", e));
    return this.patient ? next : this.saving;
  }
  async clear() {
    await this.running?.catch(() => {});
    this.base.clear();
    this.take({ library: null, rev: 0, categories: [], surveys: [], datasets: [], ops: [], ids: [], notices: [], count: 0 });
    this.show();
    this.whole = true;
    await this.save();
    this.changed(true);
  }
  /** Works out what's shown, for these targets or for all of them. */
  private show(ids?: Iterable<number>) {
    if (!ids) this.seen = new Map(this.base);
    else for (const id of ids) {
      const b = this.base.get(id);
      if (b) this.seen.set(id, b);
      else this.seen.delete(id);
    }
    const only = ids && new Set(ids), gone = new Map<number, Target>();
    for (const o of this.ops) {
      if (o.op === "add") o.targets.forEach(({ from, createdAt, ...t }, i) => {
        const id = o.ids[i]!;
        // Once it has arrived from the server, that one is shown instead.
        if ((only && !only.has(id)) || this.base.has(this.ids.get(id) ?? 0)) return;
        this.seen.set(id, { ...BLANK, ...t, id, first: { name: t.name, lat: t.lat, lng: t.lng, ...from }, createdAt: createdAt ?? o.at, updatedAt: o.at, createdBy: this.user, updatedBy: this.user, photoIds: [], documents: [], publishedAt: null });
      });
      else if (o.op === "change") for (const c of o.changes) {
        const id = this.where(c.id), t = !only || only.has(id) ? this.seen.get(id) ?? (c.set.deleted === false ? gone.get(id) : undefined) : undefined;
        if (!t) continue;
        const { deleted, ...set } = c.set;
        if (deleted) gone.set(id, t), this.seen.delete(id);
        else this.seen.set(id, { ...t, ...set, updatedAt: o.at, updatedBy: this.user });
      }
    }
    this.sorted = null;
  }

  /** Completes a change the way the server will, so that what's shown in the meantime is right. */
  private complete(t: Target, set: Change["set"]): Change["set"] {
    const out = { ...set };
    if ("categoryId" in out && out.categoryId !== t.categoryId) for (const [field, level] of [["groupId", 2], ["kindId", 3]] as const) {
      if (field in out) continue;
      const name = this.categories.get(t[field] ?? 0)?.name.toLowerCase();
      out[field] = (name !== undefined && [...this.categories.values()].find((c) => c.parentId === out.categoryId && c.level === level && c.name.toLowerCase() === name)?.id) || null;
    }
    if (out.outcome === "wreck" && !("notWreck" in out)) out.notWreck = false;
    if (out.notWreck && !("outcome" in out) && t.outcome === "wreck") out.outcome = "";
    return out;
  }

  /** Makes targets. Returns their numbers, which for now are this copy's own. */
  async add(targets: NewTarget[], progress?: (done: number) => void): Promise<number[]> {
    return this.many(targets.length, async () => {
      const all: number[] = [];
      let done = 0;
      for (const part of chunks(targets)) {
        const ids = part.map(() => -++this.count);
        await this.submit({ op: "add", ids, targets: part }, ids);
        all.push(...ids);
        progress?.((done += part.length));
      }
      return all.map(this.where);
    });
  }
  /** The changes that would put these back as they are now, for a phone, which can't ask the server to while it's away from it. */
  back(changes: Change[]): Change[] {
    return changes.flatMap((c) => {
      const t = this.get(c.id), set: Record<string, unknown> = {};
      if (!t) return [];
      const next = this.complete(t, c.set);
      for (const k of Object.keys(next) as (keyof typeof next)[]) if (k === "deleted") set[k] = false;
      else if (!same(next[k], t[k])) set[k] = t[k];
      return Object.keys(set).length ? [{ id: t.id, set: set as Change["set"] }] : [];
    });
  }
  /** Changes targets. Returns the batches it took, for undoing it. */
  async change(changes: Change[], progress?: (done: number) => void): Promise<number[]> {
    const batches: number[] = [];
    const real = changes.flatMap((c) => {
      const t = this.get(c.id);
      if (!t) return c.set.deleted === false ? [{ id: this.where(c.id), set: c.set, was: {} }] : [];
      const set = this.complete(t, c.set), was: Record<string, unknown> = {};
      for (const k of Object.keys(set) as (keyof typeof set)[]) {
        if (k !== "deleted" && same(set[k], t[k])) delete set[k];
        else if (k !== "deleted") was[k] = t[k];
      }
      return Object.keys(set).length ? [{ id: t.id, set, was: was as Partial<TargetFields> }] : [];
    });
    let done = 0;
    return this.many(real.length, async () => {
      for (const part of chunks(real)) {
        const r = await this.submit({ op: "change", changes: part }, part.map((c) => c.id));
        if (r) batches.push(r);
        progress?.((done += part.length));
      }
      return batches;
    });
  }
  async undo(batches: number[]) {
    await this.many(batches.length * MANY, async () => {
      for (const b of [...batches].reverse()) this.tell(await this.net.json<Sent>("POST", "/api/undo", { batch: b }));
      await this.sync();
    });
  }
  addPhoto = (target: number, file: Blob) => this.submit({ op: "photo", target, file }, []);
  addDocument = (target: number, file: File) => this.submit({ op: "document", target, file, name: file.name }, []);

  private async submit(o: NewOp, ids: number[]): Promise<number | null> {
    const op = { ...o, key: crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`, at: new Date().toISOString() } as Op;
    this.ops.push(op);
    this.show(ids);
    this.changed(true);
    if (this.patient) {
      await this.save();
      void this.sync();
      return null;
    }
    // One thing at a time, so that nothing is fetched half way through.
    const send = this.sending.then(async () => {
      try {
        return await this.send(op);
      } finally {
        this.ops = this.ops.filter((x) => x !== op);
      }
    });
    this.sending = send.catch(() => {});
    try {
      return await send;
    } catch (e) {
      this.show(ids);
      this.changed(true);
      throw e;
    }
  }
  private sending: Promise<unknown> = Promise.resolve();
  /** Hands one change to the server. The copy here is brought up to date before the change is let go, so nothing jumps back in between. */
  private async send(o: Op): Promise<number | null> {
    let batch: number | null = null;
    if (o.op === "add") {
      const known = o.targets.map((t) => ({ ...t }));
      const { ids } = await this.net.json<{ ids: number[] }>("POST", "/api/targets", { key: o.key, targets: known });
      ids.forEach((id, i) => this.ids.set(o.ids[i]!, id));
    } else if (o.op === "change") {
      const r = await this.net.json<Sent>("PUT", "/api/targets", { key: o.key, changes: o.changes.map((c) => ({ ...c, id: this.where(c.id) })) });
      this.tell(r);
      batch = r.changed ? r.batch : null;
    } else {
      const q = new URLSearchParams({ key: o.key, ...(o.op === "document" && { name: o.name }) });
      await this.net.json("POST", `/api/targets/${this.where(o.target)}/${o.op}s?${q}`, o.file);
    }
    await this.fetch(o);
    return batch;
  }
  private tell(r: Sent) {
    if (r.conflicts.length) {
      const [c] = r.conflicts as [Sent["conflicts"][0]], what = [...new Set(c.fields.map((f) => FIELD_NAMES[f] ?? f))].join(" and ");
      this.notices.push(r.conflicts.length === 1 ? `Someone else had already changed the ${what} of ${c.name}, so theirs was kept.` : `Someone else had already changed ${r.conflicts.length} of these, so theirs were kept.`);
    }
    if (r.missing.length) this.notices.push(`${r.missing.length === 1 ? "One target" : `${r.missing.length} targets`} had already been deleted by someone else.`);
  }
  dismiss() {
    this.notices = [];
    void this.save();
    this.changed();
  }

  private running: Promise<void> | null = null;
  /** Sends what's waiting, then fetches what's new. */
  sync(): Promise<void> {
    return (this.running ??= this.round().finally(() => { this.running = null; }));
  }
  private async round() {
    this.phase = "syncing";
    this.changed();
    try {
      await this.sending;
      while (this.patient && this.ops.length) {
        const o = this.ops[0]!;
        try {
          await this.send(o);
        } catch (e) {
          if (this.net.passing(e) || (e as { status?: number }).status === 401 || (e as { status?: number }).status === 403) throw e;
          // The server will never take it, so it can't hold up the rest.
          this.notices.push(`One change couldn't be saved: ${(e as Error).message}`);
          if (this.ops[0] === o) this.ops.shift();
          this.show();
          this.changed(true);
          await this.save();
        }
      }
      await this.fetch();
      [this.phase, this.message, this.syncedAt] = ["idle", null, Date.now()];
    } catch (e) {
      [this.phase, this.message] = [this.net.passing(e) ? "offline" : (e as { status?: number }).status === 401 ? "signedOut" : "failed", (e as Error).message];
    }
    this.fetching = null;
    this.changed();
  }
  private fetchingNow: Promise<void> = Promise.resolve();
  /** `done` is a change the server has just taken, which can go once its effect has been fetched. */
  private fetch(done?: Op): Promise<void> {
    const next = this.fetchingNow.then(() => this.fetchAll(done));
    this.fetchingNow = next.catch(() => {});
    return next;
  }
  private async fetchAll(done?: Op) {
    const touched = new Set<number>(), since = this.rev;
    let next = "", to = "", fresh = false, all = 0, end = this.rev, anything = false;
    for (;;) {
      const p = await this.net.json<Page>("GET", `/api/changes?since=${fresh ? 0 : since}${to}${next}`);
      if (p.restart || (this.lib !== null && p.library !== this.lib)) {
        if (fresh) throw new Error("The server's answers don't make sense. Try again later.");
        // Another database, or this one put back to an earlier day. Its numbers mean something else now.
        this.lib = p.library;
        this.base.clear();
        this.categories.clear();
        this.surveys.clear();
        this.datasets.clear();
        [this.rev, this.whole, fresh, to, next] = [0, true, true, "", ""];
        continue;
      }
      this.lib = p.library;
      if (p.total !== undefined) all = p.total;
      for (const r of p.targets) {
        touched.add(r[0]);
        const t = r[1] === null ? null : target(r as Row);
        if (t) this.base.set(t.id, t);
        else this.base.delete(r[0]);
        this.dirty.set(r[0], t);
      }
      for (const c of p.categories ?? []) this.categories.set(c.id, c);
      for (const s of p.surveys ?? []) this.surveys.set(s.id, s);
      for (const d of p.datasets ?? []) this.datasets.set(d.id, d);
      for (const [kind, id] of p.gone ?? []) (kind === "category" ? this.categories : kind === "survey" ? this.surveys : this.datasets).delete(id);
      anything ||= p.targets.length + (p.categories?.length ?? 0) + (p.surveys?.length ?? 0) + (p.datasets?.length ?? 0) + (p.gone?.length ?? 0) > 0;
      end = p.rev;
      if (!p.next) break;
      [to, next] = [`&to=${p.rev}`, `&after=${p.next.join(".")}`];
      if (all > 5000) {
        this.fetching = { done: touched.size, total: all };
        this.changed();
      }
    }
    // Only now, so that a copy cut short is fetched again from the start.
    this.rev = end;
    if (done) this.ops = this.ops.filter((o) => o !== done);
    if (done?.op === "add") for (const id of done.ids) touched.add(id);
    if (this.whole || touched.size > 2000) this.show();
    else if (touched.size) this.show(touched);
    if (anything || done || this.whole) await this.save();
    if (anything || done) this.changed(touched.size > 0);
  }

  // The few things that are only done with a connection.

  async saveCategory(c: Partial<Category>, id?: number): Promise<number> {
    const r = await this.net.json<{ id?: number }>(id ? "PUT" : "POST", id ? `/api/categories/${id}` : "/api/categories", c);
    await this.fetch();
    return id ?? r.id!;
  }
  async deleteCategory(id: number) {
    await this.net.json("DELETE", `/api/categories/${id}`);
    await this.fetch();
  }
  async saveSurvey(s: Partial<SurveyFields>, id?: number): Promise<number> {
    const r = await this.net.json<{ id: number }>(id ? "PUT" : "POST", id ? `/api/surveys/${id}` : "/api/surveys", id ? s : { ...s, key: `${Date.now()}-${Math.random()}` });
    await this.fetch();
    return r.id;
  }
  async deleteSurvey(id: number) {
    await this.net.json("DELETE", `/api/surveys/${id}`);
    await this.fetch();
  }
  async editDataset(id: number, d: { name?: string; look?: Look }) {
    await this.net.json("PUT", `/api/datasets/${id}`, d);
    await this.fetch();
  }
  async deleteDataset(id: number) {
    await this.net.json("DELETE", `/api/datasets/${id}`);
    await this.fetch();
  }
  async deleteFile(kind: "photos" | "documents", id: number) {
    await this.net.json("DELETE", `/api/${kind}/${id}`);
    await this.fetch();
  }
  async addSurveyFile(kind: "photos" | "documents", survey: number, file: File) {
    await this.net.json("POST", `/api/surveys/${survey}/${kind}?name=${encodeURIComponent(file.name)}`, file);
    await this.fetch();
  }
  refresh = () => this.fetch();
}
