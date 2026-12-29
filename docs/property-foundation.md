# One property, several views

For a first visit, start with a question. **Where could runoff cross this path, what evidence supports that answer, and where should a collaborator check it?**

1. Open **Site model → Study → Sources & accuracy**. Check the terrain, date, horizontal reference, heights and preview of missing ground. Choose a surface, then compare the same viewpoint with another. The map probe reports terrain and available soil evidence.
2. Select **Explore water flow**. Trace a channel, inspect the profile and catchment and compare with land cover and the aerial. A lighter branch can have missing contributing area. Check whether the route goes through a building or crosses a road where a drain might change the path.
3. Use **Photos & video** to inspect the original camera positions. Where a surveyed visit passes the separate comparison checks, review the modeled route in the scene. Return to **Study** for elevations and profiles.
4. In a [shared workspace](workspace.md), add a pin with a question or paint a proposed path. Review the draft before finishing. Have another participant find it in **Shared marks** or on Quest. Record what was actually observed separately. A shared drawing does not edit the ground.
5. Repeat after importing another evidence layer or visit. The earlier sources keep their dates, native units and limitations. The [site model guide](site-model.md) covers controls and [Gaussian scenes](gaussian.md) covers private import, placement and training.

## Representations

```mermaid
flowchart TD
  A[Packaged study, authorized providers or GIS imports] --> B[Study frame, outline and terrain sampler]
  A --> C[Available layers, credits and dates]
  B --> D[Terrain and water calculations]
  B --> E[Map and study table]
  C --> E
  D --> E
  D --> F[Directed reaches with gaps and uncertainty]
  F --> G[Browser and Quest renderers]
  H[Project members] --> I[Role and revision checked annotations]
  I --> G
  I --> E
  J[Private photos and clips] --> K[Local reconstruction]
  K --> L[Centered scene and camera stops]
  K --> M[Optional provenance and survey files]
  L --> N[Private browser or Quest inspection]
  L --> Q[Local landmark observations and visual fit]
  C --> Q
  M --> O{Browser reference and independent checks}
  B --> O
  O -->|Confirmed| P[Temporary visual comparison]
  F --> P
  L --> P
  O -->|Unverified| N
```

The study supplies geometry for measurements and hydrology. Aerials and learned appearance supply visual context. The browser reads the existing data through a small number of adapters. The [data foundation](data-foundation.md) describes source permissions and the project integrity migration.

| Boundary | Current contract |
| --- | --- |
| Study | `landscape/property-frame.ts` describes horizontal coordinates, height datum, units and a northwest origin. `property-catalog.ts` enumerates currently available study layers and upstream evidence. It reuses the existing surface painters, legends, survey sampler and AR groups. No automatic provider fetch. |
| Computation | `property-fields.ts` stores numeric columns by sample kind, revision and order. Each includes units, source and evidence type. Unknown samples are NaN in memory. Zero is valid. Combining different layouts fails. An appearance-derived value remains visual even when expressed in metres. |
| Display | The existing planning engines calculate terrain, water and interventions. The 2D map, tabletop, field views and Quest use the applicable study products. Animation conveys direction only. It cannot change a scenario minute, infer a flow path through a gap or supply depth, velocity or discharge. |
| Private comparison | A centered point view or Gaussian scene can be opened alone. A separate location file, explicit confirmation and terrain checks enable a temporary browser comparison. Only the fit area of a registered Gaussian scene receives modeled runoff and selected shared marks. A [visual alignment](landmarks.md) supports the alignment editor and local visit map. It cannot authorize a terrain or project overlay. The effect is visible through foreground objects. |
| Collaboration | Existing revision-bound project pins and paths carry the label, color and study position across devices. Freehand ground paint becomes a bounded path on Finish. Pointer presence is transient. A device aligns its own view. A project does not establish a common physical room. |
| Dates | Provider dates, acquisition times, relative video offsets and processing times have different meanings. The optional lab catalog records the inputs of a run. The optional private camera date index maps each recorded stop to a catalog source. The centered file carries no survey or absolute time. Unknown dates stay unknown. |

## Accuracy and spatial joins

Study XY is east and south from the grid's northwest corner in planner feet. Z is absolute height in planner feet. Survey coordinates use projected easting and northing in native units plus height in metres. The local comparison uses east, up and south in metres. Subtract the local origin in double precision before GPU conversion. Do not pass an angle, exaggerated rendering height or headset pose to a distance calculation.

For a common property frame, the code checks the horizontal EPSG code against its native unit and accepts only a recognized height reference. [Supported axes](../shared/survey-axes.cjs) include specific metric grids, US survey feet and international feet. An unrecognized grid, an angular coordinate system or a depth code cannot enable a georeferenced comparison. Existing centered views retain their own coordinates. To support an additional grid, verify its axes, units and intended extent with the publisher, extend the checks in both the planner and the [lab](../explorations/site-reconstruction/lab/place.py) and rerun `verify_original.py`. The field editor takes easting first and northing second. Correct units alone do not resolve projection scale, elevation datum, coordinate epoch or survey quality.

