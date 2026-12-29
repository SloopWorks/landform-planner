# Landform explorations

These studies use synthetic fixtures or the public Transou example in North Carolina. They document design choices and early experiments. See the [planner guide](../README.md) for shipped features.

| Study | What to explore |
| --- | --- |
| [Next editing tools](editing.md) | Four follow-up experiments for comparing grades, designing paths, inspecting a site over time and reviewing assistant suggestions. |
| [3D landscape design study](landform-model-design.pdf) | Ten illustrated pages on terrain, tree cover, usable ground, soil and planning a field visit. |
| [Data architecture review](data-sources/architecture/README.md) | Changes to make before the next provider, with a repeatable browser benchmark, failure cases, and a proposed evidence and units model. |
| [Public geographic data catalog](data-sources/catalog/README.md) · [Sources](data-sources/catalog/sources.csv) · [US directories](data-sources/catalog/jurisdictions.csv) | Find free US, global and local data by topic, access method, reuse terms and coverage. Includes a review procedure and sample queries. |
| [Data source guide](data-sources/field-guide.md) | A comparison of 42 data sources across water, agriculture, geography, environment, flora, fauna and conservation. |
| [Interactive 42-source field study](data-sources/index.html) · [CSV](data-sources/landform-datasets.csv) | Choose a topic and expand each source to inspect limits and access. |
| [Soil depth comparison](transou-soil-depth.html) | Move the depth control to compare two representative soil profiles in one map unit. The profiles are estimates from mapped soils. |
| [Site capture and reconstruction](site-reconstruction/README.md) | Drop photos or video into a local prototype. Check surveyed marks, browse the result on a phone or in WebXR, and compare offline and hosted paths to photographic rendering. |
| [Progressive property mapping](site-reconstruction/progressive-mapping.md) | A proposal for reusing earlier visits, improving 2D and 3D imagery and choosing the next useful capture. |
| [Quest tabletop exploration](quest-tabletop.md) | What a native headset app could improve, and what to measure before choosing a renderer. |

For site capture, start the local lab described in its guide. For the interactive 42-source field study and soil study, open the HTML files in a browser from a local checkout. Keep the folder layout so both pages can read the shared stylesheet. The studies run without signing in or starting the planner.

## Related work

- [Terrain modeling](../docs/terrain-model.md), [imagery fusion](../docs/imagery-fusion.md) and [image review](../docs/intelligence.md)
- [Property atlas](../docs/property-atlas.md), [subsurface](../docs/subsurface.md) and [groundwater](../docs/groundwater.md)
- [Field AR](../docs/field-ar.md) and [spatial placement](../docs/field-ar-xr.md)
- [Field workflow comparison](../docs/csrx-review.md) and [verification notes](../docs/field-verification-2026-12-15.md)
