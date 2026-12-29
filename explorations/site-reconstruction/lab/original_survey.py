"""Inspect original photo anchors or explicitly release a surveyed comparison.

This separate workflow asserts no lab training lineage. The survey record and
independence of its check marks must be verified by the operator. The geometry
tests cannot establish those facts or generalize accuracy beyond the controls.
"""

import argparse
import hashlib
import json
import os
import re
import struct
from datetime import date
from pathlib import Path

import cv2
import numpy as np

from original_cameras import load_original
from place import MAX_BYTES, study_frame
from register import MAX_REFERENCE_ERROR, register, require, triangulate
from splat import ROOT
from surface import inside

CONTROL_BYTES = 1024 * 1024
ANCHOR_BYTES = 64 * 1024
FORMAT = "landform-original-survey-1"


def _private(path, suffix):
    require(
        path.suffix.lower() == suffix
        and not path.resolve().is_relative_to(ROOT.parents[2]),
        f"Choose a private {suffix} file outside the checkout.",
    )


def _write(path, obj, limit, *, compact=False):
    options = (
        {"ensure_ascii": False, "separators": (",", ":")} if compact else {"indent": 2}
    )
    payload = json.dumps(obj, allow_nan=False, **options).encode("utf-8")
    require(len(payload) <= limit, "Output exceeds the private file limit.")
    with path.open("xb") as output:
        output.write(payload)


def _unique(items):
    result = dict(items)
    require(len(result) == len(items), "Duplicate field or observation.")
    return result


def _read(path):
    require(
        not path.is_symlink()
        and path.is_file()
        and 0 < path.stat().st_size <= CONTROL_BYTES,
        "Invalid controls file or size.",
    )
    with path.open("rb") as source:
        raw = source.read(CONTROL_BYTES + 1)
    require(len(raw) <= CONTROL_BYTES, "Oversized controls.")
    return raw


def _canonical(text):
    # shared/gaussian-placement.ts checks String(Number(n)) === n on both NW axes.
    try:
        value = float(text)
    except ValueError:
        return False
    if value == 0:
        return text == "0"
    if 1e-6 <= abs(value) < 1e21:
        return text == np.format_float_positional(value, trim="-")
    return text == np.format_float_scientific(value, trim="-", exp_digits=1)


def _frame(frame):
    require(
        type(frame) is str
        and len(frame) <= 200
        and study_frame(frame)
        and all(_canonical(x) for x in frame.split()[2:4]),
        "Use the exact projected study frame and known vertical datum.",
    )


def _accuracy(accuracy):
    require(
        type(accuracy) in (int, float) and 0 < accuracy <= MAX_REFERENCE_ERROR,
        "Use known reference uncertainty up to 0.10 m.",
    )


def template(original, index, *, frame=None, accuracy=None):
    """Fresh marks in original, unrotated JPEG pixels. No derived observations."""
    if frame is not None:
        _frame(frame)
    if accuracy is not None:
        _accuracy(accuracy)
    require(type(index) is int and 0 <= index < 6, "Choose a valid viewer path.")
    frames = [
        {
            "name": name,
            "station": station,
            "size": list(original.sizes[name]),
            "sha256": original.image_digests[name],
        }
        for name, station in sorted(original.stations.items(), key=lambda pair: pair[1])
    ]
    require(
        set(original.stations) == set(original.cameras)
        and all(
            type(value) is str and re.fullmatch("[0-9a-f]{64}", value)
            for value in [
                original.sha256,
                original.fingerprint,
                *(f["sha256"] for f in frames),
            ]
        ),
        "Incomplete original camera identity.",
    )
    return {
        "format": FORMAT,
        "sha256": original.sha256,
        "fingerprint": original.fingerprint,
        "index": index,
        "frames": frames,
        "frame": frame,
        "accuracy": accuracy,
        "synthetic": None,
        "confirmed": False,
        "survey": {"reference": "", "date": None, "independent": False},
        "marks": [
            {
                "id": f"{prefix}{i + 1}",
                "label": "",
                "role": role,
                "eus": [None, None, None],
                "observations": {},
            }
            for role, prefix, count in (("fit", "F", 5), ("check", "C", 2))
            for i in range(count)
        ],
    }


