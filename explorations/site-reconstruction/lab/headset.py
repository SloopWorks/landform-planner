"""Read a local, bounded Quest camera export without extracting archive paths."""

import io
import json
import math
import re
import stat
import zlib
from zipfile import ZIP_DEFLATED, ZIP_STORED, BadZipFile, ZipFile

from PIL import Image

MAX_PACK = 192 * 1024**2
MAX_PHOTO = 4 * 1024**2
MAX_MANIFEST = 128 * 1024
ARRAYS = {
    "intrinsics": 5,
    "distortion": 5,
    "rotation": 4,
    "translationM": 3,
    "activeArray": 4,
    "preCorrectionArray": 4,
}
SCALARS = {"poseReference", "sensorOrientation", "timestampSource"}
ERROR = "Invalid Quest camera ZIP. Use the original, complete version 1 export."


def check(ok):
    if not ok:
        raise ValueError(ERROR)


def unique(items):
    result = dict(items)
    check(len(result) == len(items))
    return result


def calibration(raw):
    """These are Camera2 characteristics in sensor coordinates, never a camera world pose."""
    check(isinstance(raw, dict) and set(raw) <= (ARRAYS.keys() | SCALARS))
    for key, value in raw.items():
        if key in SCALARS:
            check(type(value) is int and 0 <= value <= 2**31 - 1)
            if key == "sensorOrientation":
                check(value in (0, 90, 180, 270))
            continue
        check(isinstance(value, list) and len(value) == ARRAYS[key])
        check(all(type(x) in (int, float) and abs(x) < 1e8 and math.isfinite(x) for x in value))
        if key in ("activeArray", "preCorrectionArray"):
            check(all(type(x) is int for x in value))
            check(value[0] < value[2] and value[1] < value[3])
        elif key == "intrinsics":
            check(min(value[:2]) > 0)
        elif key == "rotation":
            check(abs(math.hypot(*value) - 1) < 0.01)
    return raw


def _frames(pack, limit):
    entries = pack.infolist()
    check(2 <= len(entries) <= limit + 1)
    names = {f.filename for f in entries}
    check(len(names) == len(entries) and "manifest.json" in names)
    check(sum(f.file_size for f in entries) <= MAX_PACK + MAX_MANIFEST)
    for item in entries:
        check(item.orig_filename == item.filename and not item.is_dir())
        check(stat.S_IFMT(item.external_attr >> 16) in (0, stat.S_IFREG))
        check(item.compress_type in (ZIP_DEFLATED, ZIP_STORED) and not item.flag_bits & 1)
        maximum = MAX_MANIFEST if item.filename == "manifest.json" else MAX_PHOTO
        check(0 < item.file_size <= maximum)
    doc = json.loads(pack.read("manifest.json").decode("utf8"), object_pairs_hook=unique)
    check(isinstance(doc, dict) and set(doc) == {"format", "version", "frames"})
    check(doc["format"] == "landform.quest.capture")
    check(type(doc["version"]) is int and doc["version"] == 1)
    frames = doc["frames"]
    check(isinstance(frames, list) and len(frames) == len(entries) - 1)
    previous = 0
    sensor = None
    for index, frame in enumerate(frames, 1):
        check(isinstance(frame, dict))
        check(set(frame) == {"file", "timestampNs", "calibration", "eye", "width", "height"})
        t = frame["timestampNs"]
        check(isinstance(t, str) and re.fullmatch(r"0|[1-9][0-9]{0,18}", t))
        check(previous < int(t) <= 2**63 - 1)
        previous = int(t)
        name = f"frame_{index:04d}_{t}.jpg"
        check(frame["file"] == name and name in names)
        dims = frame["width"], frame["height"]
        check(all(type(n) is int and 200 <= n <= 1728 and n % 2 == 0 for n in dims))
        check(frame["eye"] in ("left", "right"))
        info = calibration(frame["calibration"])
        current = frame["eye"], dims, info
        check(sensor is None or sensor == current)
        sensor = current
        with Image.open(io.BytesIO(pack.read(name)), formats=["JPEG"]) as photo:
            check(photo.size == dims and photo.getexif().get(274, 1) == 1)
            image = photo.convert("RGB")
            image.info.clear()
        yield (
            image,
            {
                "quest": {
                    "eye": frame["eye"],
                    "timestampNs": t,
                    "originalSize": list(dims),
                    "calibration": info,
                },
                "tag": False,
            },
        )


def quest_frames(stream, limit):
    try:
        check(0 < stream.seek(0, 2) <= MAX_PACK)
        stream.seek(0)
        with ZipFile(stream) as pack:
            yield from _frames(pack, limit)
    except (
        ValueError,
        OSError,
        EOFError,
        BadZipFile,
        RuntimeError,
        zlib.error,
        Image.DecompressionBombError,
    ):
        raise ValueError(ERROR) from None
