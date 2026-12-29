"""Export private camera-to-source dates from a trusted, matching --catalog run."""

import argparse
import json
import os
import re
import sqlite3
import struct
from collections import Counter
from contextlib import closing
from datetime import datetime
from fractions import Fraction
from pathlib import Path
from zipfile import BadZipFile, ZipFile

from place import matching_run, recover_transform
from source_catalog import digest
from splat import ROOT, check

MAX_BYTES = 16 * 1024


def capture_time(text):
    # Preserve the original precision and offset. An unzoned wall clock
    # remains local. The archive never uses a generation time for acquisition.
    if text is not None:
        check(
            isinstance(text, str)
            and re.fullmatch(
                r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:[.][0-9]{1,9})?"
                r"(?:[+-](?:(?:0[0-9]|1[0-3]):[0-5][0-9]|14:00))?",
                text,
            )
            and not text.endswith("-00:00"),
            "Invalid capture timestamp.",
        )
        datetime.fromisoformat(text)
    return text


def verify_members(catalog, model_hash, synthetic, expected):
    # A set has no order. Match the exact selected sources and any frame
    # clocks against the ZIP, including repeated exposures from one recording.
    uri = catalog.resolve().as_uri() + "?mode=ro&immutable=1"
    with closing(sqlite3.connect(uri, uri=True)) as db:
        db.execute("PRAGMA trusted_schema = OFF")
        rows = db.execute(
            """
            SELECT src.source_item, src.kind, src.digest, t.source_text, t.basis,
                   member.kind, member.source_item, fc.track, fc.ticks, fc.seconds_num, fc.seconds_den
            FROM asset model
            JOIN dependency trained ON trained.output_id=model.id AND trained.role='training'
            JOIN asset inputs ON inputs.id=trained.input_id AND inputs.kind='set'
                             AND inputs.origin_id=model.origin_id
            JOIN dependency used ON used.output_id=inputs.id AND used.role='member'
            JOIN asset member ON member.id=used.input_id
            LEFT JOIN frame_clock fc ON fc.frame_id=member.id
            JOIN asset src ON src.id=coalesce(fc.recording_id, member.id)
                          AND src.origin_id=member.origin_id
            JOIN origin o ON o.id=src.origin_id AND o.kind=?
            LEFT JOIN current_claim t ON t.asset_id=src.id AND t.event='acquired'
            WHERE model.kind='gaussian' AND model.digest=?
            LIMIT 49
            """,
            ("synthetic" if synthetic else "visit", "sha256:" + model_hash),
        ).fetchall()
    check(Counter(rows) == Counter(expected), "Catalog and training source evidence disagree.")


def camera_dates(audit, catalog, model_hash):
    synthetic = audit["synthetic"]
    check(type(synthetic) is bool, "Missing origin type.")
    names = [pose["name"] for pose in audit["recoveredCameras"]]
    frames = {f["name"]: f for f in audit["frames"]}
    check(
        len(frames) == len(audit["frames"]) <= 48
        and names == sorted(set(names))
        and all(re.fullmatch(r"[0-9]{3}[.]jpg", name) and name in frames for name in names),
        "Ambiguous camera frame order.",
    )
    data = audit.get("provenance")
    records = {}
    if data is not None:
        check(
            data["format"] == "landform-sources-1"
            and data["trainingFrames"] == names
            and len(data["sources"]) <= 48,
            "Wrong training frame list.",
        )
        for item in data["sources"]:
            number = item["source"]
            check(type(number) is int and number not in records, "Ambiguous source number.")
            records[number] = item

    sources, cameras, expected = [], [], []
    indices = {}
    for name in names:
        frame = frames[name]
        number = frame["source"]
        check(type(number) is int and 0 <= number <= 48, "Invalid source number.")
        kind = "quest" if "quest" in frame else "video" if "pts" in frame else "photo"
        meta = records.get(number, {})
        sha = meta.get("sha256")
        if meta or (data is not None and not synthetic):
            check(
                meta.get("kind") == kind
                and isinstance(sha, str)
                and re.fullmatch("[a-f0-9]{64}", sha),
                "Missing or inconsistent source identity.",
            )
        # Legacy archives have no original hashes or acquisition evidence.
        # Presentation and device ticks are only relative clocks.
        acquired = capture_time(meta.get("captured")) if kind == "photo" and not synthetic else None
        if number not in indices:
            indices[number] = len(sources)
            sources.append({"sha256": sha, "acquired": acquired})
        cameras.append(indices[number])

        clock = (None, None, None, None)
        if kind == "quest":
            clock = ("device", int(frame["quest"]["timestampNs"]), 1, 10**9)
        elif kind == "video":
            check(
                re.fullmatch(r"[0-9]{1,10}(/[0-9]{1,10})?", frame["timeBase"]), "Invalid time base."
            )
            rate = Fraction(frame["timeBase"])
            clock = ("video-0", int(frame["pts"]), rate.numerator, rate.denominator)
        expected.append(
            (
                str(number),
                kind,
                "sha256:" + sha if sha else None,
                acquired,
                "EXIF DateTimeOriginal" if acquired else None,
                "photo" if kind == "photo" else "frame",
                str(number) if kind == "photo" else name,
                *clock,
            )
        )
    verify_members(catalog, model_hash, synthetic, expected)
    return {
        "format": "landform-camera-dates-1",
        "sha256": model_hash,
        "sources": sources,
        "cameras": cameras,
    }


def scene_dates(archive, run, destination):
    check(
        destination.suffix.lower() == ".lfdates"
        and not destination.resolve().is_relative_to(ROOT.parents[2]),
        "Choose a new private .lfdates file outside the checkout.",
    )
    model, catalog = run / "model.lfgauss", run / "provenance.sqlite"
    check(
        20 <= model.stat().st_size <= 18_400_020 and 0 < archive.stat().st_size <= 513 * 1024**2,
        "Unexpected model or archive size.",
    )
    model_hash = digest(model)
    matching_run(catalog, digest(archive), model_hash)
    with ZipFile(archive) as pack:
        entries = pack.namelist()
        check(len(entries) == len(set(entries)) <= 54, "Unexpected training ZIP contents.")
        check(pack.getinfo("registration.json").file_size < 2_000_000, "Oversized audit.")
        audit = json.loads(pack.read("registration.json"))
        check(
            sorted(name for name in entries if name.startswith("images/"))
            == ["images/" + cam["name"] for cam in audit["recoveredCameras"]],
            "Camera order does not match the archived images.",
        )
    # Verify every station's orientation, lens and baseline in sequence.
    # No recovered coordinates or survey placement are exported.
    recover_transform(model, audit)
    data = camera_dates(audit, catalog, model_hash)
    payload = json.dumps(data, separators=(",", ":"), allow_nan=False).encode()
    check(len(payload) <= MAX_BYTES, "Oversized camera dates file.")
    with os.fdopen(
        os.open(destination, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb"
    ) as output:
        output.write(payload)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("run", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    try:
        scene_dates(args.archive, args.run, args.destination)
    except (
        BadZipFile,
        LookupError,
        ValueError,
        TypeError,
        AttributeError,
        OSError,
        RuntimeError,
        sqlite3.Error,
        struct.error,
        ArithmeticError,
    ) as exc:
        parser.error(f"Cannot verify private camera dates. {exc}")
    print("Wrote private source dates for this model's cameras. Unknown dates remain unknown.")
