"""Only synthetic original frames, fictional controls and temporary local files."""

import hashlib
import io
import json
import unittest
from contextlib import redirect_stderr, redirect_stdout
from copy import deepcopy
from dataclasses import replace
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import cv2
import numpy as np

from original_cameras import load_original
from original_survey import CONTROL_BYTES, anchors, main, review, screen, template
from test_original_cameras import make_fixture

FRAME = "EPSG:26917 NW 100 200 m EUS metres absolute up NAVD88"
ACCURACY = 0.04
NATIVE = np.array(
    [
        [-2, 0, -1.5],
        [2, 0, -1.5],
        [2, 0, 1.5],
        [-2, 0, 1.5],
        [0, 1.25, 0],
        [-1.5, -1, -0.5],
        [1.5, -0.5, 0.5],
    ]
)
ROTATION = np.array([[0, 0, 1], [0, -1, 0], [1, 0, 0]])
TARGET = 1.6 * (NATIVE @ ROTATION.T) + [12, 34, 56]


def observe(spec):
    # Exercise the same proof fields with fictional values in this fixture.
    spec.update(
        synthetic=False,
        confirmed=True,
        survey={
            "reference": "Test record 201",
            "date": "2024-02-29",
            "independent": True,
        },
    )
    spec["marks"][0]["label"] = "Wall corner"
    del spec["marks"][1]["label"]
    for mark, target in zip(spec["marks"], TARGET):
        mark["eus"] = target.tolist()
    # Generate observations independently from the camera reader. JPEG pixel
    # centers start at zero, half a pixel from COLMAP's image edge.
    k = np.array([[480, 0, 319.5], [0, 480, 239.5], [0, 0, 1]])
    for j in range(1, 5):
        uv, _ = cv2.projectPoints(
            NATIVE,
            np.zeros(3),
            np.array([2.5 - j, 0, 8]),
            k,
            np.array([0.012, 0, 0, 0]),
        )
        for mark, pixel in zip(spec["marks"], uv):
            mark["observations"][f"{100 + j:04d}.jpg"] = pixel.ravel().tolist()
    return spec


