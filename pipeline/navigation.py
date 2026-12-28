"""Builds web/src/nav/navigation.json, the buoys, beacons, lights, anchorages and zones the chart can show.

Two open sources are combined:
- NSW Maritime's aids to navigation, from Transport for NSW's Open Data Hub (CC BY). Downloading needs a free account:
  https://opendata.transport.nsw.gov.au/data/dataset/maritime-nsw-aid-navigation
  Don't take them from SIX Maps instead: its copy is older, and its terms don't allow it to be published again.
- Sea marks from OpenStreetMap (ODbL), which add light characteristics, anchorages, cables and the rest of Australia.

Usage:
  python navigation.py osm <planet.osm.pbf URL> <folder>
                                                 Reads the whole planet file from a web address without storing it. It's about 97 GB,
                                                 so expect half an hour. Run it again to carry on after an interruption.
                                                 Use OpenStreetMap's own copies on AWS: https://registry.opendata.aws/osm/
  python navigation.py build <folder> <output> <GeoJSON file> <date>
                                                 Combines osm.json in the folder with NSW Maritime's file, and the date its page
                                                 says it was updated, such as 2026-12-26. Without the last two it's OpenStreetMap only.
"""
import collections
import datetime
import glob
import json
import math
import os
import struct
import sys
import time
import urllib.request
import zlib
from multiprocessing import Pool

WEST, EAST, SOUTH, NORTH = 112, 160, -45, -10


def fetch(url, headers=None, size=None):
    for tries in range(8):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=headers or {}), timeout=90) as r:
                data = r.read()
            if size is None or len(data) == size:
                return data
        except OSError as e:
            if tries == 7:
                raise
            print("Trying again:", e, file=sys.stderr)
        time.sleep(2 + tries * 3)
    raise OSError(f"{url} kept arriving incomplete")


# --- NSW Maritime ---

CARDINALS = {1: "north", 2: "south", 3: "east", 4: "west", 5: "danger"}


