"""No media, network or GPU. Build a real centered camera array and private snapshot."""

import base64
import json
import sqlite3
import struct
import subprocess
import sys
import unittest
from contextlib import closing
from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from gaussian import export_path
from scene_dates import MAX_BYTES, capture_time, scene_dates
from source_catalog import digest, write_catalog

LOCAL = "2024-02-29T07:08:09"
ZONED = "2024-02-29T17:22:59.123456789-07:00"


def fixture():
    frames = [
        {"source": 3},
        {"source": 1, "pts": "-500", "timeBase": "1/90000"},
        {"source": 2, "quest": {"timestampNs": "9007199254740993"}},
        {"source": 1, "pts": "700", "timeBase": "1/90000"},
        {"source": 4},
        {"source": 5},
    ]
    poses = []
    for i, frame in enumerate(frames):
        name = f"{i:03}.jpg"
        frame.update(name=name, size=[640, 480])
        poses.append(
            {
                "name": name,
                "eyeEUS": [i, 10, 0],
                "cameraToEUS": [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
                "pixelK": [[400, 0, 320], [0, 400, 240], [0, 0, 1]],
            }
        )
    # Prepared but unregistered images must not appear in the output.
    frames.insert(0, {"name": "018.jpg", "source": 6, "size": [640, 480]})
    return {
        "synthetic": False,
        "frames": frames,
        "recoveredCameras": poses,
        "provenance": {
            "format": "landform-sources-1",
            "trainingFrames": [p["name"] for p in poses],
            "sources": [
                {"source": 1, "kind": "video", "sha256": "a" * 64},
                {"source": 2, "kind": "quest", "sha256": "b" * 64},
                {"source": 3, "kind": "photo", "sha256": "c" * 64, "captured": LOCAL},
                {"source": 4, "kind": "photo", "sha256": "d" * 64, "captured": ZONED},
                {"source": 5, "kind": "photo", "sha256": "e" * 64, "captured": None},
            ],
        },
    }


class SceneDates(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.run_dir = Path(temp.name)
        self.archive = self.run_dir / "training.zip"
        self.model = self.run_dir / "model.lfgauss"
        self.catalog = self.run_dir / "provenance.sqlite"
        self.output = self.run_dir / "scene.lfdates"

    def prepare(self, audit, *, catalog_audit=None, reorder=False):
        with ZipFile(self.archive, "w") as pack:
            pack.writestr("registration.json", json.dumps(audit))
            for cam in audit["recoveredCameras"]:
                pack.writestr("images/" + cam["name"], b"synthetic")
        cameras = [
            {
                "C": pose["eyeEUS"],
                "R": [1, 0, 0, 0, 1, 0, 0, 0, 1],
                "depth": 4,
                "width": 640,
                "height": 480,
                "fx": 400,
                "fy": 400,
                "cx": 320,
                "cy": 240,
            }
            for pose in audit["recoveredCameras"]
        ]
        if reorder:
            cameras[0], cameras[1] = cameras[1], cameras[0]
        raw = struct.pack("<3f12e", 0, 0, 3, 1, 0, 0, 0, 1, 0, 0, 0, -2, -2, -2, 0)
        export_path(self.model, 1, base64.b64encode(raw), cameras, len(cameras) // 2)
        write_catalog(
            self.catalog, catalog_audit or audit, digest(self.archive), digest(self.model)
        )

    def test_cli_minimal_private_result_preserves_original_dates_and_relative_clocks(self):
        self.prepare(fixture())
        before = [digest(path) for path in (self.archive, self.model, self.catalog)]
        subprocess.run(
            [
                sys.executable,
                "-B",
                Path(__file__).with_name("scene_dates.py"),
                self.archive,
                self.run_dir,
                self.output,
            ],
            check=True,
            capture_output=True,
            timeout=30,
        )
        self.assertEqual(
            json.loads(self.output.read_bytes()),
            {
                "format": "landform-camera-dates-1",
                "sha256": digest(self.model),
                "sources": [
                    {"sha256": "c" * 64, "acquired": LOCAL},
                    {"sha256": "a" * 64, "acquired": None},
                    {"sha256": "b" * 64, "acquired": None},
                    {"sha256": "d" * 64, "acquired": ZONED},
                    {"sha256": "e" * 64, "acquired": None},
                ],
                "cameras": [0, 1, 2, 1, 3, 4],
            },
        )
        self.assertLessEqual(self.output.stat().st_size, MAX_BYTES)
        self.assertEqual(self.output.stat().st_mode & 0o077, 0)
        with self.assertRaises(FileExistsError):
            scene_dates(self.archive, self.run_dir, self.output)
        with self.assertRaises(ValueError):
            scene_dates(self.archive, self.run_dir, Path(__file__).with_suffix(".lfdates"))
        self.assertEqual(
            before, [digest(path) for path in (self.archive, self.model, self.catalog)]
        )

    def test_legacy_does_not_invent_capture_time_or_digest(self):
        audit = fixture()
        del audit["provenance"]
        self.prepare(audit)
        scene_dates(self.archive, self.run_dir, self.output)
        self.assertEqual(
            json.loads(self.output.read_bytes())["sources"],
            [{"sha256": None, "acquired": None}] * 5,
        )

    def test_digest_guards_for_both_files(self):
        self.prepare(fixture())
        for path in [self.archive, self.model]:
            original = path.read_bytes()
            path.write_bytes(original + b"x")
            with self.assertRaisesRegex(ValueError, "match"):
                scene_dates(self.archive, self.run_dir, self.output)
            path.write_bytes(original)
            self.assertFalse(self.output.exists())

    def test_reordered_centered_cameras(self):
        self.prepare(fixture(), reorder=True)
        with self.assertRaisesRegex(ValueError, "baseline"):
            scene_dates(self.archive, self.run_dir, self.output)
        self.assertFalse(self.output.exists())

    def test_source_mismatch_despite_matching_model_and_archive_digests(self):
        audit = fixture()
        different = deepcopy(audit)
        different["provenance"]["sources"][2]["sha256"] = "9" * 64
        self.prepare(audit, catalog_audit=different)
        with self.assertRaisesRegex(ValueError, "evidence"):
            scene_dates(self.archive, self.run_dir, self.output)
        self.assertFalse(self.output.exists())

    def test_frame_clock_mismatch(self):
        self.prepare(fixture())
        with closing(sqlite3.connect(self.catalog)) as db, db:
            db.execute("UPDATE frame_clock SET ticks=ticks+1 WHERE track='device'")
        with self.assertRaisesRegex(ValueError, "evidence"):
            scene_dates(self.archive, self.run_dir, self.output)
        self.assertFalse(self.output.exists())

    def test_invalid_clock_never_becomes_a_date(self):
        for value in [
            "2025-02-29T00:00:00",
            LOCAL + "-00:00",
            LOCAL + "+14:01",
            LOCAL + ".1234567890",
        ]:
            with self.assertRaises(ValueError):
                capture_time(value)


if __name__ == "__main__":
    unittest.main()
