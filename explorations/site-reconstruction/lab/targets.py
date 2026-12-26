"""OpenCV AprilTag 36h11 targets for repeat visits to a surveyed site."""

from pathlib import Path

import cv2
import numpy as np

from register import require

DICTIONARY = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_APRILTAG_36h11)
LETTERS = "ABCDEFG"


def tag(index):
    marker = cv2.aruco.generateImageMarker(DICTIONARY, index, 320)
    return np.pad(marker, 40, constant_values=255)


def sheet():
    pages = [
        (
            "<!doctype html><title>Landform survey targets</title><style>"
            "section{text-align:center;break-after:page;font:22px sans-serif} "
            "svg{width:95%;max-width:165mm;display:block;margin:auto}</style>"
        )
    ]
    for index, letter in enumerate(LETTERS):
        pages.append('<section><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">')
        for row, col in zip(*np.nonzero(tag(index)[::40, ::40] == 0)):
            pages.append(f'<rect x="{col}" y="{row}" width="1" height="1"/>')
        role = "Fit" if index < 5 else "Check"
        pages.append(f"</svg>Landform · {role} {letter} · AprilTag 36h11 / {index}</section>")
    return "".join(pages)


def locate(folder: Path):
    options = cv2.aruco.DetectorParameters()
    options.cornerRefinementMethod = cv2.aruco.CORNER_REFINE_SUBPIX
    options.cornerRefinementWinSize = 3
    detector = cv2.aruco.ArucoDetector(DICTIONARY, options)
    observations = {letter: {} for letter in LETTERS}
    for path in sorted(folder.glob("*.jpg")):
        corners, ids, _ = detector.detectMarkers(cv2.imread(str(path), cv2.IMREAD_GRAYSCALE))
        if ids is None:
            continue
        seen = set()
        for i, square in zip(ids.ravel(), corners):
            if i >= len(LETTERS):
                continue
            letter = LETTERS[i]
            require(letter not in seen, f"Duplicate target {letter} in one view. Use unique targets.")
            seen.add(letter)
            # Diagonal intersection is projectively invariant. The pixel mean isn't.
            a, b, c, d = np.column_stack((square[0], np.ones(4)))
            center = np.cross(np.cross(a, c), np.cross(b, d))
            if abs(center[2]) > 1e-8:
                observations[letter][path.name] = (center[:2] / center[2]).tolist()
    return observations
