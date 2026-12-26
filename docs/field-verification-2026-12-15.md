# Field planner verification · December 15, 2026

The [baseline comparison](csrx-parity-2026-12-15.md) describes the December 15 production version before these fixes. The following checks used the bundled Transou property, imported field files, known synthetic basins and real provider responses.

| Check | Result |
|---|---|
| Rejected boundary | Selecting the East polygon with an interior ring clears the prior West outline and disables Load. Selecting West again enables Load. Switching to a manual selection supersedes a pending file read. |
| Drain tile | The bundled default reports 21% connected coverage, 0.246 ft³/s required discharge and 15,188.8 ft of feasible pipe. The export reopened in GDAL as WGS84. The 40 sized runs had invert depths between 3.75 and 11.99 ft. The former release reported 72% coverage and sized 15 pipes that rose above ground. |
| Imported field | The original 6.9-acre North Carolina GeoJSON reproduced 12,900.3 yd³ each of cut and fill with the public USGS terrain response. A local request also exercised a USGS 502 response. That field opened with coarse overview elevation and disabled detailed grading. |
| Grading | The report generated four US Letter landscape pages. Existing ground and design share an elevation scale. The signed stake IDs match the exported grading CSV. The separate general field map with a grading result and warning fits one Letter page on the bundled property. |
| Pond and dam | The ring fixture exported its effective embankment reaches. The valley fixture traced its limiting spill path, while an immediately leaking alignment refused to impound water. Scrubbing to full pool produced a separate 3D water mesh and rewinding to empty removed it. |
| Surface hydrology | Synthetic runs exercised partial pipes, reversed head, backwater, mass conservation and per-outlet peaks. The Transou browser journey drew a ditch, dam, culvert and point drain, exported the probe path and outlets, and reproduced the same storm frame after rewind. Hydraulic results are screening estimates with assumed surface roughness and pipe losses. |
| Field profile | Re-editing a profile preserved linked chart and map station selection. The georeferenced CSV supplied geographic coordinates, local distances, metric columns when selected and sampled elevations. |
| Keyline grid and layers | All 17 default transects crossed the study area. Changing bearing or spacing rebuilt the geometry. The grid remained legible over both imagery and relief in the atlas and in 3D. Hide all cleared reference contours, design overlays and both base surfaces. |
| Line editor | Level tracing held 0%. Graded tracing accepted a target before or after placement. A candidate-derived trace submitted 6,378 WebGL overlay vertices with its layer on and zero with it off, with the same 53,748-triangle terrain mesh. |
| Camera | The bundled aerial registered with the 3D mesh. Detail increased on zoom. Camera capture produced a PNG and a playable WebM. A lost WebGL context restored the camera and aerial texture. |
| Field restoration and measurement units | Firefox and WebKit restored the same live North Carolina field, map view, 2.8 ha area and 15.2 m scale. Changing to Mill Creek during a delayed restore kept Mill Creek selected through the next reload. |
| Terrain preview | At 36.16849°, −80.36104° the regional mosaic reported 920.8 ft. The USGS point check reported 921.2 ft in NAVD88. These products have different resolutions. |
| Cross-border terrain | At 49°, −110°, both U.S. and Canadian services were queried. The available U.S. terrain covered about 68% of the test field. Missing cells stayed empty. The coarse 10 m data admitted reconnaissance tools. Synthetic overlap tests also exercised the qualified fill path. |

Run `npm test` for model and format checks. Run `npm run test:browser` for the browser journeys, with `LANDFORM_URL` set to a preview or public URL to exercise that build. The isolated WebGL elevation fixture continues to load renderer code locally. Software checks exercise the declared model assumptions. Property-specific construction decisions still require field survey and engineering review.