def lenses(original, index):
    """Optional editor guidance, in the reconstruction's own arbitrary frame.

    No geographic reference, controls, image bytes, or solved points. A
    companion can assist a human pick but is never a registration input.
    """
    data = template(original, index)
    # A portable checksum catches accidental calibration edits in this optional
    # file. Survey verification always reopens the trusted sources independently.
    checksum = hashlib.sha256(bytes.fromhex(data["fingerprint"]))
    for f in data["frames"]:
        camera = original.cameras[f["name"]]
        for key in ("K", "dist", "R", "t"):
            checksum.update(np.asarray(camera[key], dtype="<f8").tobytes())
    return {
        "format": "landform-original-lenses-1",
        "calibrationSha256": checksum.hexdigest(),
        "sha256": data["sha256"],
        "fingerprint": data["fingerprint"],
        "index": index,
        "frames": data["frames"],
        "cameras": {
            name: {
                "size": list(original.sizes[name]),
                **{key: camera[key].tolist() for key in ("K", "dist", "R", "t")},
            }
            for name, camera in original.cameras.items()
        },
    }


def _manifest(spec, expected):
    require(
        type(spec) is dict
        and spec.keys() == expected.keys()
        and spec["format"] == FORMAT,
        "Use the original survey template without extra fields.",
    )
    # Python numeric equality alone would accept a Boolean station or index.
    require(
        type(spec["index"]) is int
        and all(
            spec[key] == expected[key]
            for key in ("index", "sha256", "fingerprint", "frames")
        )
        and all(
            type(f["station"]) is int and all(type(d) is int for d in f["size"])
            for f in spec["frames"]
        ),
        "Scene or registered original frame manifest changed.",
    )


def _validate(spec, expected):
    _manifest(spec, expected)
    require(
        spec["frame"] == expected["frame"] and spec["accuracy"] == expected["accuracy"],
        "Study frame or survey accuracy differs from the explicit reference.",
    )
    require(
        spec["synthetic"] is False and spec["confirmed"] is True,
        "Confirm real original observations and the common surveyed frame.",
    )
    proof = spec["survey"]
    require(
        type(proof) is dict
        and proof.keys() == expected["survey"].keys()
        and proof["independent"] is True,
        "Verify independent check marks against the survey record.",
    )
    ref, day = proof["reference"], proof["date"]
    require(
        type(ref) is str
        and 1 <= len(ref) <= 120
        and ref.isprintable()
        and any(c.isalnum() for c in ref)
        and ref.strip().casefold()
        not in (
            "unknown",
            "none",
            "null",
            "undefined",
            "unset",
            "n/a",
            "tbd",
            "synthetic",
            "estimated",
        )
        and type(day) is str
        and re.fullmatch("[0-9]{4}-[0-9]{2}-[0-9]{2}", day)
        and date.fromisoformat(day) <= date.today(),
        "Supply a survey record identifier and actual survey date (YYYY-MM-DD).",
    )
    _marks(spec)


def _marks(spec):
    marks = spec["marks"]
    require(
        type(marks) is list and 7 <= len(marks) <= 32, "Use 7 to 32 surveyed marks."
    )
    for mark in marks:
        require(
            type(mark) is dict
            and mark.keys() - {"label"} == {"id", "role", "eus", "observations"}
            and type(mark["id"]) is str
            and mark["id"].isprintable()
            and type(mark.get("label", "")) is str
            and len(mark.get("label", "")) <= 80
            and mark.get("label", "").isprintable(),
            "Use surveyed marks with original pixels only.",
        )
        # Templates and the editor reserve uppercase F1…F32 and C1…C32.
        # A role swap can preserve both counts and still compromise the checks.
        name = mark["id"].strip()
        if re.fullmatch(r"[FC](?:[1-9]|[12][0-9]|3[0-2])", name):
            require(
                mark["role"] == ("fit" if name[0] == "F" else "check"),
                "Restore the original role for each generated survey point.",
            )