Use the native grid first. For example, [EPSG:6597](https://epsg.io/6597) uses US survey feet horizontally. This says nothing about the height datum or vertical units. An imported terrain may normalize its own lengths to international feet. Check both projected spans against the declared dimensions. Cross-projection transfer requires explicit horizontal transforms, consistent datums and a numerical round trip within 1 cm. That tolerance only detects inconsistent conversions. The available WGS84 display transform has no survey-grade datum correction. Reference labels, digests and round trips cannot prove control accuracy. There is no automatic height datum conversion.

A position can have many properties with different spatial support. A soil survey polygon describes a map unit. A vegetation pixel describes a footprint and time window. A Gaussian represents an estimated appearance. A confirmed comparison samples elevation, slope, mapped WorldCover class and canopy height at each supported position where available. Missing terrain leaves the joined values unknown. The report counts categorical codes separately and excludes unrecognized values. Zero canopy can be observed even when the surface class is unknown. The displayed mean weights centers by their frequency. Use the source grid or polygons and area weights for property totals. Use field measurements for infiltration and site-specific engineering decisions.

## Adding evidence and capabilities

- Keep original data and metadata private. Add new providers through the existing study or atlas import paths. Preserve attribution, rights, observation window, resolution, datum, missing values, footprint and the evidence class. Unsupported or unavailable sources remain absent.
- Add an independent field to a known sample order without editing the renderer's packed records. A re-sort, new reconstruction or changed grid requires a new identity. The browser's in-memory identity lives only for the decoded object. A durable external column needs the exact digest, format, sample count and ordering.
- The optional private [capture catalog](https://github.com/SloopWorks/landform-planner/tree/main/explorations/site-reconstruction/provenance) records versioned origins, assets, time claims and dependency edges. A new derivation can reference existing inputs. The schema supports tile and subset lineage. The trainer writes one bounded snapshot for an explicitly requested run. The planner does not maintain a property-wide database.
- Reuse existing results when the inputs and their interpretation are unchanged. A new physical model may need new measurements or derived products. Correcting the coordinate frame or source data can invalidate dependent results. Automatic scheduling, blanket recomputation and background storage growth are outside this release.
- Keep proposals separate. A proposed grade, bed or patio needs dimensions, support, clearances and a reversible project revision. A rendered surface alone cannot authorize construction or excavation.

## Rendering and operating limits

**2D** uses georeferenced map imagery, terrain, vectors and planning layers. The coverage inset samples at most 192 × 192 locations in grid orientation. It may miss small gaps. Its white outline, when present, shows a confirmed control area. Camera positions do not establish visibility. An overhead Gaussian view is perspective and may be tilted. A higher-resolution map replacement needs separate orthorectification, georegistration, valid pixel coverage and source rights.

**Visit map** indexes up to 16 distinct scenes in 256 MiB of explicitly selected files. It validates each model and its optional companion hashes sequentially. The index holds camera positions, fit evidence, dates, file handles and a separate RGBA grid and mask per scene (long side ≤512 cells). Appending indexes the new files only once the initial index exists. Editing a landmark rebuilds one projection. Selecting a camera rechecks the scene digest. Open and confirm each survey before using it on the map. Reconfirm separately for terrain comparison. This sparse composite is for visual navigation. It does not contribute to terrain joins or supply an orthophoto.

**Browser and mobile** can list 64 local scenes and decode the selected one. A replacement is validated before the old scene is released. One scene is capped at 500,000 Gaussians and 5,000 camera stops. Study sampling and joins are bounded. WebGL2 draws anisotropic splats. Reduced-capability rendering can fall back to centers. Near captured viewpoints expect better fidelity than at arbitrary new angles. No automatic training or media upload occurs.

**Quest** supports centered private local viewing and shared project studies separately. Use the [native verification checklist](quest.md) on physical hardware. Stereo readback in a host harness establishes image content and eye separation. A frame budget of 33.3 ms at 30 fps on a desktop cannot certify headset cadence, thermal behavior or comfort.

## Repeatable desktop benchmark

Run `npm run build` and then `node scripts/benchmark-site.mjs` with Playwright Chromium available. This offline test builds a synthetic valley, imports 435,600 Gaussian samples with a separate synthetic transform and enables runoff. It times a fixed view, keyboard orbit, sideways travel and travel while turning. Each pass warms up for eight frames and measures 120 intervals. It checks full instanced draws, visible valley pixels and the expected changes in camera position and orientation. A one-pixel readback synchronizes each sample with the GPU. It reports the rendering backend, canvas size, update rate, median and 95th percentile interval, and intervals over a 30 fps budget. It closes Chromium and writes no model or timing files.

A short desktop test excludes training, loading, network delivery, stereo compositor cost and thermal throttling. Keep separate measurements for a phone and for a sustained two-eye session on a headset. The synthetic ground is intentionally simple. Foliage and translucent layers can increase overdraw even with fewer Gaussians.

## Verification loop

Use synthetic data in the repository and local private data only outside it. Run the commands in [AGENTS.md](https://github.com/SloopWorks/landform-planner/blob/main/AGENTS.md). Exercise missing terrain, unit changes, unrelated or altered location files, failed replacements, narrow layouts, stereo cameras, and profile/session changes. Open the same marks from another role. Check rejection after revocation and a stale revision. Keep a fixed-camera rendering comparison separate from a positional accuracy check. Never publish personal property fixtures, camera frames, location files, private screenshots or local logs.
