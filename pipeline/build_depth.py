#!/usr/bin/env python3
"""Turn elevation rasters into one depth file for OpenMarks.

    python3 pipeline/build_depth.py --id nsw --name "NSW seabed 5 m" \
        --attribution "..." --datum "Australian Height Datum" --maxzoom 14 data/depth/ *.tif

Heights must be in metres with negative values below the water. When files overlap, the first
one listed wins. The output is an MBTiles file of 512 px "terrarium" tiles in which pure black
means no data. The app combines every file it finds in data/depth, finest first.
"""
import argparse
import io
import math
import os
import sqlite3
import sys
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import rasterio
from PIL import Image
from rasterio.enums import Resampling
from rasterio.transform import from_origin
from rasterio.vrt import WarpedVRT
from rasterio.warp import transform_bounds

TILE = 512
HALF = math.pi * 6378137
BLOCK = 4  # tiles per side read together
_open = []


def resolution(z):
    return 2 * HALF / (TILE * 2**z)


def encode(v):
    """Rounding to steps finer than the survey's own accuracy makes the files several times smaller."""
    depth = np.abs(v)
    step = np.where(depth < 60, 1 / 32, np.where(depth < 300, 1 / 8, 1.0))
    n = np.where(np.isnan(v), 0, np.round((np.round(v / step) * step + 32768) * 256)).astype(np.uint32)
    rgb = np.stack([n >> 16, (n >> 8) & 255, n & 255], axis=-1).astype(np.uint8)
    buf = io.BytesIO()
    Image.fromarray(rgb).save(buf, "WEBP", lossless=True, quality=40, method=2)
    return buf.getvalue()


def decode(data):
    rgb = np.asarray(Image.open(io.BytesIO(data)).convert("RGB")).astype(np.uint32)
    n = (rgb[..., 0] << 16) | (rgb[..., 1] << 8) | rgb[..., 2]
    return np.where(n == 0, np.nan, n / 256 - 32768).astype(np.float32)


def start(paths, z, crs):
    res = resolution(z)
    size = TILE * 2**z
    for path in paths:
        src = rasterio.open(path)
        coarse = max(src.res) * (111320 if src.crs is None or src.crs.is_geographic else 1) > res
        vrt = WarpedVRT(src, src_crs=src.crs or crs, crs="EPSG:3857", transform=from_origin(-HALF, HALF, res, res), width=size, height=size,
                        resampling=Resampling.cubic if coarse else Resampling.average, nodata=np.nan, dtype="float32")
        _open.append((src, vrt))


def read_block(job):
    z, bx, by, low, high = job
    n = min(BLOCK, 2**z)
    window = rasterio.windows.Window(bx * n * TILE, by * n * TILE, n * TILE, n * TILE)
    out = np.full((n * TILE, n * TILE), np.nan, np.float32)
    for _, vrt in _open:
        gaps = np.isnan(out)
        if not gaps.any():
            break
        got = vrt.read(1, window=window)
        got[(got < low) | (got > high)] = np.nan
        out[gaps] = got[gaps]
    tiles = []
    for r in range(n):
        for c in range(n):
            t = out[r * TILE:(r + 1) * TILE, c * TILE:(c + 1) * TILE]
            if not np.isnan(t).all():
                tiles.append((bx * n + c, by * n + r, encode(t)))
    return tiles


def average(job):
    """Average each group of four pixels to make one tile of the next zoom out."""
    x, row, children = job
    big = np.full((2 * TILE, 2 * TILE), np.nan, np.float32)
    for tx, trow, data in children:
        r, c = (1 - (trow - 2 * row)) * TILE, (tx - 2 * x) * TILE  # MBTiles rows count upward
        big[r:r + TILE, c:c + TILE] = decode(data)
    quads = big.reshape(TILE, 2, TILE, 2)
    known = ~np.isnan(quads)
    count = known.sum(axis=(1, 3))
    with np.errstate(invalid="ignore", divide="ignore"):
        small = np.where(count > 0, np.where(known, quads, 0).sum(axis=(1, 3)) / count, np.nan).astype(np.float32)
    return x, row, encode(small)