class OriginalSurvey(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.files = make_fixture(self.root)
        viewer, _, scene, sparse, images = self.files
        self.controls = self.root / "survey.json"
        self.output = self.root / "verified.lfplace"
        self.anchors = self.root / "points.lfanchors"
        self.inputs = list(map(str, (viewer, scene, sparse, images, self.controls)))
        self.options = ["--frame", FRAME, "--accuracy", str(ACCURACY)]
        self.original = load_original(*self.files)
        self.spec = observe(template(self.original, 0, frame=FRAME, accuracy=ACCURACY))

    def evaluate(self, spec, original=None):
        return review(
            spec, original or self.original, 0, frame=FRAME, accuracy=ACCURACY
        )

    def run_command(self, *command):
        output = io.StringIO()
        with redirect_stdout(output), redirect_stderr(output):
            main(list(map(str, command)))
        return output.getvalue()

    def test_screen_incomplete_image_geometry_only(self):
        draft = template(self.original, 0)
        for blank, ready in zip(draft["marks"], self.spec["marks"]):
            blank["observations"] = ready["observations"]
        marks = draft["marks"]
        marks[0].update(label="Hidden label", id="Hidden ID")
        marks[1]["observations"] = {}
        marks[2]["observations"] = {"0102.jpg": [310, 260]}
        marks[3]["observations"] = {k: [320, 240] for k in marks[3]["observations"]}
        marks[4]["observations"]["0102.jpg"][1] += 20
        self.controls.write_text(json.dumps(draft))
        before = {p.name for p in self.root.iterdir()}
        output = self.run_command("screen", *self.inputs, "--index", "0")
        self.assertEqual(before, {p.name for p in self.root.iterdir()})
        self.assertEqual(self.controls.read_text(), json.dumps(draft))
        self.assertNotIn("Hidden", output)
        self.assertNotIn(".jpg", output)
        result = json.loads(output.splitlines()[-1])
        self.assertEqual(set(result), {"passed", "total", "marks"})
        self.assertEqual((result["passed"], result["total"]), (3, 7))
        rows = result["marks"]
        for i, row in enumerate(rows):
            self.assertEqual(set(row), {"mark", "views", "maxPx", "error"})
            self.assertEqual(row["mark"], i + 1)
            self.assertEqual(row["views"], len(marks[i]["observations"]))
            if i in (0, 5, 6):
                self.assertLess(row["maxPx"], 1e-6)
                self.assertIsNone(row["error"])
            else:
                self.assertIsNone(row["maxPx"])
        self.assertIn("three or more", rows[1]["error"])
        self.assertIn("three or more", rows[2]["error"])
        self.assertIn("too similar", rows[3]["error"])
        self.assertIn("3 px", rows[4]["error"])
        with self.assertRaises(SystemExit):
            self.run_command("release", *self.inputs, self.output, *self.options)
        self.assertFalse(self.output.exists())

    def test_screen_omit_one_uses_station_numbers_and_preserves_original_results(self):
        marks = self.spec["marks"]
        # Three valid views suffice, but none can be spared. Shuffle their
        # order and leave a station gap to distinguish IDs from list indices.
        marks[0]["observations"] = {
            name: marks[0]["observations"][name]
            for name in ("0104.jpg", "0101.jpg", "0103.jpg")
        }
        marks[1]["observations"] = {}
        # At 25 units from the lenses, cameras 1–3 alone span under 5 degrees.
        # The last camera provides the only adequate baseline for this mark.
        distant = {}
        for j in (5, 2, 1, 0):
            x = (2.5 - j) / 25
            u = 319.5 + 480 * x * (1 + 0.012 * x**2)
            distant[f"{100 + j:04d}.jpg"] = [u, 239.5]
        marks[5].update(eus=[None, None, None], observations=distant)
        draft = json.dumps(self.spec)
        self.controls.write_text(draft)
        baseline = screen(self.spec, self.original, 0)
        output = self.run_command("screen", *self.inputs, "--omit-one")
        result = json.loads(output.splitlines()[-1])
        self.assertEqual(
            [row.pop("criticalCameras") for row in result["marks"]],
            [[2, 4, 5], None, [], [], [], [6], []],
        )
        self.assertEqual(result, baseline)
        self.assertEqual(self.controls.read_text(), draft)
        for token in (str(self.root), ".jpg", FRAME, "Wall corner", "F1", "319.5"):
            self.assertNotIn(token, output)

    def test_omit_one_is_screen_only(self):
        self.controls.write_text(json.dumps(self.spec))
        for action, args in (
            ("prepare", []),
            ("lenses", []),
            ("anchors", [self.anchors]),
            ("check", self.options),
            ("release", [self.output, *self.options]),
        ):
            with self.subTest(action=action), redirect_stderr(io.StringIO()) as error:
                with self.assertRaises(SystemExit):
                    main(list(map(str, [action, *self.inputs, *args, "--omit-one"])))
                self.assertIn("Use --omit-one only with screen.", error.getvalue())
        self.assertFalse(self.output.exists())

    def test_screen_accepts_matching_frame_without_reporting_locations(self):
        self.controls.write_text(json.dumps(self.spec))
        output = self.run_command("screen", *self.inputs, "--frame", FRAME)
        report = json.loads(output.splitlines()[-1])
        self.assertEqual(report["passed"], 7)
        for token in (
            FRAME,
            "Test record",
            "Wall corner",
            "origin",
            "eus",
            "sha256",
            "display",
        ):
            self.assertNotIn(token, output)
        for args in (
            [self.output],
            ["--frame", FRAME.replace("100", "101")],
            ["--accuracy", "0.04"],
        ):
            with self.assertRaises(SystemExit):
                self.run_command("screen", *self.inputs, *args)
        self.assertFalse(self.output.exists())

    def test_screen_rejects_invalid_manifest_and_partial_mark_schema(self):
        changes = [
            lambda s: s.update(sha256="f" * 64),
            lambda s: s.update(format="landform-landmarks-1"),
            lambda s: s.update(index=True),
            lambda s: s.update(synthetic=True),
            lambda s: s["survey"].update(extra=True),
            lambda s: s["frames"].reverse(),
            lambda s: s["marks"][0].update(id="F2"),
            lambda s: s["marks"][0].update(role="estimate"),
            lambda s: s["marks"][0].update(xyz=[1, 2, 3]),
            lambda s: s["marks"][0].update(eus=[None, None]),
            lambda s: s["marks"][0].update(observations=[]),
            lambda s: s["marks"][0].update(observations={"0106.jpg": [0, 0]}),
            lambda s: s["marks"][0].update(observations={"0102.jpg": [False, 0]}),
            lambda s: s["marks"][0].update(observations={"0102.jpg": [640, 480]}),
            lambda s: s["marks"][0].update(observations={"0102.jpg": [100, 100, 0]}),
        ]
        for change in changes:
            with self.subTest(line=change.__code__.co_firstlineno):
                draft = template(self.original, 0)
                change(draft)
                with self.assertRaises(ValueError):
                    screen(draft, self.original, 0)

    def test_swapping_generated_roles_preserves_counts_but_cannot_release(self):
        # Both sets would fit the same synthetic scene with negligible error.
        # Swapping the two roles alone must invalidate the worksheet.
        self.spec["marks"][4]["role"] = "check"
        self.spec["marks"][5]["role"] = "fit"
        self.controls.write_text(json.dumps(self.spec))
        for action, flags in (
            ("screen", []),
            ("anchors", [self.anchors]),
            ("check", self.options),
            ("release", [self.output, *self.options]),
        ):
            with self.subTest(action=action), self.assertRaises(SystemExit):
                self.run_command(action, *self.inputs, *flags)
        self.assertFalse(self.anchors.exists())
        self.assertFalse(self.output.exists())

    def test_role_check_respects_custom_ids_and_extra_points(self):
        self.spec["marks"][0]["id"] = " c4 "
        self.spec["marks"][1]["id"] = "F31"
        self.spec["marks"][2]["id"] = "C01"
        self.spec["marks"][5]["id"] = "C31"
        self.spec["marks"][6]["id"] = "F33"
        self.spec["marks"].reverse()
        self.assertEqual(self.evaluate(self.spec)[0]["checks"], 2)
        extra = deepcopy(self.spec["marks"][0])
        extra.update(id="C3", eus=[None] * 3, observations={})
        self.spec["marks"].append(extra)
        self.assertEqual(screen(self.spec, self.original, 0)["passed"], 7)
        for wrong, role in (
            (" C3 ", "fit"),
            ("F6", "check"),
            (" F32 ", "check"),
            ("C32", "fit"),
        ):
            extra.update(id=wrong, role=role)
            with self.subTest(point=wrong), self.assertRaisesRegex(ValueError, "role"):
                screen(self.spec, self.original, 0)

    def test_anchors_centered_in_exact_scene_without_survey_fields(self):
        self.spec["marks"][0]["id"] = "  Corner A  "
        self.controls.write_text(json.dumps(self.spec))
        output = self.run_command(
            "anchors", *self.inputs, self.anchors, "--index", 0, "--frame", FRAME
        )
        self.assertIn("Saved 7", output)
        self.assertIn("Omitted 0", output)
        self.assertFalse(self.output.exists())
        for token in ("Corner A", "Wall corner", FRAME, "0102.jpg", "Test record"):
            self.assertNotIn(token, output)
        payload = self.anchors.read_bytes()
        self.assertLessEqual(len(payload), 64 * 1024)
        self.assertNotIn(b".jpg", payload)
        self.assertNotIn(b"Test record", payload)
        data = json.loads(payload)
        self.assertEqual(set(data), {"format", "sha256", "fingerprint", "marks"})
        self.assertEqual(data["format"], "landform-photo-anchors-1")
        self.assertEqual(
            data["sha256"], hashlib.sha256(self.files[2].read_bytes()).hexdigest()
        )
        self.assertEqual(data["fingerprint"], self.original.fingerprint)
        self.assertEqual(len(data["marks"]), 7)
        # The fixture starts at camera index 2 with depth 8.0, center
        # (-0.5, 0, -8) and the viewer flips native Y and Z about that center.
        expected = (NATIVE - [-0.5, 0.0, -8.0]) * [0.4, -0.4, -0.4] + [0.0, 0.0, 3.2]
        for i, mark in enumerate(data["marks"]):
            self.assertEqual(
                set(mark),
                {"id", "label", "role", "display", "stations", "critical", "maxPx"},
            )
            source = self.spec["marks"][i]
            self.assertEqual(mark["id"], source["id"].strip())
            self.assertEqual(mark["label"], source.get("label", ""))
            self.assertEqual(mark["role"], source["role"])
            self.assertEqual(mark["stations"], [1, 2, 3, 4])
            self.assertEqual(mark["critical"], [])
            self.assertLess(mark["maxPx"], 1e-6)
            np.testing.assert_allclose(mark["display"], expected[i], rtol=0, atol=1e-6)

        # The same picks without a map, survey record, approvals or measured
        # coordinates must yield exactly the same display data.
        blank = template(self.original, 0)
        blank["marks"] = self.spec["marks"]
        for m in blank["marks"]:
            m["eus"] = [None] * 3
        self.controls.write_text(json.dumps(blank))
        path = self.root / "image-only.lfanchors"
        self.run_command("anchors", *self.inputs, path)
        self.assertEqual(payload, path.read_bytes())

    def test_anchors_partial_draft_and_zero_based_critical_stations(self):
        marks = self.spec["marks"]
        marks[0]["observations"] = {
            name: marks[0]["observations"][name]
            for name in ("0104.jpg", "0101.jpg", "0103.jpg")
        }
        marks[1]["observations"] = {}
        marks[2]["observations"]["0102.jpg"][1] += 20
        self.controls.write_text(json.dumps(self.spec))
        output = self.run_command("anchors", *self.inputs, self.anchors)
        self.assertIn("Omitted 2", output)
        exported = json.loads(self.anchors.read_text())["marks"]
        self.assertEqual([m["id"] for m in exported], ["F1", "F4", "F5", "C1", "C2"])
        self.assertEqual(exported[0]["stations"], [1, 3, 4])
        self.assertEqual(exported[0]["critical"], [1, 3, 4])
        report = screen(self.spec, self.original, 0, omit_one=True)
        passed = [r for r in report["marks"] if r["error"] is None]
        self.assertEqual(len(exported), len(passed))
        for m, r in zip(exported, passed):
            self.assertEqual(m["maxPx"], r["maxPx"])
            self.assertEqual([s + 1 for s in m["critical"]], r["criticalCameras"])
            self.assertTrue(set(m["critical"]) <= set(m["stations"]))

    def test_anchors_reject_invalid_points_and_evidence(self):
        for update in [
            {"id": "<script>"},
            {"id": "A\nB"},
            {"id": " "},
            {"id": "x" * 41},
            {"id": " F2 "},
            {"label": ">"},
            {"label": "A\x00B"},
            {"label": "x" * 81},
            {"observations": {"0106.jpg": [123, 200]}},
        ]:
            with self.subTest(update=update):
                draft = deepcopy(self.spec)
                draft["marks"][0].update(update)
                with self.assertRaises(ValueError):
                    anchors(draft, self.original, 0)
        for scale in (float("nan"), 1e10):
            with self.assertRaisesRegex(ValueError, "display range"):
                anchors(self.spec, replace(self.original, display_scale=scale), 0)
        for draft in (
            template(self.original, 0),
            dict(self.spec, fingerprint="a" * 64),
        ):
            self.controls.write_text(json.dumps(draft))
            with self.assertRaises(SystemExit):
                self.run_command("anchors", *self.inputs, self.anchors)
        self.assertFalse(self.anchors.exists())

    def test_anchors_private_output_limits_and_changed_worksheet(self):
        initial = json.dumps(self.spec).encode()
        self.controls.write_bytes(initial)
        for args in (
            [],
            [self.output],
            [Path(__file__).with_suffix(".lfanchors")],
            [self.anchors, "--accuracy", "0.04"],
            [self.anchors, "--frame", FRAME.replace("100", "101")],
        ):
            with self.subTest(args=args), self.assertRaises(SystemExit):
                self.run_command("anchors", *self.inputs, *args)
        with (
            patch("original_survey._read", side_effect=[initial, initial + b" "]),
            self.assertRaises(SystemExit),
        ):
            self.run_command("anchors", *self.inputs, self.anchors)
        with patch("original_survey.ANCHOR_BYTES", 64), self.assertRaises(SystemExit):
            self.run_command("anchors", *self.inputs, self.anchors)
        self.assertFalse(self.output.exists())
        self.assertFalse(self.anchors.exists())
        self.anchors.write_bytes(b"Existing anchor file")
        with self.assertRaises(SystemExit):
            self.run_command("anchors", *self.inputs, self.anchors)
        self.assertEqual(self.anchors.read_bytes(), b"Existing anchor file")

    def test_lenses_bind_original_pixels_without_location_or_measured_data(self):
        path = self.root / "camera.lflenses"
        inputs = ["lenses", *self.inputs[:-1], path]
        self.run_command(*inputs)
        data = json.loads(path.read_text())
        self.assertEqual(data["format"], "landform-original-lenses-1")
        self.assertEqual(
            set(data),
            {
                "format",
                "sha256",
                "fingerprint",
                "index",
                "frames",
                "cameras",
                "calibrationSha256",
            },
        )
        for key in ("sha256", "fingerprint", "index", "frames"):
            self.assertEqual(data[key], self.spec[key])
        self.assertEqual(len(data["cameras"]), 6)
        self.assertRegex(data["calibrationSha256"], "^[a-f0-9]{64}$")
        self.assertNotIn("0106.jpg", data["cameras"])
        first = data["cameras"]["0100.jpg"]
        self.assertEqual(first["K"][0][2], 319.5)
        self.assertEqual(first["size"], [640, 480])
        self.assertEqual(first["dist"][0], 0.012)
        self.assertFalse(self.output.exists())
        for invalid in [
            inputs,
            [*inputs[:-1], self.controls],
            [*inputs[:-1], self.root / "other.lflenses", "--frame", FRAME],
            [*inputs, self.output],
        ]:
            with self.assertRaises(SystemExit):
                self.run_command(*invalid)
        self.assertFalse(self.controls.exists())
        self.assertFalse(self.output.exists())
        self.assertNotIn(FRAME, path.read_text())

    def test_prepare_check_and_explicit_release(self):
        self.run_command("prepare", *self.inputs, *self.options)
        fresh = json.loads(self.controls.read_text())
        self.assertEqual(len(fresh["frames"]), 6)
        self.assertEqual([f["station"] for f in fresh["frames"]], list(range(6)))
        for frame in fresh["frames"]:
            photo = self.files[-1] / frame["name"]
            self.assertEqual(
                frame["sha256"], hashlib.sha256(photo.read_bytes()).hexdigest()
            )
            self.assertEqual(frame["size"], [640, 480])
        self.assertIsNone(fresh["synthetic"])
        self.assertFalse(fresh["confirmed"] or fresh["survey"]["independent"])
        self.assertEqual(
            [m["role"] for m in fresh["marks"]], ["fit"] * 5 + ["check"] * 2
        )
        for mark in fresh["marks"]:
            self.assertEqual(mark["observations"], {})
            self.assertEqual(mark["eus"], [None, None, None])
        with self.assertRaises(SystemExit):
            self.run_command("release", *self.inputs, self.output, *self.options)
        self.controls.write_text(json.dumps(observe(fresh)))
        checked = self.run_command("check", *self.inputs, *self.options)
        self.assertFalse(self.output.exists())
        report = json.loads(checked.splitlines()[-1])
        self.assertGreaterEqual(report["stableInHull"], 100)
        self.assertLess(max(report["fit"]["maximum"]), 1e-6)
        self.assertLess(max(report["check"]["maximum"]), 1e-6)
        self.assertNotIn("reference", checked)
        self.run_command("release", *self.inputs, self.output, *self.options)
        payload = self.output.read_bytes()
        self.assertLessEqual(len(payload), 16384)
        result = json.loads(payload)
        self.assertEqual(
            set(result),
            {
                "format",
                "sha256",
                "frame",
                "accuracy",
                "checks",
                "maximum",
                "originEUSm",
                "displayToEUS",
                "metresPerUnit",
                "hullESm",
            },
        )
        self.assertEqual(result["format"], "landform-gaussian-placement-1")
        self.assertEqual(
            result["sha256"], hashlib.sha256(self.files[2].read_bytes()).hexdigest()
        )
        self.assertEqual(result["checks"], 2)
        self.assertEqual(result["accuracy"], ACCURACY)
        self.assertEqual(result["frame"], FRAME)
        self.assertAlmostEqual(result["metresPerUnit"], 4)
        self.assert_geometry(result, self.original)
        with self.assertRaises(SystemExit):
            self.run_command("release", *self.inputs, self.output, *self.options)
        self.assertEqual(payload, self.output.read_bytes())

    def assert_geometry(self, result, original):
        native = (NATIVE - original.first_center) @ original.display_basis.T
        expected = native * original.display_scale + [0, 0, 3.2]
        relative = anchors(self.spec, original, 0)
        display = np.array([m["display"] for m in relative["marks"]])
        np.testing.assert_allclose(display, expected, rtol=0, atol=1e-6)
        axes = np.array(result["displayToEUS"]).reshape(3, 3)
        recovered = result["originEUSm"] + result["metresPerUnit"] * (display @ axes.T)
        np.testing.assert_allclose(recovered, TARGET, rtol=0, atol=1e-6)

    def test_nonsymmetric_display_basis(self):
        turn = cv2.Rodrigues(np.array([0.1, 0.5, -0.3]))[0]
        original = replace(self.original, display_basis=turn)
        result, _ = self.evaluate(self.spec, original)
        self.assert_geometry(result, original)
        with self.assertRaisesRegex(ValueError, "basis"):
            self.evaluate(self.spec, replace(original, display_basis=-turn))

    def test_replacement_photo_invalidates_controls(self):
        self.controls.write_text(json.dumps(self.spec))
        photo = self.files[-1] / "0102.jpg"
        # Identical decoded pixels but changed bytes still require fresh review.
        photo.write_bytes(photo.read_bytes() + b"changed")
        with self.assertRaises(SystemExit):
            self.run_command("release", *self.inputs, self.output, *self.options)
        with self.assertRaises(SystemExit):
            self.run_command("anchors", *self.inputs, self.anchors)
        self.assertFalse(self.anchors.exists())
        self.assertFalse(self.output.exists())

    def test_manifest_proof_and_observation_rejections(self):
        changes = [
            lambda s: s.update(format="landform-landmarks-1"),
            lambda s: s.update(index=False),
            lambda s: s.update(sha256="1" * 64),
            lambda s: s.update(fingerprint="1" * 64),
            lambda s: s.update(frame=FRAME.replace("100", "101")),
            lambda s: s.update(accuracy=0.05),
            lambda s: s.update(confirmed=1),
            lambda s: s.update(synthetic=0),
            lambda s: s.update(synthetic=True),
            lambda s: s.update(estimated=False),
            lambda s: s["frames"].reverse(),
            lambda s: s["frames"][0].update(sha256="f" * 64),
            lambda s: s["frames"][0].update(station=False),
            lambda s: s["frames"][0].update(size=[640.0, 480]),
            lambda s: s["survey"].update(reference="unknown"),
            lambda s: s["survey"].update(date="2025-02-29"),
            lambda s: s["survey"].update(independent=False),
            lambda s: s["survey"].update(verified=True),
            lambda s: s["marks"][0].update(label="a" * 81),
            lambda s: s["marks"][0].update(xyz=[0, 1, 2]),
            lambda s: s["marks"][0].update(observations={}),
            lambda s: s["marks"][0]["observations"].update({"0106.jpg": [0, 0]}),
            lambda s: s["marks"][0]["observations"].update({"0101.jpg": [640, 480]}),
            lambda s: s["marks"][0]["observations"].update({"0101.jpg": [300, 200]}),
            lambda s: s["marks"][0]["eus"].__setitem__(1, None),
            lambda s: s["marks"][-1].update(role="fit"),
        ]
        for change in changes:
            with self.subTest(line=change.__code__.co_firstlineno):
                spec = deepcopy(self.spec)
                change(spec)
                with self.assertRaises(ValueError):
                    self.evaluate(spec)

    def test_check_residuals_and_in_hull_support(self):
        points = self.original.xyz.copy()
        points[99:, 0] += 100
        with self.assertRaisesRegex(ValueError, "stable points"):
            self.evaluate(self.spec, replace(self.original, xyz=points))
        self.spec["marks"][-1]["eus"][1] += 0.31
        self.controls.write_text(json.dumps(self.spec))
        with self.assertRaisesRegex(ValueError, "Failed check"):
            self.evaluate(self.spec)
        with self.assertRaises(SystemExit):
            self.run_command("release", *self.inputs, self.output, *self.options)
        self.assertFalse(self.output.exists())

    def test_controls_restricted_and_bounded(self):
        self.run_command("prepare", *self.inputs)
        fresh = json.loads(self.controls.read_text())
        self.assertIsNone(fresh["frame"])
        self.assertIsNone(fresh["accuracy"])
        with self.assertRaises(SystemExit):
            self.run_command("prepare", *self.inputs, *self.options)
        self.assertEqual(json.loads(self.controls.read_text()), fresh)
        self.controls.write_text(json.dumps(self.spec))
        for command in [
            ["check", *self.inputs, self.output, *self.options],
            ["check", *self.inputs],
            ["release", *self.inputs, *self.options],
            [
                "release",
                *self.inputs,
                Path(__file__).with_suffix(".lfplace"),
                *self.options,
            ],
            ["release", *self.inputs, self.output.with_suffix(".txt"), *self.options],
        ]:
            with self.assertRaises(SystemExit):
                self.run_command(*command)
        for frame in [
            FRAME.replace("100", "100.0"),
            FRAME.replace("26917", "4326"),
            FRAME.replace("NAVD88", "unknown"),
        ]:
            with self.assertRaises(ValueError):
                template(self.original, 0, frame=frame)
        for invalid in [None, 0, 0.101, float("nan")]:
            with self.assertRaises(ValueError):
                review(self.spec, self.original, 0, frame=FRAME, accuracy=invalid)
        valid = self.controls.read_text()
        for invalid in ['{"confirmed":false,' + valid[1:], valid + " " * CONTROL_BYTES]:
            self.controls.write_text(invalid)
            with self.assertRaises(SystemExit):
                self.run_command("release", *self.inputs, self.output, *self.options)
        self.assertFalse(self.output.exists())


if __name__ == "__main__":
    unittest.main()
