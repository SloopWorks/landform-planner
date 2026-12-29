"""Fictional calibrated frames and a centered, inert viewer for offline tests."""

import base64
import hashlib
import json
import struct
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import numpy as np
import pycolmap
from PIL import Image

from gaussian import export_path
from original_cameras import load_original


def make_fixture(root: Path):
    sparse = root / "sparse"
    images = root / "images"
    sparse.mkdir()
    images.mkdir()
    viewer, scene = root / "viewer.html", root / "example.lfgauss"
    model = pycolmap.Reconstruction()
    cam = pycolmap.Camera.create_from_model_name(1, "SIMPLE_RADIAL", 480.0, 640, 480)
    cam.params = [480.0, 320.0, 240.0, 0.012]
    model.add_camera_with_trivial_rig(cam)
    xyz = np.mgrid[-2.5:2.51:0.5, -1.5:1.51:0.5, -1.5:1.51:0.5].reshape(3, -1).T.copy()
    xyz = xyz[(np.abs(xyz[:, 0]) + 2.5) < 0.63 * (xyz[:, 2] + 8)]
    poses = []
    for j in range(6):
        c = np.array([j - 2.5, 0.0, -8.0])
        name = f"{100 + j:04d}.jpg"
        uv = cam.img_from_cam(xyz - c)
        img = pycolmap.Image(name=name, keypoints=uv, camera_id=1, image_id=j + 1)
        pose = pycolmap.Rigid3d(pycolmap.Rotation3d(), -c)
        model.add_image_with_trivial_frame(img, pose)
        pixels = np.full((480, 640, 3), 25 + j * 24, dtype=np.uint8)
        u, v = np.floor(uv).astype(int).T
        pixels[v, u] = 255
        Image.fromarray(pixels).save(images / name)
        poses.append(
            {
                "frame": 100 + j,
                "C": c.tolist(),
                "R": np.eye(3).ravel().tolist(),
                "width": 640,
                "height": 480,
                "cx": 320,
                "cy": 240,
                "sourceFocal": 480.0,
                "k1": 0.012,
                "fx": 480 * (1 + 0.012 * 0.64),
                "fy": 480 * (1 + 0.012 * 0.64),
                "depth": 8.0,
                "pose": "registered",
            }
        )
    for i, point in enumerate(xyz):
        model.add_point3D(
            point,
            pycolmap.Track([pycolmap.TrackElement(j + 1, i) for j in range(6)]),
            np.array([180, 100, 80], np.uint8),
        )
    model.update_point_3d_errors()
    model.write_binary(sparse)
    poses.append(dict(poses[-1], frame=106, C=[2.0, 0.0, -8.0], pose="interpolated"))
    payload = base64.b64encode(
        struct.pack("<3f12e", 0, 0, 0, 2, 1, 0, 0, 1, 0, 0, 0, -2, -2, -2, 0)
    ).decode()
    data = {"count": 1, "payload": payload, "cameras": poses, "start": 2}
    viewer.write_text("<script>const models=" + json.dumps([data]) + ";</script>")
    export_path(scene, 1, payload, poses, 2)
    return viewer, 0, scene, sparse, images


class OriginalCameraTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.args = make_fixture(self.root)
        self.viewer, _, self.scene, self.sparse, self.images = self.args
        self.source = json.loads(
            self.viewer.read_text().split("models=")[1].split(";</script>")[0]
        )[0]

    def replace(self, regenerate=False):
        m = self.source
        self.viewer.write_text("<script>const models=" + json.dumps([m]) + ";</script>")
        if regenerate:
            self.scene.unlink()
            export_path(self.scene, m["count"], m["payload"], m["cameras"], m["start"])

    def test_registration_and_frame_identity(self):
        c = load_original(*self.args)
        self.assertEqual(c.stations, {f"{j:04d}.jpg": j - 100 for j in range(100, 106)})
        self.assertEqual(c.sha256, hashlib.sha256(self.scene.read_bytes()).hexdigest())
        self.assertEqual(
            c.image_digests["0101.jpg"],
            hashlib.sha256((self.images / "0101.jpg").read_bytes()).hexdigest(),
        )
        self.assertEqual(c.sizes["0101.jpg"], (640, 480))
        cam = c.cameras["0100.jpg"]
        np.testing.assert_allclose(cam["K"], [[480, 0, 319.5], [0, 480, 239.5], [0, 0, 1]])
        np.testing.assert_allclose(cam["dist"], [0.012, 0, 0, 0])
        np.testing.assert_allclose(cam["R"], np.eye(3))
        np.testing.assert_allclose(cam["t"], [2.5, 0, 8])
        np.testing.assert_allclose(c.first_center, [-0.5, 0, -8])
        np.testing.assert_allclose(c.display_basis, np.diag([1, -1, -1]))
        self.assertAlmostEqual(c.display_scale, 0.4)
        self.assertEqual(c.xyz.shape, (469, 3))
        self.assertEqual(c.fingerprint, load_original(*self.args).fingerprint)
        # A different file under the same frame name invalidates saved controls.
        Image.new("RGB", (640, 480), "orange").save(self.images / "0102.jpg")
        self.assertNotEqual(c.fingerprint, load_original(*self.args).fingerprint)

    def test_legacy_unlabeled_requires_exact_associations(self):
        self.source["cameras"].pop()
        for cam in self.source["cameras"]:
            del cam["pose"]
        self.replace(True)
        self.assertEqual(len(load_original(*self.args).cameras), 6)
        self.source["cameras"][0]["frame"] = 909
        self.replace()
        with self.assertRaisesRegex(ValueError, "association"):
            load_original(*self.args)

    def test_reject_pose_and_lens_even_when_bytes_match(self):
        for key, value in [
            ("k1", 0.02),
            ("sourceFocal", 470),
            ("C", [0, 0, 10]),
            ("width", 700),
            ("fx", 500),
        ]:
            with self.subTest(key=key):
                cam = self.source["cameras"][1]
                old = cam[key]
                cam[key] = value
                self.replace(True)
                with self.assertRaisesRegex(ValueError, "lens|pose"):
                    load_original(*self.args)
                cam[key] = old

    def test_exact_reexport_including_non_camera_bytes(self):
        data = bytearray(self.scene.read_bytes())
        data[-4] ^= 1
        self.scene.write_bytes(data)
        with self.assertRaisesRegex(ValueError, "Scene bytes"):
            load_original(*self.args)

    def test_duplicate_wrong_size_and_symlink_jpegs(self):
        first, second = self.images / "0100.jpg", self.images / "0101.jpg"
        second.write_bytes(first.read_bytes() + b"extra")
        with self.assertRaisesRegex(ValueError, "Repeated"):
            load_original(*self.args)
        Image.new("RGB", (300, 128)).save(second)
        with self.assertRaisesRegex(ValueError, "size"):
            load_original(*self.args)
        second.unlink()
        second.symlink_to(first)
        with self.assertRaisesRegex(ValueError, "unlinked"):
            load_original(*self.args)

    def test_unsafe_or_ambiguous_sparse_image_names(self):
        file = self.sparse / "images.bin"
        raw = file.read_bytes()
        for value in [b"../x.jpg", b"0101.jpg", b"/000.jpg", b"..\\x.jpg"]:
            file.write_bytes(raw.replace(b"0100.jpg", value))
            with self.assertRaisesRegex(ValueError, "basename|Ambiguous"):
                load_original(*self.args)

    def test_binding_includes_sparse_tables_and_rejects_replacement(self):
        before = load_original(*self.args)
        sparse = self.sparse / "points3D.bin"
        raw = bytearray(sparse.read_bytes())
        raw[8 + 8 + 24] ^= 1  # Only one archived feature color changed.
        sparse.write_bytes(raw)
        after = load_original(*self.args)
        self.assertEqual(before.sha256, after.sha256)
        self.assertNotEqual(before.fingerprint, after.fingerprint)
        original_open = Image.open

        def replace_during_read(*args, **kwargs):
            sparse.write_bytes(raw + b"changed")
            return original_open(*args, **kwargs)

        with (
            patch("original_cameras.Image.open", side_effect=replace_during_read),
            self.assertRaisesRegex(ValueError, "changed"),
        ):
            load_original(*self.args)

    def test_excessive_source_dimensions_and_unsupported_camera(self):
        file = self.sparse / "cameras.bin"
        raw = file.read_bytes()
        for offset, value in [(12, 4), (16, 5000)]:
            data = bytearray(raw)
            struct.pack_into("<I", data, offset, value)
            file.write_bytes(data)
            with self.assertRaisesRegex(ValueError, "SIMPLE_RADIAL|dimensions"):
                load_original(*self.args)

    def test_unregistered_start_and_repeated_station(self):
        cam = self.source["cameras"][2]
        cam["pose"] = "interpolated"
        self.replace()
        with self.assertRaisesRegex(ValueError, "including the start"):
            load_original(*self.args)
        cam["pose"] = "registered"
        cam["frame"] = 100
        self.replace()
        with self.assertRaisesRegex(ValueError, "Repeated"):
            load_original(*self.args)

    def test_exclude_interpolation_and_ambiguous_camera_roles(self):
        cam = self.source["cameras"][0]
        cam["pose"] = "interpolated"
        self.replace()
        c = load_original(*self.args)
        self.assertEqual(len(c.cameras), 5)
        self.assertNotIn("0100.jpg", c.stations)
        for role in ["synthetic", None]:
            cam["pose"] = role
            self.replace()
            with self.assertRaisesRegex(ValueError, "association"):
                load_original(*self.args)

    def test_untrusted_counts_and_truncated_records(self):
        for filename in ["images.bin", "points3D.bin", "cameras.bin"]:
            f = self.sparse / filename
            data = f.read_bytes()
            for bad in [data[:-11], struct.pack("<Q", 2**63) + data[8:]]:
                f.write_bytes(bad)
                with self.assertRaises(ValueError):
                    load_original(*self.args)
            f.write_bytes(data)

    def test_unstable_or_behind_camera_points_are_excluded(self):
        f = self.sparse / "points3D.bin"
        raw = bytearray(f.read_bytes())
        struct.pack_into("<d", raw, 8 + 8 + 16, -9.0)
        f.write_bytes(raw)
        self.assertEqual(load_original(*self.args).xyz.shape, (468, 3))


if __name__ == "__main__":
    unittest.main()
