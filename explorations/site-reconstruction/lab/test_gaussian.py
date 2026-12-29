"""Synthetic private appearance export and training lineage. No sockets or GPU."""

import base64
import io
import json
import sqlite3
import struct
import sys
import unittest
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from zipfile import ZipFile

import numpy as np
from PIL import Image

from app import create_app
from fixture import mixed_media
from gaussian import export
from media import original_time
from place import place, recover_transform, study_frame
from source_catalog import SCHEMA, digest, write_catalog
from splat import FIELDS, package
from train import train


def synthetic_trainer(command, **kwargs):
    """Stub the external Brush binary only. The rest of train runs unchanged."""
    path = Path(kwargs["cwd"]) / "fit_2400.ply"
    header = "ply\nformat binary_little_endian 1.0\nelement vertex 1\n"
    header += "".join(f"property float {n}\n" for n in FIELDS) + "end_header\n"
    path.write_bytes(
        header.encode() + struct.pack("<14f", 0, 0, 0, 2, 1, 0, 0, 1, 0, 0, 0, -2, -2, -2)
    )


class Gaussian(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)

    def test_inert_shared_viewer(self):
        path = self.folder / "viewer.html"
        result = self.folder / "scene.lfgauss"
        blob = struct.pack("<3f12e", 71, 12, 10, 1, 0, 0, 0, 1, 0, 0, 0, -2, -2, -2, 0)
        cam = {
            "C": [71, 12, 6],
            "R": [1, 0, 0, 0, 1, 0, 0, 0, 1],
            "depth": 4,
            "width": 640,
            "height": 480,
            "cx": 320,
            "cy": 240,
            "fx": 400,
            "fy": 400,
        }
        model = {
            "cameras": [cam],
            "start": 0,
            "count": 1,
            "payload": base64.b64encode(blob).decode(),
            "label": "hidden label",
            "tests": [dict(cam, original="data:image/jpeg;base64,private")],
        }
        package([model, dict(model, cameras=[dict(cam, time=1.25)])], path)
        export(path, result, 1)
        content = result.read_bytes()
        self.assertEqual(len(content), 136)
        self.assertEqual(struct.unpack_from("<8sIII", content), (b"LFGAUSS1", 1, 1, 0))
        self.assertAlmostEqual(struct.unpack_from("<f", content, 28)[0], 3.2, places=6)
        self.assertEqual(struct.unpack_from("<4f", content, 96), (1.25, 0, 0, 0))
        self.assertEqual(struct.unpack_from("<4e", content, 120), (0, 1, 0, 0))
        for token in [b"private", b"hidden label", b"jpeg", b"scripts"]:
            self.assertNotIn(token, content)
        with self.assertRaises(FileExistsError):
            export(path, result)
        with self.assertRaisesRegex(ValueError, "checkout"):
            export(path, Path(__file__).with_suffix(".lfgauss"))
        invalid = self.folder / "invalid.html"
        package([dict(model, cameras=[dict(cam, time=-1.25)])], invalid)
        with self.assertRaisesRegex(ValueError, "relative time"):
            export(invalid, result)
        path.write_text("<script>const models=alert(1);</script>")
        with self.assertRaises(json.JSONDecodeError):
            export(path, result)

    def test_invalid_exif_and_unzoned(self):
        self.assertIsNone(original_time({0x132: "2025:03:01 01:02:03"}))
        self.assertIsNone(original_time({0x9003: "2025:02:29 01:02:03"}))
        for offset in ["", "-00:00", "+14:01", "UTC", 5]:
            self.assertEqual(
                original_time({0x9003: "2024:02:29 01:02:03", 0x9011: offset}),
                "2024-02-29T01:02:03",
            )
        self.assertFalse(study_frame("EPSG:4326 NW 0 0 m EUS metres absolute up NAVD88"))
        self.assertFalse(study_frame("EPSG:26917 NW 0 0 m EUS metres absolute up unknown"))

    def test_frame_units_and_height_axes(self):
        def valid(code, unit, datum="NAVD88"):
            return study_frame(f"EPSG:{code} NW 100 200 {unit} EUS metres absolute up {datum}")

        self.assertTrue(valid(6597, "us-ft"))
        self.assertTrue(valid(2253, "ft"))
        self.assertTrue(valid(26917, "m", "EPSG:5703"))
        for code, unit in [(6597, "ft"), (2253, "us-ft"), (26917, "us-ft"), (4979, "m")]:
            self.assertFalse(valid(code, unit))
        for datum in ["EPSG:4326", "EPSG:6357", "EPSG:5702", "EPSG:99999", "unknown"]:
            self.assertFalse(valid(26917, "m", datum))

    def test_selected_frames_and_independent_clocks(self):
        frames = [
            {"name": "000.jpg", "source": 1, "quest": {"timestampNs": "9007199254740993"}},
            {"name": "001.jpg", "source": 2, "pts": "-901", "timeBase": "1/90000"},
            {"name": "002.jpg", "source": 3},
            {"name": "003.jpg", "source": 4},
        ]
        chosen = [f["name"] for f in frames[:3]]
        audit = {
            "synthetic": False,
            "frames": frames,
            "recoveredCameras": [{"name": n} for n in chosen],
        }
        audit["provenance"] = {
            "format": "landform-sources-1",
            "trainingFrames": chosen,
            "sources": [
                {"source": 1, "sha256": "1" * 64, "kind": "quest"},
                {"source": 2, "sha256": "2" * 64, "kind": "video"},
                {
                    "source": 3,
                    "sha256": "3" * 64,
                    "kind": "photo",
                    "captured": "2024-02-29T17:22:59",
                },
            ],
        }
        out = self.folder / "index.sqlite"
        write_catalog(out, audit, "a" * 64, "b" * 64)
        with closing(sqlite3.connect(out)) as db:
            self.assertEqual(
                db.execute(
                    "SELECT track,ticks,seconds_num,seconds_den FROM frame_clock ORDER BY frame_id"
                ).fetchall(),
                [("device", 9007199254740993, 1, 10**9), ("video-0", -901, 1, 90000)],
            )
            self.assertEqual(
                db.execute(
                    "SELECT first_day,start_us FROM time_claim WHERE event='acquired'"
                ).fetchall(),
                [("2024-02-29", None)],
            )
            self.assertFalse(db.execute("SELECT 1 FROM asset WHERE source_item='4'").fetchall())
        audit["provenance"]["trainingFrames"] = []
        with self.assertRaisesRegex(ValueError, "subset"):
            write_catalog(out, audit, "a" * 64, "b" * 64)
        del audit["provenance"]
        legacy = self.folder / "legacy.sqlite"
        write_catalog(legacy, audit, "a" * 64, "b" * 64)
        with closing(sqlite3.connect(legacy)) as db:
            self.assertFalse(
                db.execute("SELECT 1 FROM time_claim WHERE event='acquired'").fetchall()
            )
            self.assertTrue(
                db.execute("SELECT 1 FROM asset WHERE kind='photo' AND digest IS NULL").fetchone()
            )

    def test_private_training_export_and_same_run_catalog(self):
        spec, files = mixed_media(self.folder)
        # Fictional projected study in the same frame as the browser test.
        spec["frame"] = "EPSG:26917 NW 100 240 m EUS metres absolute up NAVD88"
        for mark in spec["marks"]:
            mark["eus"] = (np.array(mark["eus"]) + [20, 15, 20]).tolist()
        exif = Image.Exif()
        exif[0x8769] = {0x9003: "2025:04:01 08:00:00", 0x9011: "-04:00", 0x9291: "123456789"}
        exif[0x10F] = "unused camera make"
        photo = files[1]
        # Insert EXIF without touching the original synthetic JPEG coefficients.
        raw = photo.read_bytes()
        meta = exif.tobytes()
        photo.write_bytes(raw[:2] + b"\xff\xe1" + struct.pack(">H", len(meta) + 2) + meta + raw[2:])
        stamp = "2025-04-01T08:00:00.123456789-04:00"
        secret = [stamp, digest(photo), "unused camera make", "unused-original-name"]
        client = create_app().test_client()
        origin = "http://127.0.0.1:8846"
        headers = {"Origin": origin, "X-Landform": "capture"}

        def post(path, **kw):
            return client.post(path, base_url=origin, headers=headers, **kw)

        prepared = post(
            "/prepare",
            data={
                "media": [
                    (io.BytesIO(f.read_bytes()), "unused-original-name" + f.suffix) for f in files
                ]
            },
        )
        self.addCleanup(prepared.request.input_stream.close)
        self.assertEqual(prepared.status_code, 200, prepared.json)
        headers["X-Job"] = prepared.json["key"]
        self.addCleanup(post, "/clear")
        for mark in spec["marks"]:
            mark["observations"] = prepared.json["detected"][mark["id"]]
        spec["confirmed"] = True
        solved = post("/solve", json=spec)
        self.assertEqual(solved.status_code, 200)
        archive = self.folder / "training.zip"
        archive.write_bytes(post("/training").data)
        with ZipFile(archive) as pack:
            audit = json.loads(pack.read("registration.json"))
            evidence = audit["provenance"]
            self.assertEqual(
                evidence["trainingFrames"], sorted(c["name"] for c in audit["recoveredCameras"])
            )
            self.assertEqual(
                evidence["sources"][1],
                {"source": 2, "kind": "photo", "captured": stamp, "sha256": digest(photo)},
            )
            self.assertNotIn("unused", json.dumps(audit))
            self.assertNotIn(b"Exif", pack.read("images/011.jpg"))
        with patch("train.subprocess.run", synthetic_trainer):
            plain = self.folder / "plain"
            train(archive, plain, sys.executable)
            self.assertEqual(sorted(p.name for p in plain.iterdir()), ["model.ply", "view.html"])
            output = self.folder / "private"
            train(archive, output, sys.executable, catalog=True)
        model = output / "model.lfgauss"
        for text in secret:
            for blob in [
                prepared.data,
                solved.data,
                (output / "view.html").read_bytes(),
                model.read_bytes(),
            ]:
                self.assertNotIn(text.encode(), blob)
        with closing(sqlite3.connect(output / "provenance.sqlite")) as db:
            revision, sha = db.execute(
                "SELECT revision,digest FROM asset WHERE kind='gaussian'"
            ).fetchone()
            self.assertEqual(sha, "sha256:" + digest(model))
            rows = db.execute(
                SCHEMA.with_name("observations.sql").read_text(), {"revision": revision}
            ).fetchall()
            self.assertEqual(len(rows), len(evidence["trainingFrames"]))
            dated = [r for r in rows if r[4]]
            self.assertEqual(len(dated), 1)
            self.assertEqual(dated[0][4:7], (stamp, "subsecond", 1743508800123456))
            self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])
        self.check_placement(archive, audit, output)

    def check_placement(self, archive, audit, output):
        model = output / "model.lfgauss"
        result = self.folder / "synthetic.lfplace"
        frame = audit["observations"]["frame"]
        for label, accuracy in [(frame + "x", 0.01), (frame, 0.02), (frame, 0.101)]:
            with self.assertRaises(ValueError):
                place(archive, output, result, frame=label, accuracy=accuracy)
        self.assertFalse(result.exists())
        place(archive, output, result, frame=frame, accuracy=0.01)
        pose = json.loads(result.read_bytes())
        self.assertEqual(pose["sha256"], digest(model))
        self.assertEqual(pose["checks"], 2)
        self.assertLess(max(pose["maximum"]), 0.02)
        self.assertGreaterEqual(len(pose["hullESm"]), 3)
        size = len(audit["recoveredCameras"])
        xyz = np.frombuffer(model.read_bytes(), dtype="<f4", offset=20 + 80 * size, count=3)
        rotation = np.array(pose["displayToEUS"]).reshape(3, 3)
        world = pose["originEUSm"] + pose["metresPerUnit"] * (rotation @ xyz)
        np.testing.assert_allclose(world, audit["addToTrainingCoordinates"], atol=1e-5, rtol=0)
        broken = bytearray(model.read_bytes())
        struct.pack_into("<f", broken, 20, 700)
        model.write_bytes(broken)
        with self.assertRaisesRegex(ValueError, "match"):
            place(archive, output, result, frame=frame, accuracy=0.01)
        with self.assertRaisesRegex(ValueError, "baseline"):
            recover_transform(model, audit)
        struct.pack_into("<f", broken, 32, 3)
        model.write_bytes(broken)
        with self.assertRaisesRegex(ValueError, "orientation"):
            recover_transform(model, audit)
        demo = self.folder / "demo"
        demo.mkdir()
        (demo / "model.lfgauss").write_bytes(broken)
        with ZipFile(archive, "w") as pack:
            pack.writestr("registration.json", json.dumps(dict(audit, synthetic=True)))
        write_catalog(
            demo / "provenance.sqlite", dict(audit, synthetic=True), digest(archive), digest(model)
        )
        with self.assertRaisesRegex(ValueError, "Synthetic"):
            place(archive, demo, result, frame=frame, accuracy=0.01)


if __name__ == "__main__":
    unittest.main()
