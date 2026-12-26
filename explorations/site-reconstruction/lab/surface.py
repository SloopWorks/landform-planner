"""Densify well-spaced pairs. Keep gaps, cap memory, never infer a walking surface."""

import cv2
import numpy as np


def inside(points, hull):
    # OpenCV's default hull winds counterclockwise in the numeric coordinate plane.
    mask = np.isfinite(points).all(1)
    for (x, z), (dx, dz) in zip(hull, np.roll(hull, -1, axis=0) - hull):
        mask &= dx * (points[:, 2] - z) >= dz * (points[:, 0] - x)
    return mask


def pairs(cameras, sizes, center):
    """Pick up to twelve nearly parallel pairs with useful disparity."""
    candidates = []
    for i, (left, a) in enumerate(cameras.items()):
        for right, b in list(cameras.items())[i + 1 :]:
            if sizes[left] != sizes[right] or a["R"][2] @ b["R"][2] < 0.85:
                continue
            relative = a["R"] @ b["R"].T
            delta = a["t"] - relative @ b["t"]
            depth = (a["R"] @ center + a["t"])[2]
            if depth <= 0 or abs(delta[0]) < np.linalg.norm(delta) * 0.84:
                continue
            ratio = abs(delta[0]) / depth
            if 0.035 <= ratio <= 0.17:
                candidates.append(
                    (abs(0.09 - ratio), *((left, right) if delta[0] > 0 else (right, left)))
                )
    used = set()
    for _, l, r in sorted(candidates):
        if l in used:
            continue
        yield l, r
        used.add(l)
        if len(used) == 12:
            break


def pair_points(files, first, second, a, b, size):
    w, h = size
    ratio = min(1, 820 / max(w, h))
    dest = (round(w * ratio), round(h * ratio))
    relative = b["R"] @ a["R"].T
    translation = b["t"] - relative @ a["t"]
    ra, rb, pa, pb, q, _, _ = cv2.stereoRectify(
        a["K"],
        a["dist"],
        b["K"],
        b["dist"],
        size,
        relative,
        translation.reshape(3, 1),
        flags=cv2.CALIB_ZERO_DISPARITY,
        alpha=-1,
        newImageSize=dest,
    )
    if not np.isfinite(q).all() or pb[0, 3] >= 0 or not 0 < pa[0, 0] < 3 * dest[0]:
        return None

    def warp(name, c, rect, p):
        image = cv2.imread(str(files / name))
        maps = cv2.initUndistortRectifyMap(c["K"], c["dist"], rect, p, dest, cv2.CV_16SC2)
        return cv2.remap(image, *maps, cv2.INTER_LINEAR)

    left, right = warp(first, a, ra, pa), warp(second, b, rb, pb)
    mono = [cv2.cvtColor(image, cv2.COLOR_BGR2GRAY) for image in (left, right)]
    n = max(16, dest[0] // 64 * 16)
    matcher = cv2.StereoSGBM_create(
        0,
        n,
        5,
        P1=200,
        P2=800,
        disp12MaxDiff=1,
        uniquenessRatio=12,
        speckleWindowSize=80,
        speckleRange=2,
        mode=cv2.STEREO_SGBM_MODE_SGBM_3WAY,
    )
    disparity = matcher.compute(*mono).astype("float32") / 16.0

    def texture(image):
        gray = image.astype("float32")
        mean = cv2.blur(gray, (5, 5))
        variance = cv2.blur(gray * gray, (5, 5)) - mean * mean
        return (variance > 9) & (image > 0)

    y, x = np.nonzero((disparity > 3) & texture(mono[0]))
    other = np.rint(x - disparity[y, x]).astype(int).clip(0, dest[0] - 1)
    agreement = np.abs(left[y, x].astype(int) - right[y, other]).mean(1) < 22
    agreement &= texture(mono[1])[y, other]
    y, x = y[agreement], x[agreement]
    local = cv2.reprojectImageTo3D(disparity, q)[y, x]
    return (local @ ra - a["t"]) @ a["R"], left[y, x, ::-1]


def surface(images, cameras, sizes, xyz, rgb, registration):
    r, scale, t, hull, _ = registration
    sparse = scale * xyz @ r.T + t
    keep = inside(sparse, hull)
    if keep.sum() < 100:
        raise ValueError("Not enough detail inside the controls. Add closer views.")
    xyz, sparse, rgb = xyz[keep], sparse[keep], rgb[keep]
    span = np.ptp(hull, axis=0).max()
    center = np.median(xyz, axis=0)
    lower, upper = np.percentile(sparse[:, 1], [1, 99]) + np.array([-0.1, 0.1]) * span
    keep = (sparse[:, 1] >= lower) & (sparse[:, 1] <= upper)
    sparse, rgb = sparse[keep], rgb[keep]
    # Require two stereo pairs with distinct left cameras supporting the same voxel.
    # Select the measured sample, never the voxel center. Dense points are display-only.
    samples, colors, keys = [], [], []
    for l, other in pairs(cameras, sizes, center):
        try:
            result = pair_points(images, l, other, cameras[l], cameras[other], sizes[l])
        except cv2.error:
            continue
        if result is None:
            continue
        points, color = result
        points = scale * points @ r.T + t
        mask = inside(points, hull) & (points[:, 1] >= lower) & (points[:, 1] <= upper)
        points, color = points[mask], color[mask]
        grid = np.floor((points - t) * (380 / span)).astype("int64")
        key, idx = np.unique(
            grid[:, 0] * 1000003**2 + grid[:, 1] * 1000003 + grid[:, 2], return_index=True
        )
        keys.append(key)
        samples.append(points[idx])
        colors.append(color[idx])
    dense = 0
    if keys:
        _, first, count = np.unique(np.concatenate(keys), return_index=True, return_counts=True)
        take = first[count >= 2]
        dense = len(take)
        sparse = np.concatenate([sparse, np.concatenate(samples)[take]])
        rgb = np.concatenate([rgb, np.concatenate(colors)[take]])
    if len(sparse) > 240000:
        idx = np.random.default_rng(2).choice(len(sparse), 240000, replace=False)
        sparse, rgb = sparse[idx], rgb[idx]
    return sparse, rgb, dense