def decode(symbol):
    """What a boating-map symbol number stands for, as (form, kind, lit, detail), or None if it isn't shown.

    The meanings were read from NSW Maritime's drawings of the symbols, which are on the same page as the data. There's no key in words.
    The first digit is what the aid stands on, and the rest is what it means.
    """
    n = int(symbol)
    first, rest = n // 100, n % 100
    side = {0: "stbd", 1: "port"}
    if first in (1, 2, 3):
        form, lit = {1: "pile", 2: "pole", 3: "pile"}[first], "" if first == 3 else None
        if rest in (1, 2, 11, 12):
            return form, side[rest // 10], ("g" if rest < 10 else "r") if first == 3 else None, "top" if rest % 10 == 2 or first == 2 else None
        if 21 <= rest <= 25:
            return form, CARDINALS[rest - 20], lit, None
        if rest == 26:
            return form, "special", "y" if first == 3 else None, None
        if first == 3:
            if rest in (15, 16, 17, 42):
                return "light", "sector" if rest == 42 else "light", {15: "", 16: "y", 17: "b", 42: ""}[rest], None
            if rest == 41:
                return "major", "light", "", None
            if 51 <= rest <= 62:
                return "lead", "lead", ["g", "r", "b", "y"][(rest - 51) // 3], ["up", "down", "square"][(rest - 51) % 3]
        elif rest in (51, 52, 53):
            return form, "lead", None, ["up", "down", "square"][rest - 51]
    if first in (4, 5):
        lit = "" if first == 5 else None
        if rest in (1, 2, 3, 4):
            return ("pillar" if rest > 2 else "cone"), "stbd", "g" if first == 5 else None, None
        if rest in (11, 12, 13, 14):
            return ("pillar" if rest > 12 else "can"), "port", "r" if first == 5 else None, None
        if rest in (37, 47, 67):
            return "pillar", "safe", lit, None
        if rest in (26, 36, 46, 70, 71, 72, 73, 74, 75, 76):
            return ("cone" if rest in (70, 71, 74, 76) else "can" if rest in (72, 75) else "pillar"), "special", "y" if first == 5 else None, None
        if rest in (81, 82, 83, 84, 85, 87, 92, 93):
            return "mooring", {82: "public", 83: "emergency", 84: "commercial", 85: "private", 87: "emergency"}.get(rest, "mooring"), "y" if first == 5 else None, None
        if 21 <= rest <= 65 and rest % 10 in CARDINALS:
            return {2: "pillar", 3: "pillar", 4: "spar", 5: "cone", 6: "can"}[rest // 10], CARDINALS[rest % 10], lit, None
    return {601: ("board", "stbd", None, None), 602: ("board", "port", None, None), 603: ("pillar", "stbd", None, None), 604: ("pillar", "port", None, None),
            608: ("pillar", "special", "y", None), 609: ("pillar", "blue", None, None), 616: ("board", "special", None, None), 703: ("hazard", "wreck", None, None)}.get(n)


# --- OpenStreetMap ---

CHUNK = 96 << 20


def varint(b, p):
    value = shift = 0
    while True:
        c = b[p]
        p += 1
        value |= (c & 127) << shift
        shift += 7
        if c < 128:
            return value, p


def fields(b, p=0, end=None):
    """The fields of a protobuf message: numbers as they are, anything longer as (start, end)."""
    end = len(b) if end is None else end
    while p < end:
        tag, p = varint(b, p)
        kind = tag & 7
        if kind == 0:
            value, p = varint(b, p)
            yield tag >> 3, value
        elif kind == 2:
            n, p = varint(b, p)
            yield tag >> 3, (p, p + n)
            p += n
        else:
            p += 4 if kind == 5 else 8


def first_node(raw):
    """The number of the first node in a block, or None if it holds ways or relations. The file is in order of these."""
    for f, group in fields(raw):
        if f == 2:
            for g, part in fields(raw, *group):
                if g != 2:
                    return None
                for h, ids in fields(raw, *part):
                    if h == 1:
                        n, _ = varint(raw, ids[0])
                        return (n >> 1) ^ -(n & 1)
    return None


def unpack(d, start, end):
    for f, v in fields(d, start, end):
        if f == 3:
            return zlib.decompress(d[v[0]:v[1]])
        if f == 1:
            return d[v[0]:v[1]]
    raise ValueError("The planet file uses a compression this doesn't read.")


def objects(blobs, header, want=None):
    import osmium

    if not blobs:
        return []
    reader = osmium.FileProcessor(osmium.io.FileBuffer(header + b"".join(blobs), "pbf"))
    reader = reader.with_filter(osmium.filter.KeyFilter("seamark:type", "man_made") if want is None else osmium.filter.IdFilter(want))
    out = []
    for o in reader:
        if want is not None:
            if o.is_node():
                out.append((o.id, round(o.location.lon, 6), round(o.location.lat, 6)))
            continue
        tags = dict(o.tags)
        if "seamark:type" not in tags and tags.get("man_made") != "lighthouse":
            continue
        if o.is_node():
            if WEST < o.location.lon < EAST and SOUTH < o.location.lat < NORTH:
                out.append(["n", o.id, tags, [round(o.location.lon, 6), round(o.location.lat, 6)]])
        elif o.is_way():
            out.append(["w", o.id, tags, [n.ref for n in o.nodes]])
    return out


def scan(job):
    url, total, header, folder, i = job
    done = os.path.join(folder, f"{i:05}.json")
    if os.path.exists(done):
        return i
    start, stop = i * CHUNK, min((i + 1) * CHUNK, total)
    get = lambda a, b: fetch(url, {"Range": f"bytes={a}-{min(b, total) - 1}"}, min(b, total) - a)
    d = get(start, stop + 64)
    # Each block starts with a length, then its type. One that starts in this chunk belongs to it, even if it ends in the next.
    p = d.find(b"\x0a\x07OSMData\x18", 4)
    while p > 0 and struct.unpack(">I", d[p - 4:p])[0] > 64:
        p = d.find(b"\x0a\x07OSMData\x18", p + 1)
    p, index, keep = p - 4 if p > 0 else stop, [], []
    while p + start < stop:
        n = struct.unpack(">I", d[p:p + 4])[0]
        size = next(v for f, v in fields(d, p + 4, p + 4 + n) if f == 3)
        end = p + 4 + n + size
        if end + 64 > len(d) and start + len(d) < total:
            d += get(start + len(d), start + end + 64)
        raw = unpack(d, end - size, end)
        first = first_node(raw)
        if first is not None:
            index.append([first, start + p, end - p])
        if b"seamark:type" in raw or b"lighthouse" in raw:
            keep.append(d[p:end])
        p = end
    with open(done + ".part", "w") as f:
        json.dump({"index": index, "found": objects(keep, header)}, f)
    os.rename(done + ".part", done)
    return i


def locate(job):
    url, header, start, size, want = job
    return objects([fetch(url, {"Range": f"bytes={start}-{start + size - 1}"}, size)], header, set(want))


def download_osm(url, folder):
    parts = os.path.join(folder, "planet")
    os.makedirs(parts, exist_ok=True)
    with urllib.request.urlopen(urllib.request.Request(url, method="HEAD"), timeout=60) as r:
        total = int(r.headers["Content-Length"])
    top = fetch(url, {"Range": "bytes=0-999999"})
    header = top[:top.find(b"\x0a\x07OSMData") - 4]
    count, began = math.ceil(total / CHUNK), time.time()
    with Pool(24) as pool:
        for n, _ in enumerate(pool.imap_unordered(scan, ((url, total, header, parts, i) for i in range(count))), 1):
            if n % 20 == 0 or n == count:
                print(f"{n} of {count}, {time.time() - began:.0f} s", flush=True)
        index, found = [], []
        for name in sorted(glob.glob(os.path.join(parts, "?????.json"))):
            with open(name) as f:
                part = json.load(f)
            index += part["index"]
            found += part["found"]
        index.sort()
        starts = [i[0] for i in index]
        nodes = [o for o in found if o[0] == "n"]
        ways = [o for o in found if o[0] == "w" and o[3] and from_osm("w", o[2])]

        def places(ids):
            import bisect

            blocks = collections.defaultdict(list)
            for i in ids:
                blocks[bisect.bisect_right(starts, i) - 1].append(i)
            jobs = [(url, header, index[b][1], index[b][2], w) for b, w in blocks.items() if b >= 0]
            print(f"Finding {len(ids)} points in {len(jobs)} blocks", flush=True)
            at = {}
            for n, got in enumerate(pool.imap_unordered(locate, jobs, 4), 1):
                at.update({i: [x, y] for i, x, y in got})
                if n % 1000 == 0:
                    print(f"{n} of {len(jobs)}, {time.time() - began:.0f} s", flush=True)
            return at

        # A way only lists its points by number, so its first point says whether it's near Australia before the rest are looked up.
        corner = places({w[3][0] for w in ways})
        near = [w for w in ways if (c := corner.get(w[3][0])) and WEST < c[0] < EAST and SOUTH < c[1] < NORTH]
        at = places({n for w in near for n in w[3]})
    for w in near:
        w[3] = [at[n] for n in w[3] if n in at]
    with open(os.path.join(folder, "osm.json"), "w") as f:
        json.dump({"source": url.rsplit("/", 1)[-1], "found": nodes + near}, f)
    print(len(nodes), "points and", len(near), "lines and areas")


SIDES = {"port": "port", "starboard": "stbd", "preferred_channel_port": "pport", "preferred_channel_starboard": "pstbd"}
AREAS = {"restricted_area": "restricted", "precautionary_area": "caution", "caution_area": "caution", "military_area": "military", "cable_area": "cable", "cable_submarine": "cable", "pipeline_area": "pipeline",
         "pipeline_submarine": "pipeline", "separation_lane": "lane", "separation_zone": "lane", "separation_line": "lane", "separation_boundary": "lane", "recommended_traffic_lane": "lane", "marine_farm": "farm",
         "fairway": "fairway", "dumping_ground": "dumping", "anchorage": "anchorage", "anchor_berth": "berth"}
LEVELS = {"submerged": "Always under water", "covers": "Covers and uncovers", "awash": "Awash", "dry": "Always above water", "always_dry": "Always above water", "partly_submerged": "Partly under water", "floating": "Floating"}


def words(v):
    return v.replace("_", " ").replace(";", ", ")


def number(v):
    try:
        n = float(v)
        return int(n) if n == int(n) else n
    except (TypeError, ValueError):
        return None


def lights_of(tags):
    """Every light on a mark. One light is tagged seamark:light:colour, and several are numbered seamark:light:1:colour."""
    found = collections.defaultdict(dict)
    for k, v in tags.items():
        if not k.startswith("seamark:light:"):
            continue
        rest = k[14:].split(":")
        which = int(rest.pop(0)) if rest[0].isdigit() and len(rest) > 1 else 0
        name = {"character": "character", "group": "group", "colour": "colour", "period": "period", "height": "height", "range": "range",
                "sector_start": "from", "sector_end": "to", "orientation": "along"}.get(rest[0])
        if name in ("from", "to", "along"):
            v = number(v)
        if name == "character":
            v = {"fixed": "F", "oc": "Oc", "Alt": "Al"}.get(v, v)
        if name and v not in (None, "unknown") and len(rest) == 1:
            found[which][name] = v
    # What's said without a number is true of every numbered light.
    shared = found.pop(0, {}) if len(found) > 1 else {}
    lights = [{**shared, **l} for _, l in sorted(found.items())]
    out = []
    for l in lights:
        if (l.get("character") or l.get("colour")) and l not in out:
            out.append(l)
    return out


def from_osm(kind_of_object, tags):
    """What a tagged object is, as (form, kind, more), or None if the chart doesn't show it."""
    get = lambda name, base: tags.get(f"seamark:{base}:{name}")
    t = tags.get("seamark:type", "light_major")
    more, facts = {}, []
    name = tags.get("seamark:name") or tags.get("name")
    if name:
        more["name"] = name
    lights = lights_of(tags)
    if lights:
        more["lights"] = lights
    category = get("category", t) or ""
    form = kind = None
    if t.startswith(("buoy_", "beacon_")):
        base, role = t.split("_", 1)
        shape = get("shape", t) or ""
        if base == "beacon":
            form = "pole" if shape in ("pole", "stake", "perch", "withy") else "pile"
        else:
            form = {"conical": "cone", "can": "can", "spherical": "ball", "spar": "spar"}.get(shape, "pillar")
        if role == "lateral":
            kind = SIDES.get(category)
            if base == "buoy" and not shape:
                form = {"port": "can", "stbd": "cone"}.get(kind, "pillar")
        elif role == "cardinal":
            kind = category if category in ("north", "south", "east", "west") else None
        else:
            kind = {"isolated_danger": "danger", "safe_water": "safe", "special_purpose": "special"}.get(role)
        if role == "special_purpose":
            if category == "leading":
                form, kind = "lead", "lead"
            elif category == "mooring":
                form, kind = "mooring", "mooring"
            elif category:
                facts.append(("Purpose", words(category)))
    elif t in ("light_major", "light_minor", "light_vessel", "light_float", "light"):
        what = " ".join(v for k, v in tags.items() if k.startswith("seamark:light:") and k.endswith("category"))
        if t == "light_major":
            form, kind = "major", "light"
        elif "leading" in what or "front" in what or "rear" in what:
            form, kind = "lead", "lead"
        else:
            form, kind = "light", "sector" if sum("from" in l for l in lights) > 1 else "light"
    elif t in ("anchorage", "anchor_berth"):
        # Areas set aside for moored boats are tagged as a kind of anchorage, but aren't somewhere to drop an anchor.
        form, kind = "anchor", "moorings" if "small_craft_mooring" in category else AREAS[t]
        if category and kind != "moorings":
            facts.append(("For", words(category)))
    elif t == "mooring":
        form, kind = "mooring", "mooring"
        if category:
            facts.append(("Type", words(category)))
    elif t in ("rock", "wreck", "obstruction"):
        form, kind = "hazard", t
        level = get("water_level", t)
        if level in LEVELS:
            facts.append(("Height", LEVELS[level]))
        if t == "wreck" and category:
            facts.append(("Type", words(category)))
    elif t == "small_craft_facility":
        kinds = category.split(";")
        kind = "ramp" if "slipway" in kinds else "fuel" if "fuel_station" in kinds else "pumpout" if "pump-out" in kinds or "pump_out" in kinds else None
        form = "facility"
    elif t in AREAS and kind_of_object != "n":
        kind = AREAS[t]
        limits = (get("restriction", t) or "").split(";")
        if kind in ("restricted", "caution") and set(limits) & {"no_anchoring", "restricted_anchoring"} and not set(limits) & {"no_entry", "restricted_entry"}:
            kind = "noanchor"
        if limits != [""]:
            facts.append(("Rules", ", ".join(words(v) for v in limits)))
        if category:
            facts.append(("Type", words(category)))
        form = "area"
    if not kind:
        return None
    depth = get("minimum_depth", t) or tags.get("seamark:depth")
    if depth:
        facts.append(("Depth", f"{depth} m"))
    info = tags.get("seamark:information")
    if info and len(info) < 200 and form not in ("facility",):
        facts.append(("Note", info))
    if facts:
        more["facts"] = facts
    return form, kind, more


def simplify(line, tolerance):
    """Leaves out points that are within a tolerance, in degrees, of the line without them."""
    keep, stack = {0, len(line) - 1}, [(0, len(line) - 1)]
    if line[0] == line[-1] and len(line) > 3:
        far = max(range(len(line)), key=lambda i: math.dist(line[i], line[0]))
        keep.add(far)
        stack = [(0, far), (far, len(line) - 1)]
    while stack:
        a, b = stack.pop()
        (x1, y1), (x2, y2) = line[a], line[b]
        dx, dy = x2 - x1, y2 - y1
        length, worst, at = dx * dx + dy * dy, tolerance, None
        for i in range(a + 1, b):
            x, y = line[i]
            f = max(0, min(1, ((x - x1) * dx + (y - y1) * dy) / length)) if length else 0
            d = math.hypot(x - x1 - f * dx, y - y1 - f * dy)
            if d > worst:
                worst, at = d, i
        if at is not None:
            keep.add(at)
            stack += [(a, at), (at, b)]
    return [line[i] for i in sorted(keep)]


def steps(line):
    out, before = [], (0, 0)
    for x, y in line:
        at = (round(x * 1e5), round(y * 1e5))
        if out and at == before:
            continue
        out += [at[0] - before[0], at[1] - before[1]]
        before = at
    return out


def metres(a, b):
    return math.hypot((a[0] - b[0]) * math.cos(math.radians(a[1])), a[1] - b[1]) * 111_195


class Near:
    """Finds points near a place, by keeping them in squares of about a kilometre."""

    def __init__(self):
        self.squares = collections.defaultdict(list)

    def add(self, at, item):
        self.squares[int(at[0] * 100), int(at[1] * 100)].append((at, item))

    def within(self, at, limit):
        x, y = int(at[0] * 100), int(at[1] * 100)
        hits = ((metres(at, p), item) for i in (-1, 0, 1) for j in (-1, 0, 1) for p, item in self.squares[x + i, y + j])
        return sorted((h for h in hits if h[0] <= limit), key=lambda h: h[0])


def same(nsw, osm):
    """Whether two things close together are one thing in both sources. A lit beacon is often only a light in OpenStreetMap."""
    lights = ("light", "sector", "lead")
    if nsw[1] == osm[1]:
        return True
    if osm[1] in lights:
        return nsw[2].get("lit") is not None
    return nsw[1] in lights and osm[0] in ("pile", "pole")


def build(folder, output, nsw=None, updated=None):
    points, near, shapes, seen = [], Near(), [], set()
    aids = []
    if nsw:
        with open(nsw) as f:
            aids = json.load(f)["features"]
    for f in aids:
        symbol, at = f["properties"]["TYPE"], [round(v, 5) for v in f["geometry"]["coordinates"][:2]]
        what = decode(symbol)
        if what is None:
            raise SystemExit(f"NSW symbol {symbol} is new. Add it to decode().")
        if (symbol, *at) in seen:
            continue
        seen.add((symbol, *at))
        form, kind, lit, top = what
        more = {**({"lit": lit} if lit is not None else {}), **({"top": top} if top else {})}
        # Most are Transport for NSW's own, so only the others say whose they are.
        owner = f["properties"]["ASSET_OWNER"]
        if owner not in (None, "Unknown", "Transport (Maritime)"):
            more["facts"] = [("Owner", owner)]
        point = [form, kind, more, at, 1]
        points.append(point)
        near.add(at, point)

    with open(os.path.join(folder, "osm.json")) as f:
        osm = json.load(f)
    counts = collections.Counter()
    for sort, _, tags, where in osm["found"]:
        what = from_osm(sort, tags)
        if not what or not where:
            continue
        form, kind, more = what
        closed = sort == "w" and len(where) > 3 and where[0] == where[-1]
        if sort == "w" and form == "area" or closed and form == "anchor":
            if len(where) > 1:
                shapes.append([kind, 2, int(closed), steps(simplify([tuple(p) for p in where], 0.00002)), more])
            if kind not in ("anchorage", "berth", "moorings", "noanchor") or not closed:
                continue
            form = "anchor"
            where = [sum(p[0] for p in where[:-1]) / (len(where) - 1), sum(p[1] for p in where[:-1]) / (len(where) - 1)]
        elif sort == "w":
            where = [sum(p[0] for p in where) / len(where), sum(p[1] for p in where) / len(where)]
        at = [round(where[0], 5), round(where[1], 5)]
        twin = next((p for _, p in near.within(at, 60) if p[4] != 2 and same(p, (form, kind, more))), None)
        if twin:
            counts["also in NSW data"] += 1
            if form == "major":
                twin[0], twin[1] = form, kind
            facts = [*more.get("facts", []), *twin[2].get("facts", [])]
            twin[2] = {**more, **{k: v for k, v in twin[2].items() if k == "top" or not more.get("lights")}, **({"facts": facts} if facts else {})}
            twin[4] = 3
            continue
        points.append([form, kind, more, at, 2])
        counts["only in OpenStreetMap"] += 1
    made = {"nsw": f"{datetime.date.fromisoformat(updated):%-d %B %Y}" if nsw else "", "osm": osm["source"], "points": [[*at, form, kind, source, *([more] if more else [])] for form, kind, more, at, source in points],
            "shapes": [[kind, source, closed, line, *([more] if more else [])] for kind, source, closed, line, more in shapes]}
    digits = "".join(c for c in osm["source"] if c.isdigit())
    if len(digits) == 6:
        made["osm"] = f"{datetime.datetime.strptime(digits, '%y%m%d'):%-d %B %Y}"
    with open(output, "w") as f:
        json.dump(made, f, ensure_ascii=False, separators=(",", ":"))
    print(dict(counts), collections.Counter(p[1] for p in points).most_common(), collections.Counter(s[0] for s in shapes).most_common(), os.path.getsize(output), sep="\n")


if __name__ == "__main__":
    match sys.argv[1:]:
        case ["osm", url, folder]:
            download_osm(url, folder)
        case ["build", folder, output] | ["build", folder, output, _, _]:
            build(folder, output, *sys.argv[4:])
        case _:
            raise SystemExit(__doc__)
