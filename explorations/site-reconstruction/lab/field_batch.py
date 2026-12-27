"""Read a planner field batch in memory without inferring location or camera pose."""

import io
import stat
from struct import unpack
from zipfile import ZIP_STORED, BadZipFile, ZipFile

from PIL import Image, ImageOps

from headset import quest_frames

FIELD_MARKER = "landform-field-v1.txt"
MARKER_BYTES = b"Landform field photos 1\n"
MAX_BYTES = 96 * 1024**2
MAX_JPEG = 24 * 1024**2
ERROR = "Invalid field batch. Use the original ZIP downloaded from Edit."


def check(condition):
    if not condition:
        raise ValueError(ERROR)


def archive_frames(stream, limit):
    """The planner writes its format marker into the first local ZIP header."""
    stream.seek(0)
    marker = stream.read(30 + len(FIELD_MARKER))[30:]
    stream.seek(0)
    if marker != FIELD_MARKER.encode():
        yield from quest_frames(stream, limit)
        return

    try:
        # Bound directory size before ZipFile enumerates its entries. The
        # planner emits a conventional, single-disk ZIP without comments.
        size = stream.seek(0, 2)
        check(22 < size <= MAX_BYTES + 16384)
        stream.seek(-22, 2)
        magic, disk, first, here, count, length, start, comment = unpack("<4s4H2IH", stream.read())
        check(magic == b"PK\x05\x06" and disk == first == comment == 0)
        check(2 <= here == count <= limit + 1 and length <= 8192 and start + length == size - 22)
        with ZipFile(stream) as pack:
            entries = pack.infolist()
            check(len(entries) == count and entries[0].header_offset == 0)
            check(sum(f.file_size for f in entries) <= MAX_BYTES + len(MARKER_BYTES))
            for i, item in enumerate(entries):
                expected = f"views/{i:03d}.jpg" if i else FIELD_MARKER
                check(item.orig_filename == expected and item.filename == expected)
                check(stat.S_IFMT(item.external_attr >> 16) in (0, stat.S_IFREG))
                check(item.compress_type == ZIP_STORED and item.flag_bits in (0, 8))
                check(not item.comment and not item.extra)
                check(0 < item.file_size == item.compress_size <= MAX_JPEG)
            check(
                entries[0].file_size == len(MARKER_BYTES) and pack.read(entries[0]) == MARKER_BYTES
            )
            for i, item in enumerate(entries[1:], 1):
                with Image.open(io.BytesIO(pack.read(item)), formats=["JPEG"]) as photo:
                    check(photo.width * photo.height <= 55_000_000 and min(photo.size) >= 200)
                    gps = photo.getexif().get_ifd(34853)
                    image = ImageOps.exif_transpose(photo).convert("RGB")
                    image.info.clear()
                yield image, {"tag": 2 in gps and 4 in gps, "fieldPhoto": i}
    except (BadZipFile, OSError, ValueError, RuntimeError, Image.DecompressionBombError):
        raise ValueError(ERROR) from None
