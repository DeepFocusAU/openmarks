import type { LayerStatus } from "../../../../shared/types.ts";
import { api, ApiError } from "../../../../web/src/api.ts";
import { findAccount, signIn, syncing } from "../../../../web/src/phone/api.ts";
import { maps, onAreaDone } from "../../../../web/src/phone/maps.ts";
import { native } from "../../../../web/src/phone/native.ts";
import { load, store } from "../../../../web/src/settings.ts";
import { askJson } from "../net.ts";
import { library } from "../store.ts";
import { surveys } from "./surveys.ts";

/** Makes the parts that OpenMarks' app shares work with OpenSurvey's database. Loaded before any screen is. */
interface Me { username: string; admin: boolean; canEdit: boolean }
const ME = "opensurvey.me", LAYERS = "opensurvey.phone-layers", SYNCED = "opensurvey.synced", NONE: LayerStatus = { layers: [], jobs: [], version: 0, maxzoom: 15 };

let away = false, told = 0;
const watchers = new Set<() => void>();
/** The map has to be drawn again: an area or a survey has arrived, or the website is back in reach. */
const redraw = () => {
  for (const w of watchers) w();
};
function setUp() {
  onAreaDone(redraw);
  library.watch(() => {
    const { phase } = library;
    if (phase === "offline") away = true;
    if (phase !== "idle" || !library.syncedAt || library.syncedAt === told) return;
    told = library.syncedAt;
    store(SYNCED, { at: new Date(told).toISOString() });
    // The app copies every photo and document that isn't here yet, and lets go of survey data that is no longer on the website.
    const all = [...library.targets, ...library.surveys.values()], list = (ids: number[]) => ids.map((id) => ({ id, remote: id }));
    void native("files", { photos: list(all.flatMap((t) => t.photoIds)), documents: list(all.flatMap((t) => t.documents.map((d) => d.id))) }).catch(() => {});
    void surveys.only([...library.datasets.keys()]).catch(() => {});
    if (away) redraw();
    away = false;
  });

  Object.assign(syncing, {
    open: async () => { if (!library.categories.size) await library.open(); },
    sync: () => library.sync(),
    status: () => ({ phase: library.phase, pending: library.pending, syncedAt: load<{ at: string | null }>(SYNCED, { at: null }).at, message: library.message, notices: library.notices.map((text, id) => ({ id, text, at: "" })) }),
    dismiss: async () => library.dismiss(),
    watch: library.watch,
  } satisfies typeof syncing);

  Object.assign(api, {
    watch: (fn: () => void) => {
      watchers.add(fn);
      return () => void watchers.delete(fn);
    },
    async me() {
      const account = await findAccount();
      if (!account) throw new ApiError(401, "Sign in to continue.");
      await native("layers", { layers: load(LAYERS, NONE).layers });
      await Promise.all([maps.load(), surveys.load()]);
      // What they may do is asked each time, but without a connection the last answer stands.
      const known = load<Me>(ME, { username: account.username, admin: false, canEdit: true }), asked = askJson<Me>("GET", "/api/me").then((me) => { store(ME, me); return me; });
      asked.catch(() => {});
      return { ...(await Promise.race([asked.catch(() => known), new Promise<Me>((ok) => setTimeout(() => ok(known), 2500))])), username: account.username };
    },
    async login(username: string, password: string, server = "") {
      await library.open();
      const a = await signIn(server, username, password);
      if (library.phase !== "idle") throw new ApiError(0, library.message ?? "Signed in, but the database couldn't be copied yet. Try again.");
      return { username: a.username };
    },
    async logout() {
      await native("signOut");
      await library.clear();
      localStorage.clear();
    },
    async layers() {
      const s = await askJson<LayerStatus>("GET", "/api/layers");
      const now = { ...s, version: Date.now() }, same = JSON.stringify(load(LAYERS, NONE).layers) === JSON.stringify(s.layers);
      if (!same) {
        store(LAYERS, now);
        await native("layers", { layers: s.layers });
      }
      return same ? load(LAYERS, NONE) : now;
    },
  });
}
if (PHONE) setUp();
