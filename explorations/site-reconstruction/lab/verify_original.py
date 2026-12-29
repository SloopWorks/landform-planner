"""Run only with synthetic controls in a temporary directory, after the planner build."""

import json
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

import cv2

from original_cameras import load_original
from original_survey import main, template
from place import survey_axes
from test_original_cameras import make_fixture
from test_original_survey import ACCURACY, FRAME, observe


def compare_supported_axes(folder):
    """Compare the standalone Python exporter to the offline JS reader."""
    codes = range(1000, 100000)
    units = {
        unit: [code for code in codes if survey_axes(code, unit, "NAVD88")]
        for unit in ("m", "ft", "us-ft")
    }
    units["up"] = [code for code in codes if survey_axes(26917, "m", f"EPSG:{code}")]
    (folder / "axes.json").write_text(json.dumps(units))


if __name__ == "__main__":
    with TemporaryDirectory() as folder:
        root = Path(folder)
        compare_supported_axes(root)
        viewer, index, scene, sparse, images = make_fixture(root)
        controls = root / "fictional-record.json"
        output = root / "temporary.lfplace"
        args = [str(p) for p in (viewer, scene, sparse, images, controls)]
        flags = ["--index", str(index), "--frame", FRAME, "--accuracy", str(ACCURACY)]
        # Paint the known targets into synthetic JPEGs before preparing
        # any fingerprints, confirming that the UI is picking image features.
        initial = load_original(viewer, index, scene, sparse, images)
        keys = observe(template(initial, index, frame=FRAME, accuracy=ACCURACY))
        for frame in keys["frames"]:
            path = images / frame["name"]
            image = cv2.imread(str(path))
            for mark in keys["marks"]:
                xy = mark["observations"].get(frame["name"])
                if xy:
                    cv2.circle(image, tuple(map(round, xy)), 4, (0, 0, 255), -1)
            if not cv2.imwrite(str(path), image):
                raise ValueError("Synthetic photo failed")
        blank = root / "blank.json"
        main(["prepare", *args[:-1], str(blank), *flags])
        main(
            ["lenses", *args[:-1], str(root / "guides.lflenses"), "--index", str(index)]
        )
        answers = observe(json.loads(blank.read_text()))
        analytic = root / "synthetic-answers.json"
        analytic.write_text(json.dumps(answers))
        exact = root / "analytic.lfplace"
        main(["release", *args[:-1], str(analytic), str(exact), *flags])
        subprocess.run(
            ["node", Path(__file__).with_name("original-picks.mjs"), root], check=True
        )
        main(["screen", *args, "--frame", FRAME])
        # Reuse the observed pixels with no control, uncertainty or approval.
        unplaced = json.loads(blank.read_text())
        clicked = json.loads(controls.read_text())
        unplaced.update(frame=None, accuracy=None)
        for mark, observation in zip(unplaced["marks"], clicked["marks"]):
            mark["observations"] = observation["observations"]
        picks = root / "observations.json"
        picks.write_text(json.dumps(unplaced))
        main(
            [
                "anchors",
                *args[:-1],
                str(picks),
                str(root / "anchors.lfanchors"),
                "--index",
                str(index),
            ]
        )
        main(["check", *args, *flags])
        if output.exists():
            raise ValueError("A check cannot create a location file.")
        main(["release", *args, str(output), *flags])
        subprocess.run(
            [
                "node",
                Path(__file__).with_name("original-planner.mjs"),
                scene,
                output,
                exact,
            ],
            check=True,
        )
