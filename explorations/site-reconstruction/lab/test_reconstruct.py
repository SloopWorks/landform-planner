"""End-to-end synthetic, ground-truth camera test without any site data."""

import tempfile
import unittest
from pathlib import Path

import cv2
import numpy as np

from reconstruct import reconstruct


def _render(images, seed=17, prefix="", count=9):
    # Two textured planes at different depths, seen from a moving camera.
    rng = np.random.default_rng(seed)
    textures = [
        cv2.GaussianBlur(rng.integers(0, 256, (512, 640), dtype=np.uint8), (5, 5), 1) for _ in range(2)
    ]
    src = np.float32([[0, 0], [639, 0], [639, 511], [0, 511]])
    centers = []
    for i, x in enumerate(np.linspace(-1.8, 1.8, count)):
        center = np.array([x, 0.4 * np.cos(x * 2), 0.1 * x**2])
        centers.append(center)
        forward = np.array([0, 0, 5]) - center
        forward /= np.linalg.norm(forward)
        right = np.cross([0, 1, 0], forward)
        right /= np.linalg.norm(right)
        R = np.stack([right, np.cross(forward, right), forward])
        # Alternate two image resolutions, as with photos and video.
        w, h, f = (480, 360, 420) if i % 2 else (400, 300, 350)
        output = np.zeros((h, w), dtype=np.uint8)
        for (width, z), texture in zip([(8, 6.5), (2.5, 4.2)], textures):
            plane = np.column_stack(((src - [319.5, 255.5]) * width / 640, np.full(4, z)))
            camera = (plane - center) @ R.T
            pixels = camera[:, :2] / camera[:, 2:] * f + [(w - 1) / 2, (h - 1) / 2]
            warp = cv2.getPerspectiveTransform(src, pixels.astype("float32"))
            cv2.warpPerspective(texture, warp, (w, h), dst=output, borderMode=cv2.BORDER_TRANSPARENT)
        # Redder than blue to catch a BGR/RGB reversal.
        bgr = cv2.merge([cv2.subtract(output, 30), output, cv2.add(output, 30)])
        cv2.imwrite(str(images / f"{prefix}{i}.jpg"), bgr)
    return np.array(centers)


class ReconstructionTest(unittest.TestCase):
    def test_recovers_relative_camera_positions(self):
        with tempfile.TemporaryDirectory() as src, tempfile.TemporaryDirectory() as scratch:
            truth = _render(Path(src))
            cameras, xyz, rgb = reconstruct(Path(src), Path(scratch))
            self.assertEqual(list(cameras), [f"{i}.jpg" for i in range(len(truth))])
            fitted = np.array([-c["R"].T @ c["t"] for c in cameras.values()])

            def distances(x):
                return np.linalg.norm(x - x[0], axis=1)

            np.testing.assert_allclose(
                distances(fitted) / distances(fitted)[-1],
                distances(truth) / distances(truth)[-1],
                atol=0.03,
            )
            self.assertEqual(xyz.shape, rgb.shape)
            self.assertEqual(rgb.dtype, np.uint8)
            self.assertGreater(rgb[:, 0].mean(), rgb[:, 2].mean() + 40)
            self.assertGreater(len(xyz), 200)
            for i, camera in enumerate(cameras.values()):
                self.assertAlmostEqual(camera["K"][0, 0], 420 if i % 2 else 350, delta=20)
                expected = [239.5, 179.5] if i % 2 else [199.5, 149.5]
                np.testing.assert_allclose(camera["K"][:2, 2], expected)
                self.assertEqual(camera["dist"].shape, (4,))

    def test_unconnected_sequences_fail_closed(self):
        with tempfile.TemporaryDirectory() as src, tempfile.TemporaryDirectory() as scratch:
            _render(Path(src), count=6)
            _render(Path(src), count=6, seed=106, prefix="other")
            with self.assertRaisesRegex(ValueError, "Separate reconstructions|Too few"):
                reconstruct(Path(src), Path(scratch))

    def test_blank_frames_cannot_locate_cameras(self):
        with tempfile.TemporaryDirectory() as src, tempfile.TemporaryDirectory() as scratch:
            for i in range(6):
                cv2.imwrite(f"{src}/{i}.jpg", np.zeros((240, 320), dtype=np.uint8))
            with self.assertRaisesRegex(ValueError, "No reconstruction"):
                reconstruct(Path(src), Path(scratch))


if __name__ == "__main__":
    unittest.main()
