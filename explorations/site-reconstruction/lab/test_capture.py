"""Registration policy and the same local HTTP flow used by the workbench."""

import io
import json
import tempfile
import unittest
from copy import deepcopy
from pathlib import Path
from zipfile import ZipFile

import numpy as np
import pycolmap

from app import create_app
from fixture import HEIGHT, WIDTH, K, mixed_media
from register import register
from surface import inside


class Registration(unittest.TestCase):
    def setUp(self):
        # Left/right translated cameras looking north with known, independent marks.
        self.cameras = {}
        for x in [-2, 0, 2]:
            self.cameras[str(x)] = {
                "K": K,
                "dist": np.zeros(4),
                "R": np.diag([1.0, -1.0, -1.0]),
                "t": np.array([-x, 1.0, 12.0]),
            }
        self.sizes = dict.fromkeys(self.cameras, (WIDTH, HEIGHT))
        points = [(-3, 0, -2), (-3, 0, 2), (3, 0, 2), (3, 1, -2), (0, 2, 1), (-2, 0, 0), (2, 1, -1)]
        self.spec = {"confirmed": True, "frame": "Synthetic local test", "accuracy": 0.05, "marks": []}
        for i, p in enumerate(points):
            observations = {}
            for name, c in self.cameras.items():
                pixel = K @ (c["R"] @ p + c["t"])
                observations[name] = (pixel[:2] / pixel[2]).tolist()
            self.spec["marks"].append(
                {
                    "id": str(i),
                    "role": "fit" if i < 5 else "check",
                    "eus": list(p),
                    "observations": observations,
                }
            )

    def solve(self):
        return register(self.spec, self.cameras, self.sizes)

    def test_positive_scale_and_held_out_coordinates(self):
        rot = np.array([[0.0, 0.0, 1.0], [0.0, 1.0, 0.0], [-1.0, 0.0, 0.0]])
        for mark in self.spec["marks"]:
            mark["eus"] = (2 * rot @ mark["eus"] + [105, 12, 24]).tolist()
        self.spec["marks"][-1]["eus"][1] += 0.2
        r, s, t, hull, stats = self.solve()
        np.testing.assert_allclose(rot, r, atol=1e-8)
        np.testing.assert_allclose(t, [105, 12, 24], atol=1e-8)
        self.assertAlmostEqual(s, 2)
        self.assertAlmostEqual(stats["check"]["maximum"][1], 0.2)
        self.assertEqual(inside(np.array([[105, 0, 24], [0, 0, 0]]), hull).tolist(), [True, False])

    def test_missing_frame_unknown_height_and_uncertain_control(self):
        for k, v in [("confirmed", False), ("frame", "unknown"), ("accuracy", 0.11), ("accuracy", None)]:
            with self.subTest(k=k, v=v), self.assertRaises(ValueError):
                register({**self.spec, k: v}, self.cameras, self.sizes)
        self.spec["marks"][3]["eus"][1] = None
        with self.assertRaisesRegex(ValueError, "finite"):
            self.solve()

    def test_bad_check_or_mismatched_pixels(self):
        for axis in range(3):
            spec = deepcopy(self.spec)
            spec["marks"][-1]["eus"][axis] += 0.31
            with self.assertRaisesRegex(ValueError, "Failed check"):
                register(spec, self.cameras, self.sizes)
        self.spec["marks"][0]["observations"]["0"][1] += 22
        with self.assertRaisesRegex(ValueError, "Rays disagree"):
            self.solve()

    def test_insufficient_geometry_rejected(self):
        for p in self.spec["marks"][:5]:
            p["eus"][2] = 0.0
        with self.assertRaisesRegex(ValueError, "Spread"):
            self.solve()

    def test_reversed_south_on_inclined_plane(self):
        for m in self.spec["marks"]:
            x, _, z = m["eus"]
            m["eus"] = [x, 0.2 * x, -z]
            for name, c in self.cameras.items():
                pixel = K @ (c["R"] @ [x, 0.2 * x, z] + c["t"])
                m["observations"][name] = (pixel[:2] / pixel[2]).tolist()
        with self.assertRaisesRegex(ValueError, "single plane"):
            self.solve()

    def inclined_survey(self, fit_relief=1.0, check_relief=1.0):
        # Shallow but measurable relief around a 30% grade.
        self.spec["accuracy"] = 0.01
        marks = [
            (-2, -2, 0.07),
            (2, -2, -0.07),
            (2, 2, 0.07),
            (-2, 2, -0.07),
            (0, 0, 0.01),
            (-1.5, 0.6, 0.10),
            (1.5, -0.6, -0.10),
        ]
        for m, (x, z, delta) in zip(self.spec["marks"], marks):
            m["eus"] = [20 + x, 30 + 0.3 * x + delta, 40 + z]
            relief = fit_relief if m["role"] == "fit" else check_relief
            point = [x, 0.3 * x + relief * delta, z]
            for name, c in self.cameras.items():
                pixel = K @ (c["R"] @ point + c["t"])
                m["observations"][name] = (pixel[:2] / pixel[2]).tolist()

    def test_reflected_heights_on_shallow_nonplanar_slope(self):
        self.inclined_survey()
        rotation, scale, offset, _, _ = self.solve()
        np.testing.assert_allclose(rotation, np.eye(3), atol=1e-8)
        np.testing.assert_allclose(offset, [20, 30, 40], atol=1e-8)
        self.assertAlmostEqual(scale, 1)
        # Forcing a positive determinant would tilt the model by 33 degrees
        # while every fit and withheld residual remained below 0.19 m.
        for m in self.spec["marks"]:
            m["eus"][1] = 60 - m["eus"][1]
        with self.assertRaisesRegex(ValueError, "reflection"):
            self.solve()

    def test_image_geometry_also_needs_measurable_depth(self):
        self.inclined_survey(fit_relief=0.1)
        with self.assertRaisesRegex(ValueError, "single plane"):
            self.solve()
        self.inclined_survey(check_relief=0.1)
        with self.assertRaisesRegex(ValueError, "away from the fit plane"):
            self.solve()

    def test_same_check_needs_depth_in_both_measurements(self):
        self.inclined_survey()
        first, last = self.spec["marks"][-2:]
        first["eus"][1] -= 0.10
        for name, c in self.cameras.items():
            pixel = K @ (c["R"] @ [1.5, 0.45, -0.6] + c["t"])
            last["observations"][name] = (pixel[:2] / pixel[2]).tolist()
        with self.assertRaisesRegex(ValueError, "away from the fit plane"):
            self.solve()

    def test_depth_check_uses_metres_after_scaling(self):
        self.inclined_survey()
        # Same images and survey, reconstructed at one-tenth the original scale.
        for c in self.cameras.values():
            c["t"] *= 0.1
        _, scale, _, _, _ = self.solve()
        self.assertAlmostEqual(scale, 10)

    def test_independent_check_needs_depth(self):
        marks = self.spec["marks"]
        fit = np.array([m["eus"] for m in marks[:5]])
        normal = np.linalg.svd(fit - fit.mean(0), full_matrices=False)[2][-1]
        for m in marks[5:]:
            p = np.array(m["eus"], float)
            p -= normal * ((p - fit.mean(0)) @ normal)
            m["eus"] = p.tolist()
        with self.assertRaisesRegex(ValueError, "away from the fit plane"):
            self.solve()

    def test_no_duplicate_or_unmatched_observations(self):
        self.spec["marks"][3]["observations"] = {"-2": [0, 0], "0": [1, 1], "missing": [2, 2]}
        with self.assertRaisesRegex(ValueError, "did not register"):
            self.solve()


