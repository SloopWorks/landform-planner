"""Independent synthetic passes through the full local solve and export."""

import base64
import json
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile

import cv2
import numpy as np

from app import training_bundle
from combine import combine
from fixture import HEIGHT, WIDTH, generate
from reconstruct import reconstruct
from register import register
from surface import inside
from targets import locate


def capture(folder, offset):
    images = folder / "images"
    spec = generate(images, offset)
    spec["confirmed"] = True
    detected = locate(images)
    for mark in spec["marks"]:
        mark["observations"] = detected[mark["id"]]
    sizes = {path.name: (WIDTH, HEIGHT) for path in sorted(images.glob("*.jpg"))}
    frames = [
        {"name": name, "size": size, "source": i} for i, (name, size) in enumerate(sizes.items())
    ]
    work = folder / "work"
    work.mkdir()
    cameras, _, _ = reconstruct(images, work, frames)
    registration = register(spec, cameras, sizes)
    archive = folder / "visit.zip"
    archive.write_bytes(training_bundle(work, images, registration, spec, frames, True).get_data())
    return archive


def alter(archive, path, edit):
    with ZipFile(archive) as src, ZipFile(path, "w") as dest:
        audit = json.loads(src.read("registration.json"))
        edit(audit)
        for name in src.namelist():
            if name != "registration.json":
                dest.writestr(name, src.read(name))
        dest.writestr("registration.json", json.dumps(audit))
    return path


def shift_check(audit, delta):
    # Make consistent observations of a displaced G, leaving the target and
    # archived residuals untouched. Neither model sees this point during fitting.
    check = audit["observations"]["marks"][-1]
    for c in audit["recoveredCameras"]:
        name = c["name"]
        if name not in check["observations"]:
            continue
        local = np.array(c["cameraToEUS"]).T @ (np.array(check["eus"]) + delta - c["eyeEUS"])
        k = np.array(c["pixelK"])
        k[:2, 2] -= 0.5
        dist = np.array([c["radialK1"], 0, 0, 0])
        pixel, _ = cv2.projectPoints(local, np.zeros(3), np.zeros(3), k, dist)
        check["observations"][name] = pixel.ravel().tolist()


class Merge(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        cls.root = Path(tmp.name)
        cls.first = capture(cls.root / "one", (0, 0, 0))
        cls.offset = (0.27, 0.31, 0.33)
        cls.second = capture(cls.root / "two", cls.offset)

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.scratch = Path(tmp.name)
        self.output = self.scratch / "combined"

    def test_independent_visits_in_one_frame(self):
        combine(self.output, [self.first, self.second])
        report = json.loads((self.output / "report.json").read_text())
        view = json.loads((self.output / "view.json").read_text())
        self.assertTrue(view["demo"])
        self.assertEqual(view["checks"], 2)
        self.assertEqual(view["views"], 32)
        self.assertLess(max(view["maximum"]), 0.05)
        self.assertEqual(report["comparisons"][0]["visits"], [1, 2])
        self.assertLess(max(report["comparisons"][0]["maximum"]), 0.05)
        self.assertEqual(
            set(view),
            {
                "count",
                "dense",
                "span",
                "geometry",
                "demo",
                "views",
                "total",
                "stations",
                "maximum",
                "checks",
            },
        )
        self.assertEqual(sum(r["points"] for r in report["visits"]), view["count"])
        self.assertTrue(all(r["points"] >= 100 for r in report["visits"]))
        blob = base64.b64decode(view["geometry"])
        self.assertEqual(len(blob), view["count"] * 15)
        xyz = np.frombuffer(blob, dtype="<f4", count=view["count"] * 3).reshape(-1, 3)
        center = report["addToViewCoordinates"]
        self.assertTrue(inside(xyz + center, np.array(report["fitHullEastSouth"])).all())
        self.assertLessEqual(np.abs(xyz).max(), view["span"])
        self.assertEqual(len(view["stations"]), 32)
        expected = np.array([-4.2, 2.9, 8.9 - 0.075 * 4.2**2])
        for index, truth in [(0, expected), (16, expected + self.offset)]:
            eye = np.array(view["stations"][index]["eye"]) + center
            np.testing.assert_allclose(eye, truth, atol=0.08)
        with self.assertRaisesRegex(ValueError, "new output"):
            combine(self.output, [self.first, self.second])

    def test_wrong_frame_targets_or_reused_images(self):
        with self.assertRaisesRegex(ValueError, "Repeated image"):
            combine(self.output, [self.first, self.first])
        for edit in (
            lambda d: d["observations"].update(frame="Other synthetic frame"),
            lambda d: d["observations"]["marks"][-1].update(id="reused"),
            lambda d: d["observations"]["marks"][-1]["eus"].__setitem__(0, 2.01),
            lambda d: d.update(synthetic=False),
        ):
            changed = alter(self.second, self.scratch / "changed.zip", edit)
            with self.assertRaisesRegex(ValueError, "identical survey"):
                combine(self.output, [self.first, changed])
        self.assertFalse(self.output.exists())

    def test_consistent_audit_shift_cannot_hide_frame_offset(self):
        # The archived camera centres and translation still agree with each
        # other. Only re-registration against the survey exposes this change.
        def translate(audit):
            audit["addToTrainingCoordinates"][0] += 1
            for camera in audit["recoveredCameras"]:
                camera["eyeEUS"][0] += 1

        shifted = alter(self.second, self.scratch / "shifted.zip", translate)
        with self.assertRaisesRegex(ValueError, "no longer agrees"):
            combine(self.output, [self.first, shifted])
        self.assertFalse(self.output.exists())

    def test_unchanged_archived_residuals_cannot_hide_pairwise_drift(self):
        for delta in (np.array([0.12, 0, 0.12]), np.array([0, 0.2, 0])):
            first = alter(self.first, self.scratch / "a.zip", lambda d, v=-delta: shift_check(d, v))
            second = alter(
                self.second, self.scratch / "b.zip", lambda d, v=delta: shift_check(d, v)
            )
            with self.assertRaisesRegex(ValueError, "Visits 1 and 2 disagree"):
                combine(self.output, [first, second])
            self.assertFalse(self.output.exists())


if __name__ == "__main__":
    unittest.main()
