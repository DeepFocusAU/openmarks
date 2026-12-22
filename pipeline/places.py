"""Builds server/places/au.tsv.gz, the place names the app searches without going online.

Reads named places in Australia from Overture Maps, fetching only the parts of its files that cover Australia.
Usage: python places.py <release, such as 2026-12-16.0> <output file>
"""
import collections
import gzip
import io
import math
import re
import sys
from concurrent.futures import ThreadPoolExecutor

import pyarrow.parquet as pq
import requests

BUCKET = "https://overturemaps-us-west-2.s3.amazonaws.com/"
WEST, EAST, SOUTH, NORTH = 112, 160, -44.5, -10.6
FEATURES = {
    "cape": "Headland", "bay": "Bay", "beach": "Beach", "islet": "Islet", "island": "Island", "reef": "Reef", "archipelago": "Islands",
    "strait": "Channel", "tidal_channel": "Channel", "shoal": "Shoal", "lagoon": "Lagoon", "lake": "Lake", "bare_rock": "Rock", "rock": "Rock",
    "peninsula": "Peninsula", "sea": "Sea", "dock": "Dock", "peak": "Hill",
}
SETTLEMENTS = {"city": "City", "town": "Town", "village": "Village"}
session = requests.Session()


class Remote(io.RawIOBase):
    """A file on the web, read a range at a time."""

    def __init__(self, url, size):
        self.url, self.size, self.at = url, size, 0

    def readable(self):
        return True

    def seekable(self):
        return True

    def seek(self, offset, whence=0):
        self.at = (0, self.at, self.size)[whence] + offset
        return self.at

    def tell(self):
        return self.at

    def read(self, n=-1):
        n = self.size - self.at if n < 0 else n
        if not n:
            return b""
        for attempt in range(4):
            try:
                r = session.get(self.url, headers={"Range": f"bytes={self.at}-{self.at + n - 1}"}, timeout=90)
                r.raise_for_status()
                break
            except requests.RequestException:
                if attempt == 3:
                    raise
        self.at += len(r.content)
        return r.content


def named(key, size):
    """Every named feature in one file whose corner is inside the Australian box."""
    file = pq.ParquetFile(Remote(BUCKET + key, size), pre_buffer=False)
    meta = file.metadata
    column = {meta.schema.column(i).path: i for i in range(meta.num_columns)}
    wanted = [c for c in ("bbox", "names.primary", "subtype", "class", "country") if "." in c or c in file.schema_arrow.names]
    found = []
    for g in range(meta.num_row_groups):
        stat = lambda side: meta.row_group(g).column(column[f"bbox.{side}"]).statistics
        if stat("xmin").min > EAST or stat("xmax").max < WEST or stat("ymin").min > NORTH or stat("ymax").max < SOUTH:
            continue
        for r in file.read_row_group(g, columns=wanted).to_pylist():
            b, name = r["bbox"], (r["names"] or {}).get("primary")
            if name and WEST <= b["xmin"] <= EAST and SOUTH <= b["ymin"] <= NORTH:
                found.append((" ".join(name.split()), r["subtype"], r["class"], r.get("country"), (b["ymin"] + b["ymax"]) / 2, (b["xmin"] + b["xmax"]) / 2))
    return found


def theme(release, name):
    listing = session.get(f"{BUCKET}?list-type=2&prefix=release/{release}/theme={name}/", timeout=60).text
    files = [(k, int(s)) for k, s in re.findall(r"<Key>(.*?)</Key>.*?<Size>(\d+)", listing, re.S)]
    with ThreadPoolExecutor(6) as pool:
        return [f for part in pool.map(lambda f: named(*f), files) for f in part]


def main(release, out):
    places, towns = [], collections.defaultdict(list)
    for name, subtype, cls, country, lat, lng in theme(release, "divisions/type=division"):
        if country == "AU" and subtype in ("locality", "macrohood", "neighborhood"):
            places.append((name, SETTLEMENTS.get(cls, "Suburb"), lat, lng))
            if cls in SETTLEMENTS or subtype == "macrohood":
                towns[int(lat), int(lng)].append((lat, lng, name))
    for t in ("base/type=land", "base/type=water"):
        places += [(name, FEATURES[cls], lat, lng) for name, _, cls, _, lat, lng in theme(release, t) if cls in FEATURES]

    def near(name, lat, lng):
        """The closest town or suburb, which tells apart places that share a name."""
        close = [t for i in (-1, 0, 1) for j in (-1, 0, 1) for t in towns.get((int(lat) + i, int(lng) + j), ()) if t[2] != name]
        return min(close, key=lambda t: math.hypot(t[0] - lat, (t[1] - lng) * math.cos(math.radians(lat))), default=(0, 0, ""))[2]

    # The same place is often mapped twice. A suburb goes after a town of the same name, so the town is the one kept.
    places.sort(key=lambda p: (p[0], p[1] == "Suburb", p))
    rows, same = [], []
    for p in places:
        same = [q for q in same if q[0] == p[0]]
        if any(abs(q[2] - p[2]) < 0.02 and abs(q[3] - p[3]) < 0.02 and (q[1] == p[1] or p[1] == "Suburb" and q[1] in SETTLEMENTS.values()) for q in same):
            continue
        same.append(p)
        rows.append(f"{p[0]}\t{p[1]}\t{near(p[0], p[2], p[3])}\t{p[2]:.5f}\t{p[3]:.5f}\n")
    with open(out, "wb") as f:
        f.write(gzip.compress("".join(rows).encode(), 9, mtime=0))
    print(f"{len(rows)} places")


if __name__ == "__main__":
    main(*sys.argv[1:])
