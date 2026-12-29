"""Render a small calibration range with exact image measurements, no real site data."""

import json
import subprocess
import sys
from pathlib import Path

import cv2
import numpy as np

from targets import tag

WIDTH, HEIGHT = 1200, 800
K = np.array([[1040.0, 0, 599.5], [0, 1040.0, 399.5], [0, 0, 1]])


def scene():
    """Independently textured quads with known 3D corners. Local coordinates are E, up, S."""
    rng = np.random.default_rng(30)
    surfaces, marks = [], []

    def face(corners, color, boards=False):
        a, b, _, d = np.array(corners)
        w, h = (max(32, int(np.linalg.norm(edge - a) * 170)) for edge in [b, d])
        noise = sum(
            cv2.resize(
                rng.normal(0, std, (max(2, h // s), max(2, w // s))).astype("f"),
                (w, h),
                interpolation=cv2.INTER_CUBIC,
            )
            for s, std in [(2, 13), (6, 20), (28, 16), (85, 8)]
        )
        if boards:
            noise[::27] -= 60
            noise[1::27] -= 30
        texture = np.clip(np.array(color) + noise[:, :, None], 0, 255).astype("uint8")
        surfaces.append((np.array(corners, float), texture))

    def wall(x, z, w, h, color, y=0, boards=False):
        face([(x, y + h, z), (x + w, y + h, z), (x + w, y, z), (x, y, z)], color, boards)

    def box(x, z, w, h, depth, color):
        wall(x, z, w, h, color, boards=True)
        for a in [x, x + w]:
            face(
                [(a, h, z - depth), (a, h, z), (a, 0, z), (a, 0, z - depth)],
                np.array(color) * 0.67,
                True,
            )
        face([(x, h, z - depth), (x + w, h, z - depth), (x + w, h, z), (x, h, z)], (64, 77, 72), True)

    face([(-7, 0, -5), (7, 0, -5), (7, 0, 6), (-7, 0, 6)], (66, 123, 119))
    wall(-6, -3.4, 12, 1.6, (62, 90, 113), boards=True)
    for x in range(-5, 6, 2):
        wall(x, -3.3, 0.13, 1.85, (81, 138, 167))
    box(0.15, -1.15, 3.1, 2.6, 1.5, (58, 88, 167))
    wall(0.42, -1.12, 0.86, 2.14, (54, 67, 47))
    wall(1.63, -1.12, 1.24, 1.05, (201, 232, 242), 0.96)
    for x in [1.68, 2.27]:
        wall(x, -1.10, 0.54, 0.95, (91, 71, 49), 1.01)
    box(-2.8, 0.6, 1.9, 0.52, 1.2, (92, 148, 191))
    box(-3.7, -1.5, 0.55, 1.8, 0.5, (97, 119, 95))
    box(1.7, 1.78, 1.15, 0.36, 0.65, (101, 174, 213))

    for i, (x, y, z) in enumerate(
        [
            (-4, 0.5, -2.7),
            (-3.2, 0.45, 2.65),
            (3.4, 0.45, 2.6),
            (3.8, 2.3, -2.8),
            (0.15, 2.4, -1),
            (-2, 0.9, 0.7),
            (2, 1.5, -0.9),
        ]
    ):
        wall(x - 0.045, z - 0.02, 0.09, y, (66, 99, 98))
        corners = [
            (x - 0.23, y + 0.23, z),
            (x + 0.23, y + 0.23, z),
            (x + 0.23, y - 0.23, z),
            (x - 0.23, y - 0.23, z),
        ]
        surfaces.append((np.array(corners), cv2.cvtColor(tag(i), cv2.COLOR_GRAY2BGR)))
        marks.append(
            {
                "id": chr(i + 65),
                "role": "fit" if i < 5 else "check",
                "eus": [x, y, z],
                "observations": {},
            }
        )
    return surfaces, marks


def generate(directory: Path, offset=(0, 0, 0)):
    surfaces, marks = scene()
    directory.mkdir(parents=True, exist_ok=True)
    for i, x in enumerate(np.linspace(-4.2, 4.2, 16)):
        center = np.array([x, 2.9 + 0.96 * np.sin(0.47 * i), 8.9 - 0.075 * x * x])
        center += offset
        forward = [0, 0.9, -0.1] - center
        forward /= np.linalg.norm(forward)
        right = np.cross(forward, [0, 1, 0])
        right /= np.linalg.norm(right)
        projection = K @ np.array([right, np.cross(forward, right), forward])

        def project(points, center=center, projection=projection):
            p = (points - center) @ projection.T
            return (p[:, :2] / p[:, 2:]).astype("float32")

        frame = np.full((HEIGHT, WIDTH, 3), (233, 212, 179), dtype="uint8")
        for corners, tile in surfaces:
            h, w = tile.shape[:2]
            src = np.float32([(0, 0), (w - 1, 0), (w - 1, h - 1), (0, h - 1)])
            dst = project(corners)
            transform = cv2.getPerspectiveTransform(src, dst)
            left, top, width, height = cv2.boundingRect(dst)
            a, b = max(left, 0), max(top, 0)
            roi = frame[b : max(0, top + height), a : max(0, left + width)]
            if roi.size:
                transform[:2] -= np.outer([a, b], transform[2])
                cv2.warpPerspective(
                    tile, transform, roi.shape[1::-1], dst=roi, borderMode=cv2.BORDER_TRANSPARENT
                )
        name = f"{i:03d}.jpg"
        cv2.imwrite(str(directory / name), frame, [cv2.IMWRITE_JPEG_QUALITY, 94])
        for p in marks:
            u, v = project([p["eus"]])[0]
            if 25 < u < WIDTH - 25 and 25 < v < HEIGHT - 25:
                p["observations"][name] = [round(float(u), 3), round(float(v), 3)]
    return {
        "frame": "Synthetic garden / arbitrary origin and height datum",
        "accuracy": 0.01,
        "marks": marks,
    }


def mixed_media(root):
    """Shared private test batch for the HTTP and desktop journeys."""
    spec = generate(root / "images")
    # Use a separate interpreter so OpenCV and the PyAV wheel never share FFmpeg.
    subprocess.run(
        [
            sys.executable,
            "-c",
            """
from pathlib import Path
import av
from PIL import Image
with av.open('test.mp4','w') as target:
    stream=target.add_stream('mpeg4',rate=2)
    stream.cctx.width,stream.cctx.height,stream.cctx.pix_fmt=1200,800,'yuv420p'
    stream.cctx.bit_rate=10_000_000
    for path in sorted(Path('images').glob('*.jpg'))[:11]:
        for packet in stream.encode(av.VideoFrame.from_image(Image.open(path))):
            target.mux(packet)
    for packet in stream.encode():
        target.mux(packet)
""",
        ],
        cwd=root,
        check=True,
    )
    files = [root / "test.mp4"] + sorted((root / "images").glob("*.jpg"))[11:]
    return spec, files


if __name__ == "__main__":
    dest = Path(sys.argv[1])
    dest.mkdir(parents=True)
    (dest / "marks.json").write_text(json.dumps(generate(dest / "images"), indent=2))
