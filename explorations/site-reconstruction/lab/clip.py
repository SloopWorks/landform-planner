"""Isolate PyAV and its FFmpeg libraries from OpenCV, especially on macOS."""

import json
import sys
from pathlib import Path

import av
import numpy as np
from PIL import Image

from media import MAX_EDGE, MAX_VIEWS, require


def movie(stream):
    # Allow the QuickTime/MP4 demuxer only. No playlists, external references or audio.
    with av.open(
        stream, format="mov", options={"enable_drefs": "0", "protocol_whitelist": "pipe"}
    ) as clip:
        require(len(clip.streams.video) == 1, "Use a single video track.")
        track = clip.streams.video[0]
        require(
            track.codec_context.width * track.codec_context.height <= 12_000_000,
            "Resize the video to 4K or smaller.",
        )
        location = any("location" in k.lower() for k in clip.metadata)
        start = prev = best = None
        bucket = -1
        for i, frame in enumerate(clip.decode(track)):
            require(
                i < 3000 and frame.width * frame.height <= 12_000_000, "Shorten or resize this clip."
            )
            require(
                frame.pts is not None and frame.time_base, "Missing presentation times. Export stills."
            )
            pts = frame.pts * frame.time_base
            if start is None:
                start = pts
            require(prev is None or prev < pts, "Ambiguous video timing. Export stills.")
            prev = pts
            current = int(2 * (pts - start))
            require(current < MAX_VIEWS, "Trim the clip to under 24 seconds.")
            if current != bucket:
                if best:
                    yield best[1:]
                bucket, best = current, None
            require(frame.rotation % 90 == 0, "Export video upright before marking points.")
            small = frame.reformat(width=320, height=200, format="gray").to_ndarray()
            gray = small.astype(np.int16)
            sharpness = (
                4 * gray[1:-1, 1:-1]
                - gray[1:-1, :-2]
                - gray[1:-1, 2:]
                - gray[:-2, 1:-1]
                - gray[2:, 1:-1]
            ).var()
            if best is None or sharpness > best[0]:
                upright = np.rot90(frame.to_ndarray(format="rgb24"), frame.rotation // 90)
                best = (
                    sharpness,
                    Image.fromarray(upright),
                    {
                        # Preserve every tick across the JSON/JavaScript boundary.
                        "pts": str(frame.pts),
                        "timeBase": str(frame.time_base),
                        "seconds": float(pts),
                        "tag": location,
                    },
                )
        require(best is not None, "No frames in video.")
        yield best[1:]


if __name__ == "__main__":
    try:
        frames = []
        for i, (image, metadata) in enumerate(movie(sys.stdin.buffer)):
            image.thumbnail((MAX_EDGE, MAX_EDGE), Image.Resampling.LANCZOS)
            image.save(Path(sys.argv[1]) / f"{i}.png", compress_level=1)
            frames.append(metadata)
        print(json.dumps(frames))
    except ValueError as exc:
        print(json.dumps(str(exc) if type(exc) is ValueError else "Cannot decode the movie."))