def shrink(db, z, pool):
    parents = sorted(set(db.execute("SELECT tile_column / 2, tile_row / 2 FROM tiles WHERE zoom_level = ?", (z + 1,))))
    for i in range(0, len(parents), 200):  # in batches, so that a large survey doesn't fill memory
        jobs = [(x, row, db.execute(
            "SELECT tile_column, tile_row, tile_data FROM tiles WHERE zoom_level = ? AND tile_column BETWEEN ? AND ? AND tile_row BETWEEN ? AND ?",
            (z + 1, 2 * x, 2 * x + 1, 2 * row, 2 * row + 1)).fetchall()) for x, row in parents[i:i + 200]]
        db.executemany("INSERT INTO tiles VALUES (?, ?, ?, ?)", [(z, *t) for t in pool.map(average, jobs, chunksize=4)])
    db.commit()


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--id", required=True, help="file name for the output, such as nsw")
    p.add_argument("--name", required=True)
    p.add_argument("--attribution", required=True, help="credit shown on the map")
    p.add_argument("--datum", default="")
    p.add_argument("--maxzoom", type=int, required=True, help="8 suits 250 m data, 11 suits 30 m, 14 suits 5 m")
    p.add_argument("--minzoom", type=int, default=0)
    p.add_argument("--bounds", help="west,south,east,north to keep, in degrees")
    p.add_argument("--range", default="-12000,9000", help="lowest,highest believable height; anything outside is ignored")
    p.add_argument("--crs", help="coordinate system to assume for files that don't name one, such as EPSG:7856")
    p.add_argument("outdir")
    p.add_argument("inputs", nargs="+")
    a = p.parse_args()
    low, high = map(float, a.range.split(","))
    z = a.maxzoom

    blocks, extent = set(), [180, 90, -180, -90]
    keep = list(map(float, a.bounds.split(","))) if a.bounds else [-180, -85.05, 180, 85.05]
    for path in a.inputs:
        with rasterio.open(path) as src:
            if not (src.crs or a.crs):
                sys.exit(f"{path} doesn't say which coordinate system it uses. Add --crs.")
            b = transform_bounds(src.crs or a.crs, "EPSG:4326", *src.bounds, densify_pts=21)
            print(f"{os.path.basename(path)}: {src.width} x {src.height}, {src.res[0]:g} per cell, {src.crs or a.crs}", flush=True)
        w, s, e, n = max(b[0], keep[0]), max(b[1], keep[1]), min(b[2], keep[2]), min(b[3], keep[3])
        if w >= e or s >= n:
            continue
        extent = [min(extent[0], w), min(extent[1], s), max(extent[2], e), max(extent[3], n)]
        x0, y0, x1, y1 = transform_bounds("EPSG:4326", "EPSG:3857", w, s, e, n)
        side = resolution(z) * TILE * min(BLOCK, 2**z)
        last = 2**z // min(BLOCK, 2**z) - 1
        clamp = lambda v: max(0, min(last, int(v)))
        for bx in range(clamp((x0 + HALF) / side), clamp((x1 + HALF) / side) + 1):
            for by in range(clamp((HALF - y1) / side), clamp((HALF - y0) / side) + 1):
                blocks.add((z, bx, by, low, high))
    if not blocks:
        sys.exit("None of the files fall inside --bounds.")

    os.makedirs(a.outdir, exist_ok=True)
    final = os.path.join(a.outdir, f"{a.id}.mbtiles")
    work = final + ".partial"
    if os.path.exists(work):
        os.remove(work)
    db = sqlite3.connect(work)
    db.executescript("""PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF;
        CREATE TABLE metadata (name TEXT, value TEXT);
        CREATE TABLE tiles (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB, PRIMARY KEY (zoom_level, tile_column, tile_row)) WITHOUT ROWID;""")
    done = tiles = 0
    with ProcessPoolExecutor(initializer=start, initargs=(a.inputs, z, a.crs)) as pool:
        for found in pool.map(read_block, sorted(blocks), chunksize=1):
            db.executemany("INSERT INTO tiles VALUES (?, ?, ?, ?)", [(z, x, 2**z - 1 - y, d) for x, y, d in found])
            tiles += len(found)
            done += 1
            if done % 50 == 0 or done == len(blocks):
                print(f"zoom {z}: {done} of {len(blocks)} blocks, {tiles} tiles", flush=True)
        db.commit()
        if not tiles:
            sys.exit("No usable depths were found. Check --range and --crs.")
        for level in range(z - 1, a.minzoom - 1, -1):
            shrink(db, level, pool)
    meta = {"name": a.name, "attribution": a.attribution, "datum": a.datum, "format": "webp", "minzoom": a.minzoom, "maxzoom": z,
            "bounds": ",".join(f"{v:.6f}" for v in extent)}
    db.executemany("INSERT INTO metadata VALUES (?, ?)", [(k, str(v)) for k, v in meta.items()])
    db.commit()
    db.close()
    os.replace(work, final)
    print(f"Wrote {final}, {os.path.getsize(final) / 1e6:.0f} MB")


if __name__ == "__main__":
    main()