def _critical_cameras(observations, original):
    """Retry a passing mark without each view. Return zero-based station indices."""
    critical = []
    for photo in observations:
        remaining = observations.copy()
        del remaining[photo]
        try:
            triangulate(remaining, original.cameras, original.sizes)
        except (ValueError, np.linalg.LinAlgError, cv2.error, ArithmeticError):
            critical.append(original.stations[photo])
    return sorted(critical)


def _image_rows(spec, original, index, frame):
    """Screen and anchors share the same validation and original camera rays."""
    expected = template(original, index, frame=frame)
    _manifest(spec, expected)
    _marks(spec)
    if spec["frame"] is not None:
        _frame(spec["frame"])
    require(
        frame is None or frame == spec["frame"], "Study frame differs from the draft."
    )
    if spec["accuracy"] is not None:
        _accuracy(spec["accuracy"])
    proof = spec["survey"]
    require(
        (spec["synthetic"] is None or spec["synthetic"] is False)
        and type(spec["confirmed"]) is bool
        and type(proof) is dict
        and proof.keys() == expected["survey"].keys()
        and type(proof["independent"]) is bool
        and type(proof["reference"]) is str
        and len(proof["reference"]) <= 120
        and proof["reference"].isprintable()
        and (
            proof["date"] is None
            or (
                type(proof["date"]) is str
                and re.fullmatch("[0-9]{4}-[0-9]{2}-[0-9]{2}", proof["date"])
                and date.fromisoformat(proof["date"]) <= date.today()
            )
        ),
        "Invalid draft survey record.",
    )
    seen = set()
    for number, mark in enumerate(spec["marks"], 1):
        name = mark["id"].strip()
        eus, observations = mark["eus"], mark["observations"]
        require(
            0 < len(name) <= 40
            and name not in seen
            and mark["role"] in ("fit", "check")
            and type(eus) is list
            and len(eus) == 3
            and all(
                v is None or (type(v) in (int, float) and abs(v) <= 1e6) for v in eus
            )
            and type(observations) is dict
            and len(observations) <= 48,
            f"Invalid draft mark {number}.",
        )
        seen.add(name)
        # Validate even the first two pixels. triangulate stops at its minimum
        # view count before checking the observations in an incomplete draft.
        for photo, pixel in observations.items():
            require(
                photo in original.cameras
                and type(pixel) is list
                and len(pixel) == 2
                and all(
                    type(v) in (int, float) and 0 <= v < bound
                    for v, bound in zip(pixel, original.sizes[photo])
                ),
                f"Mark {number} needs valid original JPEG pixels.",
            )
        point = None
        row = {"mark": number, "views": len(observations), "maxPx": None, "error": None}
        try:
            point, row["maxPx"] = triangulate(
                observations, original.cameras, original.sizes
            )
        except (np.linalg.LinAlgError, cv2.error, ArithmeticError):
            row["error"] = "Could not resolve the original camera rays."
        except ValueError as exc:
            row["error"] = str(exc)
        yield mark, point, row


def screen(spec, original, index, *, frame=None, omit_one=False):
    """Report image geometry alone. Unknown targets and incomplete views are expected."""
    rows = []
    # Keep free text, IDs, images and coordinates out of the terminal even
    # when the operator has filled in the survey.
    for mark, _, row in _image_rows(spec, original, index, frame):
        if omit_one:
            row["criticalCameras"] = (
                [s + 1 for s in _critical_cameras(mark["observations"], original)]
                if row["error"] is None
                else None
            )
        rows.append(row)
    return {
        "passed": sum(r["error"] is None for r in rows),
        "total": len(rows),
        "marks": rows,
    }


