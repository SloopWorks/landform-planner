"""Independent cameras, adversarial correspondences and a small real feature solve."""

import tempfile
import unittest
from contextlib import closing
from pathlib import Path

import cv2
import numpy as np
import pycolmap

import resection
from fixture import generate
from reconstruct import reconstruct


class Resection(unittest.TestCase):
    def setUp(self):
        rng = np.random.default_rng(9)
        self.size = (1200, 800)
        self.K = np.array([[1040.0, 0, 600], [0, 1040, 400], [0, 0, 1]])
        self.d = np.array([0.023, 0, 0, 0])
        self.ids = np.arange(240)
        self.xyz = rng.uniform([-2.6, -1.5, 6], [2.6, 1.5, 10], (len(self.ids), 3))
        self.rot = np.array([0.02, 0.01, 0.05])
        self.R = cv2.Rodrigues(self.rot)[0]
        self.C = np.array([0.12, -0.2, 0.3])
        self.uv = self.project() + rng.normal(0, 0.25, (len(self.ids), 2))

    def project(self):
        return cv2.projectPoints(self.xyz, self.rot, -self.R @ self.C, self.K, self.d)[0][:, 0]

    def solve(self):
        cv2.setRNGSeed(1)
        return resection.assess(self.ids, self.xyz, self.uv, self.size, self.K, self.d)

    def test_recovery_with_outliers_and_invariant_fit(self):
        self.uv[::7] += [30, 20]
        row, (_, _, _, checks) = self.solve()
        self.assertTrue(row["accepted"])
        np.testing.assert_allclose(row["R"], self.R, atol=0.001)
        np.testing.assert_allclose(row["C"], self.C, atol=0.004)
        self.assertEqual(row["check"]["total"], 80)
        self.assertLess(row["check"]["medianAllPx"], 0.6)
        self.uv[checks] += 0.5
        changed, _ = self.solve()
        self.assertEqual(row["R"], changed["R"])
        self.assertEqual(row["C"], changed["C"])

    def test_falsified_check_fold_cannot_release_pose(self):
        self.uv[self.ids % 3 == 0] += [14, 7]
        row, details = self.solve()
        self.assertFalse(row["accepted"])
        self.assertIsNone(details)
        self.assertNotIn("C", row)
        self.assertNotIn("R", row)

    def test_planar_geometry(self):
        self.xyz[:, 2] = 8
        self.uv = self.project()
        row, _ = self.solve()
        self.assertFalse(row["accepted"])
        self.assertIn("planar", row["reason"])

    def test_clustered_support(self):
        self.xyz[:, :2] *= 0.1
        self.uv = self.project()
        row, _ = self.solve()
        self.assertFalse(row["accepted"])
        self.assertIn("spread", row["reason"])

    def test_duplicated_track_invalid_calibration(self):
        self.K[0, 0] = 10000
        with self.assertRaisesRegex(ValueError, "calibration"):
            self.solve()
        self.K[0, 0] = 1040
        self.ids[1] = 0
        with self.assertRaisesRegex(ValueError, "distinct"):
            self.solve()

    def test_one_vote_per_track_and_cell(self):
        d = np.eye(5, dtype=np.float32)
        index = (np.arange(5), self.xyz[:5], d)
        uv = np.array([[10, 10], [11, 11], [120, 20], [130, 20]], float)
        ids, _, _ = resection.correspondences(index, uv, d[[0, 1, 0, 2]], self.size)
        self.assertEqual(ids.tolist(), [0, 2])

    def test_masks_fail_closed(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            with self.assertRaisesRegex(ValueError, "Missing"):
                resection.read_mask(root, "001.jpg", self.size)
            path = str(root / "001.jpg.png")
            cv2.imwrite(path, np.full((800, 1200), 128, np.uint8))
            with self.assertRaisesRegex(ValueError, "exact-size"):
                resection.read_mask(root, "001.jpg", (600, 400))
            with self.assertRaisesRegex(ValueError, "binary"):
                resection.read_mask(root, "001.jpg", self.size)

    def test_frozen_reference_and_new_jpegs(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            ref, new = root / "ref", root / "new"
            generate(ref)
            new.mkdir()
            for i in [6, 9]:
                name = f"{i:03d}.jpg"
                (ref / name).rename(new / name)
            cv2.imwrite(str(new / "blank.jpg"), np.zeros((800, 1200, 3), np.uint8))
            work = root / "work"
            work.mkdir()
            reconstruct(ref, work)
            model = pycolmap.Reconstruction(work / "sparse/0")
            path = root / "query.db"
            resection.extract(new, path)
            with (
                closing(resection.database(work / "features.db")) as a,
                closing(resection.database(path)) as b,
            ):
                rows = resection.solve(model, a, b, {"1": [1200, 800, 1040, 600, 400, 0]})
                for image in new.glob("*.jpg"):
                    value = 255 if image.name == "009.jpg" else 0
                    cv2.imwrite(
                        str(root / (image.name + ".png")), np.full((800, 1200), value, np.uint8)
                    )
                masked = resection.solve(model, a, b, {"1": [1200, 800, 1040, 600, 400, 0]}, root)
            self.assertEqual([r["accepted"] for r in masked], [False, True, False])
            self.assertEqual([r["accepted"] for r in rows], [True, True, False], rows)
            self.assertNotIn("C", rows[-1])


if __name__ == "__main__":
    unittest.main()
