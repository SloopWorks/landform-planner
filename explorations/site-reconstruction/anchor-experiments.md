# How much does one more view or anchor buy?

[Property alignment research](anchor-networks.md) · Synthetic calculations on 27 December 2026

**Three widely separated views beat nine closely spaced ones in this fixture.** This is a test of one part of [Landform's solver](lab/register.py). The second and third examples isolate the geometry of fitting a whole scene and of correcting a drifting trajectory. They use different error models. Their numbers cannot be added or read as field specifications.

## 1. Run the actual registration solver

Each row uses 500 trials with the same seven synthetic marks as [Registration.setUp](lab/test_capture.py). Five set the transform. Two check it. Cameras look north from 1 m up, with the same rotation and evenly spaced centres along an east–west line at south coordinate 12 m. Points have optical depths of 10–14 m. Lens focal length is 1,040 px at 1,200 × 800, with zero distortion. The only random error is independent Gaussian pick noise of 0.5 px standard deviation per axis. Camera poses, calibration and reference coordinates are exact except for the last experiment. The fixture declares 0.05 m reference uncertainty for the existing eligibility tests. It does not inject 5 cm of noise.

| Total span | Views | Accepted trials | Horizontal RMSE vs supplied checks | Vertical RMSE | Horizontal RMSE vs original truth |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 m | 3 | 0/500 | — | — | — |
| 2 m | 3 | 500/500 | 6.27 cm | 0.63 cm | 6.27 cm |
| 2 m | 9 | 500/500 | 4.42 cm | 0.41 cm | 4.42 cm |
| 4 m | 3 | 500/500 | 3.15 cm | 0.47 cm | 3.15 cm |
| 4 m | 9 | 500/500 | 2.22 cm | 0.29 cm | 2.22 cm |
| 4 m with all survey coordinates shifted 8 cm east | 3 | 500/500 | 3.15 cm | 0.47 cm | **8.61 cm** |

For accepted trials, pool the two checks per trial and take the square root of the mean squared horizontal distance or signed height error. The two checks share a fit. They do not represent 1,000 independent sites. The 1 m span always failed the angle screen. In this horizontal setup weak depth mostly affects north–south position. A downward-looking camera would direct depth error differently. A wide baseline may lose matches in real imagery. The experiment starts **after** correspondence and pose estimation and skips detection, scene reconstruction, sensor fusion and Gaussian training.

In the last row a deliberately unreported systematic error affects **both** fit and check coordinates. The fit follows it. The check residuals against the same source are identical to the unshifted run. Only an external reference can expose that common translation.

Run from `explorations/site-reconstruction/lab` with the [lab environment](README.md#try-it-locally). Paste each Python block into `uv run --python 3.12 --with-requirements requirements.txt python -B -` on standard input, ending with Ctrl-D on macOS. The first block calls the existing fixture and solver directly. The other two need only NumPy. All use synthetic values and write no data files.

```python
from test_capture import Registration
from collections import Counter
import numpy as np

for span, views, shift in [(1, 3, 0), (2, 3, 0), (2, 9, 0), (4, 3, 0),
                           (4, 9, 0), (4, 3, .08)]:
    f = Registration()
    f.setUp()
    template = f.cameras["0"]
    f.cameras = {str(i): dict(template, t=np.array([-x, 1., 12.]))
                 for i, x in enumerate(np.linspace(-span/2, span/2, views))}
    f.sizes = dict.fromkeys(f.cameras, f.sizes["0"])
    marks = f.spec["marks"]
    for m in marks:
        p = m["eus"]
        m["observations"] = {}
        for key, c in f.cameras.items():
            z = c["K"] @ (c["R"] @ p + c["t"])
            m["observations"][key] = z[:2] / z[2]
        p[0] += shift
    uv = np.array([list(m["observations"].values()) for m in marks])
    rng = np.random.default_rng(27)
    rows, failures = [], Counter()
    for _ in range(500):
        for m, picks in zip(marks, uv + rng.normal(0, .5, uv.shape)):
            m["observations"] = dict(zip(f.cameras, picks.tolist()))
        try:
            report = f.solve()[-1]
        except ValueError as exc:
            failures[str(exc).split(". ", 1)[-1]] += 1
            continue
        for check in report["errors"][5:]:
            e, u, s = check["delta"]
            rows.append([np.hypot(e, s), u, np.hypot(e + shift, s)])
    print(span, views, shift, len(rows)//2, failures)
    if rows:
        print(np.round(100 * np.sqrt(np.mean(np.square(rows), axis=0)), 2))
```

## 2. How control spread affects a fixed scene

Use local east, north, up metres for this calculation. At identity, a small translation, rotation vector and log scale change a point `p` by `δt − [p]× δω + p δlog(s)`. The cross-product matrix satisfies `[p]× v = p × v`. Stack these Jacobians divided by 0.02 m to form `B`. This assumes independent 2 cm error per coordinate of each 3D correspondence, a rigid scene with unknown uniform scale, and an exact query point. Propagate transform uncertainty alone to `(45,25,1)` with Jacobian `T`.

| Fit configuration on a 100 × 60 m patch | Horizontal RMS from transform | Vertical standard deviation |
| --- | ---: | ---: |
| Four corners and one raised centre | 1.78 cm | 1.52 cm |
| Same five plus four edge midpoints | 1.39 cm | 1.20 cm |
| Same nine squeezed into the central 20 × 12 m | 5.17 cm | 4.99 cm |

The last point prediction lies **outside** the small control footprint. It illustrates extrapolation risk and would be excluded from a Landform comparison. This first-order model assumes correct identities and no internal drift. It cannot detect reflections, spatial distortion or common survey bias.

```python
import numpy as np

def J(p):
    x, y, z = p
    skew = np.array([[0, -z, y], [z, 0, -x], [-y, x, 0]])
    return np.column_stack((np.eye(3), -skew, p))

corners = [(x, y, 0) for x in (-50, 50) for y in (-30, 30)]
mid = [(50, 0, 0), (-50, 0, 0), (0, 30, 0), (0, -30, 0)]
five = corners + [(0, 0, 3)]
nine = five + mid
T = J((45, 25, 1))
for pts in (five, nine, [(x/5, y/5, z) for x, y, z in nine]):
    B = np.vstack([J(p) for p in pts]) / 0.02
    V = T @ np.linalg.inv(B.T @ B) @ T.T
    print(np.round(100 * np.sqrt([V[0, 0]+V[1, 1], V[2, 2]]), 2))
```

## 3. Where to put the next anchor on a walk

Consider one coordinate of the error at 101 stations spaced one metre apart. Measurements constrain differences between neighbours. Independent step variance is 0.0001 m², multiplied by six for the 20 steps from station 40 to 60 to model a difficult stretch. Each observed station receives an independent 2 cm standard deviation position constraint. These stand in for already localized groups of photos. A tag sighting alone does not determine camera position. There is no other origin prior.

For an ideal gap of length `L` with exact endpoint anchors and independent Gaussian increments of variance `q` per metre, conditioning on the endpoint gives `Var[e(x)] = qx − (qx)²/(qL)`. The largest standard deviation is `√(qL)/2` at halfway. With variable noise, replace distance by accumulated variance. Here the total variance is 0.020 m², so the quarter points are approximately 41.7, 50 and 58.3 m. Round to whole stations. This is a heuristic with noisy endpoints.

| Anchored stations in metres | Peak SD | With an extra relative tie | With a common 5 cm SD shift instead |
| --- | ---: | ---: | ---: |
| 0 | 14.28 cm | 9.37 cm | 15.13 cm |
| 0, 100 | 7.21 cm | 7.21 cm | 8.77 cm |
| 0, 5, 10, 15, 20 | 13.51 cm | 8.15 cm | 14.41 cm |
| 0, 25, 50, 75, 100 | 4.53 cm | 4.29 cm | 6.75 cm |
| 0, 42, 50, 58, 100 | **3.86 cm** | **3.71 cm** | **6.32 cm** |
| Every 10 m including both ends | 4.09 cm | 4.06 cm | 6.46 cm |

Stack whitened differences and station observations as rows of `A`. With linear Gaussian noise, the conditional covariance is `(AᵀA)⁻¹` under a flat prior. Report the largest pointwise standard deviation, **not** the expected maximum observed error. Column three adds an independent measurement of the difference between stations 60 and 40 with 2 cm standard deviation. Column four adds only an independent uncertain translation shared by all absolute references. It survives unchanged in the reconstructed origin. The two-end case shows how a relative tie can leave the weakest point unimproved.

```python
import numpy as np

I = np.eye(101)
D = np.diff(I, axis=0)
q = np.full(100, 0.01**2)
q[40:60] *= 6
def peak(stations, loop=False):
    A = np.vstack((D / np.sqrt(q[:, None]), I[stations] / 0.02))
    if loop:
        A = np.vstack((A, (I[60] - I[40]) / 0.02))
    return np.sqrt(np.diag(np.linalg.inv(A.T @ A)).max())

for s in ([0], [0, 100], [0, 5, 10, 15, 20], [0, 25, 50, 75, 100],
          [0, 42, 50, 58, 100], list(range(0, 101, 10))):
    p = peak(s)
    print(s, *(round(100*x, 2) for x in (p, peak(s, True), np.hypot(p, .05))))
```

Five carefully placed constraints beat eleven uniformly spaced ones **for this assumed noise pattern**. The layouts are not nested. Adding an independent correct observation to a fixed layout cannot increase its linear posterior variance. Try removing the factor of six to see why these exact positions do not generalize. A real walk also has orientation, scale, occlusion, sensor bias and correlated measurements. Test the predicted weak areas against separately measured points.
