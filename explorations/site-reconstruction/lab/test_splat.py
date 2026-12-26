"""Synthetic Gaussian roundtrip and rejection cases. No GPU or source photos involved."""

import base64
import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

import numpy as np

from app import create_app
from splat import FIELDS, encode, from_training, inspect_camera, package
from train import prepare


class GaussianArchive(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.ply = self.root / "sample.ply"
        self.zip = self.root / "bundle.zip"
        self.data = dict.fromkeys(FIELDS, 0)
        self.data.update(z=3, rot_0=1, opacity=2.5, scale_0=-1.1)
        self.model()
        with ZipFile(self.zip, "w") as archive:
            archive.writestr(
                "registration.json",
                json.dumps(
                    {
                        "axes": ["east", "up", "south"],
                        "units": "metre",
                        "addToTrainingCoordinates": [9999, 1111, 3333],
                        "frames": [
                            {
                                "name": "001.jpg",
                                "size": [800, 600],
                                "quest": {"timestampNs": "123456789"},
                            }
                        ],
                        "recoveredCameras": [
                            {
                                "name": "001.jpg",
                                "eyeEUS": [10000, 1111, 3333],
                                "cameraToEUS": [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
                                "pixelK": [[560, 0, 400], [0, 560, 300], [0, 0, 1]],
                            }
                        ],
                    }
                ),
            )

    def model(self, count=1):
        names = list(reversed(self.data))
        header = f"ply\nformat binary_little_endian 1.0\nelement vertex {count}\n"
        header += "".join(f"property float {n}\n" for n in names) + "end_header\n"
        self.ply.write_bytes(
            header.encode() + np.array([self.data[n] for n in names], "<f4").tobytes()
        )

    def test_viewer(self):
        study = from_training(self.ply, self.zip)
        cam = study["cameras"][0]
        self.assertEqual(cam["depth"], 3)
        self.assertEqual(cam["C"], [1, 0, 0])
        raw = base64.b64decode(study["payload"])
        self.assertEqual(len(raw), 36)
        np.testing.assert_allclose(np.frombuffer(raw, dtype="<f4", count=3), [0, 0, 3])
        np.testing.assert_allclose(
            np.frombuffer(raw, dtype="<f2", offset=12),
            [2.5, 0, 0, 0, 1, 0, 0, 0, -1.1, 0, 0, 0],
            atol=0.001,
        )
        study["label"] = "</script><script>oops()"
        path = self.root / "offline.html"
        package([study], path)
        html = path.read_text()
        for leaked in [
            "</script><script>oops",
            "timestampNs",
            "eyeEUS",
            "addToTrainingCoordinates",
            "001.jpg",
            "/*MODELS*/",
            "/*VIEWER*/",
        ]:
            self.assertNotIn(leaked, html)
        with self.assertRaises(FileExistsError):
            package([study], path)
        with self.assertRaisesRegex(ValueError, "rotation"):
            inspect_camera(dict(cam, R=[-1, 0, 0, 0, 1, 0, 0, 0, 1]))
        with self.assertRaisesRegex(ValueError, "checkout"):
            package([study], Path(__file__).with_suffix(".html"))

    def test_paths_share_geometry_but_have_separate_check_cameras(self):
        study = from_training(self.ply, self.zip)
        cam = dict(study["cameras"][0], C=[1, 1, 0])
        with self.assertRaisesRegex(ValueError, "comparison"):
            package([study, dict(study, tests=[cam])], self.root / "missing.html")
        cam["original"] = "data:image/jpeg;base64,AA=="
        path = self.root / "visits.html"
        package([study, dict(study, tests=[cam])], path)
        data = json.loads(path.read_text().split("const models=")[1].split(";</script>")[0])
        self.assertEqual(data[0]["payload"], study["payload"])
        self.assertNotIn("payload", data[1])
        self.assertEqual(data[1]["shared"], 0)
        self.assertEqual(data[1]["tests"][0]["C"], [1, 1, 0])

    def test_invalid_models(self):
        for count in (0, 2, 500001):
            self.model(count)
            with self.assertRaises(ValueError):
                encode(self.ply)
        for bad in [
            {"rot_0": 0},
            {"x": float("nan")},
            {"opacity": float("inf")},
            {"f_rest_0": 1},
            {"scale_0": 999},
        ]:
            original = self.data
            self.data = {**original, **bad}
            self.model()
            self.data = original
            with self.assertRaises(ValueError):
                encode(self.ply)
        self.data["z"] = -1
        self.model()
        with self.assertRaisesRegex(ValueError, "forward"):
            from_training(self.ply, self.zip)

    def test_disabled_and_rejected(self):
        app = create_app().test_client()
        url = "http://127.0.0.1:8846"
        response = app.post(
            "/splats", base_url=url, headers={"Origin": url, "X-Landform": "capture"}
        )
        self.assertEqual(response.status_code, 404)
        with self.assertRaises(ValueError):
            prepare(self.zip, self.root / "src", self.root / "dataset")


if __name__ == "__main__":
    unittest.main()
