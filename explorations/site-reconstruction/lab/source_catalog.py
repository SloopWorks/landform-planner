"""One private, opt-in provenance snapshot for a completed local training run."""

import hashlib
import re
import sqlite3
from contextlib import closing
from datetime import UTC, datetime, timedelta
from fractions import Fraction
from pathlib import Path
from uuid import uuid4

from splat import check

SCHEMA = Path(__file__).resolve().parents[1] / "provenance" / "schema.sql"


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def claim(db, asset, key, text, *, generated=False):
    event, basis = (
        ("generated", "local trainer") if generated else ("acquired", "EXIF DateTimeOriginal")
    )
    check(
        re.fullmatch(
            r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:[.][0-9]{1,9})?"
            r"(?:[+-](?:(?:0[0-9]|1[0-3]):[0-5][0-9]|14:00))?",
            text,
        )
        and not text.endswith("-00:00"),
        "Invalid capture timestamp.",
    )
    value = datetime.fromisoformat(text)
    day = us = None
    if value.tzinfo is None:
        day = value.date().isoformat()
    else:
        elapsed = value - datetime(1970, 1, 1, tzinfo=UTC)
        us = elapsed // timedelta(microseconds=1)
    db.execute(
        """INSERT INTO time_claim
           (revision,asset_id,event,basis,source_text,precision,start_us,end_us,first_day,last_day)
           VALUES (?,?,?,?,?,?,?,?,?,?)""",
        (
            key,
            asset,
            event,
            basis,
            text,
            "subsecond" if "." in text else "second",
            us,
            us,
            day,
            day,
        ),
    )


def write_catalog(destination, audit, archive_hash, model_hash):
    """Called by train only for its own ZIP and freshly exported LFGAUSS1."""
    data = audit.get("provenance")
    selected = sorted(c["name"] for c in audit["recoveredCameras"])
    frames = {f["name"]: f for f in audit["frames"]}
    check(len(frames) == len(audit["frames"]) and 1 <= len(selected) <= 48, "Invalid frame list.")
    synthetic = audit["synthetic"]
    sources = {}
    if data is not None:
        check(
            data["format"] == "landform-sources-1" and data["trainingFrames"] == selected,
            "Training subset does not match recovered cameras.",
        )
        sources = {item["source"]: item for item in data["sources"]}
        check(len(sources) == len(data["sources"]), "Ambiguous source list.")

    # Fresh output per run. No service, background jobs, persistent connection or updates.
    destination.touch(mode=0o600, exist_ok=False)
    with closing(sqlite3.connect(destination)) as db, db:
        db.executescript(SCHEMA.read_text())
        visit = f"intake:{archive_hash}"
        # Even a bit-for-bit repeat is a distinct processing event.
        run = "run:" + uuid4().hex
        db.executemany(
            "INSERT INTO origin (id,revision,kind,agent,version) VALUES (?,?,?,?,?)",
            [
                (1, visit, "synthetic" if synthetic else "visit", "local intake", "1"),
                (2, run, "run", "local Brush training", "0.3.0"),
            ],
        )

        def asset(origin, key, kind, sha=None, item=None):
            if sha is not None:
                check(re.fullmatch("[a-f0-9]{64}", sha), "Invalid SHA-256 digest.")
            return db.execute(
                """INSERT INTO asset (revision,origin_id,kind,format_version,digest,source_item)
                   VALUES (?,?,?,1,?,?)""",
                (key, origin, kind, "sha256:" + sha if sha else None, item),
            ).lastrowid

        originals, members = {}, set()
        for name in selected:
            frame = frames[name]
            number = frame["source"]
            check(type(number) is int and 0 <= number <= 48, "Invalid source number.")
            kind = "quest" if "quest" in frame else "video" if "pts" in frame else "photo"
            # Older lab archives omit digests and capture dates. Leave those unknown.
            meta = sources.get(number, {})
            if data is not None and not synthetic:
                check(meta.get("kind") == kind and meta.get("sha256"), "Missing source evidence.")
            if number not in originals:
                key = f"{visit}:input:{number}"
                original = asset(1, key, kind, meta.get("sha256"), str(number))
                originals[number] = original
                if kind == "photo" and not synthetic and meta.get("captured"):
                    claim(db, original, key + ":exif", meta["captured"])
            original = originals[number]
            if kind == "photo":
                members.add(original)
                continue
            frame_id = asset(1, f"{visit}:frame:{name}", "frame", item=name)
            if kind == "quest":
                track, ticks, rate = "device", frame["quest"]["timestampNs"], Fraction(1, 10**9)
            else:
                track, ticks = "video-0", frame["pts"]
                check(
                    re.fullmatch(r"[0-9]{1,10}(/[0-9]{1,10})?", frame["timeBase"]),
                    "Invalid time base.",
                )
                rate = Fraction(frame["timeBase"])
            check(re.fullmatch(r"-?[0-9]{1,19}", str(ticks)) and rate > 0, "Invalid frame clock.")
            db.execute(
                "INSERT INTO frame_clock VALUES (?,?,?,?,?,?)",
                (frame_id, original, track, int(ticks), rate.numerator, rate.denominator),
            )
            members.add(frame_id)

        archive = asset(2, visit + ":archive", "training-zip", archive_hash)
        group = asset(2, visit + ":selected", "set")
        db.executemany(
            "INSERT INTO dependency VALUES (?,'member',?)", [(group, i) for i in sorted(members)]
        )
        model = asset(2, run + ":model", "gaussian", model_hash)
        db.execute(
            "INSERT INTO dependency VALUES (?,'training',?), (?,'archive',?)",
            (model, group, model, archive),
        )
        claim(db, model, run + ":generated", datetime.now(UTC).isoformat(), generated=True)
