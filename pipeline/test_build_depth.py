"""Run with: python3 -m pytest pipeline"""
import sqlite3
import subprocess
import sys
from pathlib import Path

import numpy as np
import rasterio
from rasterio.transform import from_origin

sys.path.insert(0, str(Path(__file__).parent))
import build_depth as bd


def test_encoding_keeps_depths_and_gaps():
    v = np.full((512, 512), -23.46875, np.float32)
    v[0, 0] = np.nan
    got = bd.decode(bd.encode(v))
    assert np.isnan(got[0, 0]) and got[5, 5] == -23.46875


def test_converts_a_projected_survey(tmp_path):
    """A slope in MGA zone 56 should come out at the right place, with overviews that agree."""
    h = np.tile(-np.arange(400, dtype=np.float32) / 10, (400, 1))
    h[:50] = -9999
    src = tmp_path / "s.tif"
    with rasterio.open(src, "w", driver="GTiff", width=400, height=400, count=1, dtype="float32", crs="EPSG:7856",
                       transform=from_origin(345000, 6255000, 5, 5), nodata=-9999) as f:
        f.write(h, 1)
    subprocess.run([sys.executable, bd.__file__, "--id", "t", "--name", "T", "--attribution", "A", "--maxzoom", "14", "--minzoom", "11", str(tmp_path), str(src)], check=True)
    db = sqlite3.connect(tmp_path / "t.mbtiles")

    def depth(e, n, z):
        (x,), (y,) = rasterio.warp.transform("EPSG:7856", "EPSG:3857", [e], [n])
        px, py = (x + bd.HALF) / bd.resolution(z), (bd.HALF - y) / bd.resolution(z)
        row = db.execute("SELECT tile_data FROM tiles WHERE zoom_level=? AND tile_column=? AND tile_row=?", (z, int(px // 512), 2**z - 1 - int(py // 512))).fetchone()
        return bd.decode(row[0])[int(py % 512), int(px % 512)]

    for z in (14, 13, 11):
        assert abs(depth(346000, 6254000, z) - -20) < 0.2 * 2 ** (14 - z) + 0.2
    assert np.isnan(depth(346000, 6254900, 14))