def anchors(spec, original, index, *, frame=None):
    """Export centered display points for inspection. No survey fit or placement."""
    marks = []
    for mark, point, row in _image_rows(spec, original, index, frame):
        if point is None:
            continue
        name = mark["id"].strip()
        label = mark.get("label", "")
        require(
            not re.search(r"[<>]", name + label),
            "Remove angle brackets from anchor IDs and labels.",
        )
        # Use the very same centered display space as the exact .lfgauss.
        # A worksheet's geographic coordinates never enter this calculation.
        display = original.display_scale * (
            original.display_basis @ (point - original.first_center)
        ) + [0.0, 0.0, 3.2]
        require(
            np.all(np.abs(display) <= 1e6),
            "A photo anchor falls outside the supported display range.",
        )
        marks.append(
            {
                "id": name,
                "label": label,
                "role": mark["role"],
                "display": display.tolist(),
                "stations": sorted(original.stations[p] for p in mark["observations"]),
                "critical": _critical_cameras(mark["observations"], original),
                "maxPx": row["maxPx"],
            }
        )
    require(marks, "No photo anchors passed. Run screen to inspect the original picks.")
    return {
        "format": "landform-photo-anchors-1",
        "sha256": original.sha256,
        "fingerprint": original.fingerprint,
        "marks": marks,
    }


def _transform(original, rotation, scale, offset):
    # d = display_scale B (q - C) + pivot, EUS = scale R q + offset.
    # Invert the display change of basis before applying the survey similarity.
    axes = rotation @ original.display_basis.T
    require(
        np.allclose(axes @ axes.T, np.eye(3), rtol=0, atol=1e-6)
        and abs(np.linalg.det(axes) - 1) <= 1e-6
        and original.display_scale > 0,
        "Invalid display basis.",
    )
    metres = float(scale / original.display_scale)
    require(1e-4 <= metres <= 1e4, "Invalid display scale.")
    origin = (
        offset + scale * (rotation @ original.first_center) - metres * 3.2 * axes[:, 2]
    )
    require(np.abs(origin).max() <= 1e6, "Invalid display origin.")
    return origin.tolist(), axes.ravel().tolist(), metres


