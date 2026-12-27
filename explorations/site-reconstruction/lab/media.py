"""Local intake. Preserve the actual frame time, never turn a file tag into a pose."""

import json
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
from PIL import Image, ImageOps
from pillow_heif import register_heif_opener

from field_batch import archive_frames


def require(condition, message):
    if not condition:
        raise ValueError(message)


register_heif_opener()
MAX_VIEWS = 48
MAX_EDGE = 1440


def movie(stream):
    # The demuxer needs seekable input. Werkzeug provides a spooled file.
    with TemporaryDirectory() as scratch:
        stream.seek(0)
        result = subprocess.run(
            [sys.executable, str(Path(__file__).with_name("clip.py")), scratch],
            stdin=stream,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=120,
            check=True,
        )
        frames = json.loads(result.stdout)
        require(isinstance(frames, list), frames)
        for i, meta in enumerate(frames):
            with Image.open(Path(scratch) / f"{i}.png") as image:
                yield image, meta


def still(stream):
    with Image.open(stream, formats=["JPEG", "PNG", "HEIF"]) as image:
        require(image.width * image.height <= 55_000_000, "Use stills of at most 55 megapixels.")
        gps = image.getexif().get_ifd(34853)
        yield (ImageOps.exif_transpose(image).convert("RGB"), {"tag": 2 in gps and 4 in gps})


def prepare(files, directory: Path):
    manifest = []
    signatures = []
    skipped = 0
    for number, item in enumerate(files, start=1):
        suffix = Path(item.filename).suffix.lower()
        decode = movie if suffix in (".mov", ".m4v", ".mp4") else still
        frames = archive_frames(item.stream, MAX_VIEWS) if suffix == ".zip" else decode(item.stream)
        for image, meta in frames:
            image.thumbnail((MAX_EDGE, MAX_EDGE), Image.Resampling.LANCZOS)
            require(min(image.size) >= 200, "Use frames with at least 200 px on the short side.")
            thumb = np.asarray(image.resize((48, 32)).convert("L"), dtype=np.int16)
            if any(np.abs(thumb - other).mean() < 1.5 for other in signatures):
                skipped += 1
                continue
            signatures.append(thumb)
            require(len(manifest) < MAX_VIEWS, "Over 48 distinct views. Use a shorter batch.")
            name = f"{len(manifest):03d}.jpg"
            image.info.clear()
            image.save(directory / name, quality=95)
            manifest.append(dict(name=name, source=number, size=image.size, **meta))
    require(len(manifest) >= 5, "Provide at least five distinct overlapping views. Move sideways.")
    return manifest, skipped
