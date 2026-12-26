"""Synthetic camera evidence and opt-in Android writer interoperability tests."""

import io
import json
import os
import subprocess
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

import numpy as np
import pycolmap
from PIL import Image

from app import create_app
from fixture import generate
from headset import quest_frames
from train import prepare


def archive(change=lambda f: None, extra=None, jpeg=None):
    payload = io.BytesIO()
    if jpeg is None:
        frame = io.BytesIO()
        Image.new("RGB", (320, 240), "#886655").save(frame, format="JPEG")
        jpeg = frame.getvalue()
    manifest = {
        "format": "landform.quest.capture",
        "version": 1,
        "frames": [
            {
                "eye": "left",
                "timestampNs": str(t),
                "width": 320,
                "height": 240,
                "calibration": {},
                "file": f"frame_{i:04d}_{t}.jpg",
            }
            for i, t in enumerate([9007199254740993, 9007199254740994], 1)
        ],
    }
    with ZipFile(payload, "w") as output:
        change(manifest)
        output.writestr("manifest.json", json.dumps(manifest))
        for f in manifest["frames"]:
            output.writestr(f["file"], jpeg)
        if extra:
            output.writestr(extra, b"not accepted")
    return payload


class HeadsetIntake(unittest.TestCase):
    def test_exact_timestamp_and_missing_calibration(self):
        frames = list(quest_frames(archive(), 48))
        self.assertEqual(len(frames), 2)
        image, info = frames[0]
        self.assertEqual(image.size, (320, 240))
        self.assertEqual(image.info, {})
        self.assertFalse(info["tag"])
        self.assertEqual(info["quest"]["calibration"], {})
        self.assertEqual(info["quest"]["timestampNs"], "9007199254740993")
        self.assertNotIn("pose", info["quest"])

    def test_bad_records(self):
        def edit(**values):
            return archive(lambda d: d["frames"][1].update(values))

        for source in [
            io.BytesIO(b"123"),
            archive(lambda d: d.update(version=True)),
            archive(lambda d: d.update(format="other")),
            archive(lambda d: d.update(metadata="unexpected")),
            archive(extra="../unexpected"),
            archive(jpeg=b"not a jpeg"),
            archive(jpeg=b"x" * (4 * 1024**2 + 1)),
            edit(file="../escape.jpg"),
            edit(timestampNs="9007199254740993", file="frame_0002_9007199254740993.jpg"),
            edit(timestampNs=123),
            edit(eye="right"),
            edit(width=5000),
            edit(height=320),
            edit(calibration={"rotation": [0] * 4}),
            edit(calibration={"intrinsics": [1, 2, 3, 4, float("inf")]}),
            edit(calibration={"translationM": [0, 0, 0]}),
            edit(calibration={"ignoredPose": [1, 0, 1]}),
        ]:
            with self.subTest(), self.assertRaisesRegex(ValueError, "Quest"):
                list(quest_frames(source, 48))
        with self.assertRaisesRegex(ValueError, "Quest"):
            list(quest_frames(archive(), 1))

    @unittest.skipUnless(os.environ.get("TEST_QUEST_ZIP"), "Set TEST_QUEST_ZIP=1 with JDK 17")
    def test_java_capture_through_checked_model(self):
        app = create_app(brush=Path("unavailable-trainer")).test_client()
        origin = "http://127.0.0.1:8846"
        headers = {"Origin": origin, "X-Landform": "capture"}

        def post(path, **params):
            return app.post(path, base_url=origin, headers=headers, **params)

        with TemporaryDirectory() as scratch:
            images = Path(scratch, "photos")
            spec = generate(images)
            bundle = Path(scratch, "synthetic.zip")
            writer = Path(__file__).resolve().parents[1] / "quest-capture" / "host.sh"
            subprocess.run([str(writer), str(images), str(bundle)], check=True, timeout=60)
            with bundle.open("rb") as stream:
                batch = post("/prepare", data={"media": (stream, bundle.name)})
            self.assertEqual(batch.status_code, 200, batch.json)
            headers["X-Job"] = batch.json["key"]
            self.addCleanup(post, "/clear")
            self.assertEqual(len(batch.json["frames"]), 16)
            frame = batch.json["frames"][3]["quest"]
            self.assertEqual(frame["timestampNs"], "1006000000000")
            self.assertEqual(frame["calibration"]["translationM"], [0.03, 0, 0])
            self.assertEqual(post("/training").status_code, 409)
            self.assertEqual(post("/splats").status_code, 409)
            for mark in spec["marks"]:
                mark["observations"] = batch.json["detected"][mark["id"]]
            spec["confirmed"] = True
            response = post("/solve", json=spec)
            self.assertEqual(response.status_code, 200, response.json.get("error"))
            self.assertNotIn(b"timestampNs", response.data)
            self.assertNotIn(b"translationM", response.data)
            self.assertLess(max(response.json["view"]["maximum"]), 0.03)
            self.assertEqual(post("/splats?brush=other").status_code, 400)
            self.assertEqual(post("/splats", data=b"URL").status_code, 400)
            self.assertEqual(post("/splats").status_code, 422)
            training = Path(scratch, "training.zip")
            training.write_bytes(post("/training").data)
            with ZipFile(training) as output:
                audit = json.loads(output.read("registration.json"))
                self.assertEqual(audit["frames"][3]["quest"], frame)
                poses = audit["recoveredCameras"]
                self.assertEqual(len(poses), 16)
                self.assertEqual(poses[0]["name"], "000.jpg")
                np.testing.assert_allclose(
                    poses[0]["eyeEUS"], [-4.2, 2.9, 8.9 - 0.075 * 4.2**2], atol=0.10
                )
                rotation = np.asarray(poses[0]["cameraToEUS"])
                np.testing.assert_allclose(rotation.T @ rotation, np.eye(3), atol=1e-8)
                self.assertAlmostEqual(np.linalg.det(rotation), 1.0)
                self.assertGreater(poses[0]["pixelK"][0][0], 0)
            dataset = Path(scratch, "brush-dataset")
            prepare(training, Path(scratch, "source"), dataset)
            m = pycolmap.Reconstruction(dataset / "sparse/0")
            self.assertEqual(m.num_reg_images(), 16)
            self.assertTrue(all(c.model_name == "PINHOLE" for c in m.cameras.values()))
            self.assertFalse((dataset / "registration.json").exists())
            spec["marks"][-1]["eus"][0] += 1
            self.assertEqual(post("/solve", json=spec).status_code, 422)
            self.assertEqual(post("/training").status_code, 409)
            self.assertEqual(post("/splats").status_code, 409)


if __name__ == "__main__":
    unittest.main()