def review(spec, original, index, *, frame, accuracy):
    _frame(frame)
    _accuracy(accuracy)
    _validate(spec, template(original, index, frame=frame, accuracy=accuracy))
    # Always re-triangulate from original pixels, including every held-out
    # check. register also checks distortion, parallax and target geometry.
    rotation, scale, offset, hull, stats = register(
        spec, original.cameras, original.sizes
    )
    points = scale * (original.xyz @ rotation.T) + offset
    support = int(inside(points, hull).sum())
    require(support >= 100, "Too few stable points inside the control footprint.")
    origin, axes, metres = _transform(original, rotation, scale, offset)
    result = {
        "format": "landform-gaussian-placement-1",
        "sha256": original.sha256,
        "frame": frame,
        "accuracy": accuracy,
        "checks": stats["check"]["n"],
        "maximum": stats["check"]["maximum"],
        "originEUSm": origin,
        "displayToEUS": axes,
        "metresPerUnit": metres,
        "hullESm": hull.tolist(),
    }
    return result, {
        "fit": stats["fit"],
        "check": stats["check"],
        "stableInHull": support,
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument(
        "action", choices=("prepare", "lenses", "screen", "anchors", "check", "release")
    )
    parser.add_argument("viewer", type=Path)
    parser.add_argument("scene", type=Path, help="Matching centered .lfgauss")
    parser.add_argument(
        "sparse", type=Path, help="Trusted original sparse reconstruction"
    )
    parser.add_argument("images", type=Path, help="Original registered JPEG directory")
    parser.add_argument(
        "controls", type=Path, help="Private worksheet JSON or new .lflenses for lenses"
    )
    parser.add_argument(
        "output",
        nargs="?",
        type=Path,
        help="New .lfanchors for anchors or .lfplace for release",
    )
    parser.add_argument("--index", type=int, default=0, help="Zero-based viewer path")
    parser.add_argument(
        "--frame", help="Exact projected study label, required for check and release"
    )
    parser.add_argument(
        "--accuracy", type=float, help="Known reference uncertainty in metres"
    )
    parser.add_argument(
        "--omit-one",
        action="store_true",
        help="Screen only. List one-based cameras whose removal breaks each passing mark.",
    )
    args = parser.parse_args(argv)
    try:
        require(
            not args.omit_one or args.action == "screen",
            "Use --omit-one only with screen.",
        )
        require(
            (args.action in ("anchors", "release")) == (args.output is not None),
            "Only anchors and release require a private output path.",
        )
        if args.action == "lenses":
            _private(args.controls, ".lflenses")
            require(
                args.frame is None and args.accuracy is None,
                "Camera guidance uses no measured reference. Omit --frame and --accuracy.",
            )
            original = load_original(
                args.viewer, args.index, args.scene, args.sparse, args.images
            )
            _write(args.controls, lenses(original, args.index), CONTROL_BYTES)
            print(
                "Saved private camera guidance. Only original images can supply observations."
            )
            return
        _private(args.controls, ".json")
        if args.output:
            _private(
                args.output, ".lfanchors" if args.action == "anchors" else ".lfplace"
            )
        if args.action in ("check", "release"):
            _frame(args.frame)
            _accuracy(args.accuracy)
        if args.action in ("screen", "anchors"):
            require(
                args.accuracy is None,
                "Use original photo geometry only. Omit --accuracy.",
            )
        if args.action != "prepare":
            controls = _read(args.controls)
            spec = json.loads(controls.decode("utf-8"), object_pairs_hook=_unique)
        original = load_original(
            args.viewer, args.index, args.scene, args.sparse, args.images
        )
        if args.action == "prepare":
            spec = template(
                original, args.index, frame=args.frame, accuracy=args.accuracy
            )
            _write(args.controls, spec, CONTROL_BYTES)
            print(
                "Prepared empty controls. Verify each survey target and original JPEG."
            )
            return
        if args.action == "screen":
            report = screen(
                spec, original, args.index, frame=args.frame, omit_one=args.omit_one
            )
            require(
                controls == _read(args.controls),
                "The controls changed during screening.",
            )
            print(
                "Original photo geometry only. This does not verify location or survey accuracy."
            )
            print(json.dumps(report, allow_nan=False))
            return
        if args.action == "anchors":
            data = anchors(spec, original, args.index, frame=args.frame)
            require(
                controls == _read(args.controls),
                "The controls changed during anchor export.",
            )
            _write(args.output, data, ANCHOR_BYTES, compact=True)
            count = len(data["marks"])
            print(
                f"Saved {count} private photo anchors. Omitted {len(spec['marks']) - count} "
                "incomplete or failed points. No geographic placement."
            )
            return
        result, report = review(
            spec, original, args.index, frame=args.frame, accuracy=args.accuracy
        )
        require(
            controls == _read(args.controls),
            "The controls changed during verification.",
        )
        if args.action == "release":
            _write(args.output, result, MAX_BYTES)
            print("Wrote a private comparison. Field placement remains advisory.")
        print(
            "Control errors in metres [horizontal, vertical]. Checks apply to these marks only."
        )
        print(json.dumps(report, allow_nan=False))
    except OSError:
        parser.error("Cannot read the selected inputs or create a new private output.")
    except (
        ValueError,
        TypeError,
        KeyError,
        IndexError,
        ArithmeticError,
        RuntimeError,
        struct.error,
        cv2.error,
        np.linalg.LinAlgError,
    ) as exc:
        parser.error(f"Cannot complete the original survey. {exc}")


if __name__ == "__main__":
    os.umask(0o077)
    main()
