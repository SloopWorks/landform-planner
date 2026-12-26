"""Rebuild the property's registered JPEG overview and detail pyramid from NC OneMap.

Requires Python, Pillow, and curl. This is a data preparation tool, separate from
the app build. Raster names pin the acquisition used for every pyramid level.
"""
import base64
import json
import math
import subprocess
import textwrap
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
from pathlib import Path
from urllib.parse import urlencode

from PIL import Image

ASSETS = Path(__file__).resolve().parents[1] / "assets"
SERVICE = "https://services.nconemap.gov/secure/rest/services/Imagery/Orthoimagery_Latest/ImageServer"
NAMES = ("OF6i0_37_000_10589804_20260228_0310R0", "OF6i0_37_000_10680803_20260228_0310R0")
WEST, NORTH = 1596259.3723833263, 884187.4999999983
WIDTH, HEIGHT = 4000, 2400  # US survey feet, EPSG:6543, north-up
NATIVE = 0.5
TILE = 512


def fetch(url):
    return subprocess.check_output(["curl", "--fail", "--silent", "--show-error", "--location",
                                    "--retry", "2", "--max-time", "90", url])


def source_ids():
    names = ", ".join("'" + name + "'" for name in NAMES)
    query = urlencode(dict(where="name IN (" + names + ")", outFields="objectid,name",
                           returnGeometry="false", f="json"))
    features = json.loads(fetch(SERVICE + "/query?" + query))["features"]
    rows = {item["attributes"]["name"]: item["attributes"]["objectid"] for item in features}
    return [rows[name] for name in NAMES]


def export_part(part, ids):
    col, row = part
    x, y = col * 2000, row * 1200
    box = [WEST + x, NORTH - y - 1200, WEST + x + 2000, NORTH - y]
    query = urlencode(dict(bbox=",".join(map(str, box)), bboxSR=6543, imageSR=6543,
                           size="4000,2400", format="png32", f="json", adjustAspectRatio="false",
                           interpolation="RSP_BilinearInterpolation",
                           mosaicRule=json.dumps(dict(mosaicMethod="esriMosaicLockRaster", lockRasterIds=ids))))
    description = json.loads(fetch(SERVICE + "/exportImage?" + query))
    extent = description["extent"]
    if not all(math.isclose(extent[k], v, rel_tol=0, abs_tol=0.001)
               for k, v in zip(("xmin", "ymin", "xmax", "ymax"), box)):
        raise ValueError("NC OneMap returned a different projected extent")
    image = Image.open(BytesIO(fetch(description["href"]))).convert("RGBA")
    if image.size != (4000, 2400) or image.getextrema()[3] != (255, 255):
        raise ValueError("NC OneMap returned incomplete imagery for " + str(part))
    return (col * 4000, row * 2400), image.convert("RGB")


def write_pyramid(native):
    for spacing in (2, 1, 0.5):
        raster = native if spacing == NATIVE else native.resize(
            (int(WIDTH / spacing), int(HEIGHT / spacing)), Image.Resampling.LANCZOS)
        directory = ASSETS / "transou-detail" / str(spacing)
        directory.mkdir(parents=True, exist_ok=True)
        for y in range(0, raster.height, TILE):
            for x in range(0, raster.width, TILE):
                tile = raster.crop((x, y, min(x + TILE, raster.width), min(y + TILE, raster.height)))
                tile.save(directory / f"{x // TILE}-{y // TILE}.jpg", quality=89, optimize=True)
    native.resize((1500, 900), Image.Resampling.LANCZOS).save(ASSETS / "transou-aerial.jpg", quality=84, optimize=True)


def write_offline_overviews():
    script = ['"use strict";', "", "// Origin-clean overview textures for opening index.html directly.",
              "window.LandformAerialTextures = Object.freeze({"]
    for name in ("transou-aerial.jpg", "forsyth-aerial.jpg"):
        encoded = base64.b64encode((ASSETS / name).read_bytes()).decode("ascii")
        script.append('  "assets/' + name + '": "data:image/jpeg;base64," + [')
        script.extend('    "' + chunk + '",' for chunk in textwrap.wrap(encoded, 4096))
        script.append('  ].join(""),')
    (ASSETS / "aerial-textures.js").write_text("\n".join(script + ["});", ""]))


if __name__ == "__main__":
    ids = source_ids()
    native = Image.new("RGB", (int(WIDTH / NATIVE), int(HEIGHT / NATIVE)))
    with ThreadPoolExecutor(2) as pool:
        for offset, pixels in pool.map(lambda part: export_part(part, ids), [(0, 0), (1, 0), (0, 1), (1, 1)]):
            native.paste(pixels, offset)
    write_pyramid(native)
    write_offline_overviews()
    print("Built registered 0.5, 1, and 2 foot imagery from NC OneMap records", ids)