class Intake(unittest.TestCase):
    origin = "http://127.0.0.1:8846"

    def setUp(self):
        self.client = create_app().test_client()
        self.headers = {"Origin": self.origin, "X-Landform": "capture"}

    def post(self, path, **kw):
        return self.client.post(path, base_url=self.origin, headers=self.headers, **kw)

    def test_origin_and_private_job(self):
        self.assertEqual(self.client.get("/").status_code, 403)
        self.assertEqual(self.client.post("/prepare", base_url=self.origin).status_code, 403)
        self.assertEqual(self.post("/frame/0").status_code, 403)
        self.assertEqual(
            self.post("/prepare", data={"media": (io.BytesIO(b"bad"), "bad.jpeg")}).status_code, 422
        )
        self.headers["Origin"] = "https://invalid.example"
        self.assertEqual(self.post("/prepare").status_code, 403)

    def test_mixed_movie_and_stills(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            spec, files = mixed_media(root)
            batch = self.post(
                "/prepare", data={"media": [(io.BytesIO(f.read_bytes()), f.name) for f in files]}
            )
            self.assertEqual(batch.status_code, 200, batch.json)
            self.headers["X-Job"] = batch.json["key"]
            self.addCleanup(self.post, "/clear")
            manifest = batch.json["frames"]
            self.assertEqual(len(manifest), 16)
            self.assertEqual(manifest[3]["seconds"], 1.5)
            self.assertNotIn("pts", manifest[-1])
            self.assertEqual(self.post("/training").status_code, 409)

            for mark in spec["marks"]:
                detected = batch.json["detected"][mark["id"]]
                self.assertGreaterEqual(len(detected), 3)
                mark["observations"] = detected
            spec["confirmed"] = True
            response = self.post("/solve", json=spec)
            self.assertEqual(response.status_code, 200)
            view = response.json["view"]
            self.assertEqual(view["views"], 16)
            self.assertGreater(view["dense"], 20000)
            self.assertLess(max(view["maximum"]), 0.02)
            self.assertNotIn("frame", view)
            self.assertNotIn("centerEUSm", view)
            center = response.json["centerEUSm"]
            self.assertEqual(len(center), 3)
            self.assertTrue(all(abs(v) < 10 for v in center))
            self.assertNotIn("observations", view)
            archive = self.post("/training")
            self.assertEqual(archive.status_code, 200)
            with ZipFile(io.BytesIO(archive.data)) as bundle:
                self.assertFalse(any(p.endswith("mp4") for p in bundle.namelist()))
                audit = json.loads(bundle.read("registration.json"))
                for name in bundle.namelist():
                    if name.startswith("sparse/0/"):
                        bundle.extract(name, root)
                trained = pycolmap.Reconstruction(root / "sparse/0")
                first = next(i for i in trained.images.values() if i.name == "000.jpg")
                eye = first.projection_center() + audit["addToTrainingCoordinates"]
                np.testing.assert_allclose(eye, [-4.2, 2.9, 8.9 - 0.075 * 4.2**2], atol=0.08)
            spec["marks"][-1]["eus"][1] += 1
            rejected = self.post("/solve", json=spec)
            self.assertEqual(rejected.status_code, 422)
            self.assertNotIn("view", rejected.json)
            self.assertEqual(self.post("/training").status_code, 409)


if __name__ == "__main__":
    unittest.main()
