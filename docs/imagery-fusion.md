# Reading a model-assisted cover map

Start with the whole study for context. To inspect a small feature such as a driveway meeting a field, move the probe there and prepare a focused image. Check the reported source and pixel spacing before interpreting a boundary. A finer image may reveal a driveway edge, while the underlying elevation grid may still miss a ditch alongside it.

## What changes when you zoom?

The 2D map and 3D terrain can display a registered window up to 2,048 pixels across. Up to four adjacent reads, each at most 1,024 pixels per side, share the same edges. The viewer can start with the overview, then refine as you zoom or move. Sampling in the badge describes the displayed grid. An image can have small pixels and still have blurred detail or a large positional error.

- **Public example.** The 4,000 × 2,400 ft study has a 1,500 × 900 overview and a [2026 NC OneMap pyramid](../assets/credits.json) at 2, 1 and 0.5 ft per pixel. The exact flight day is unknown. For a missing tile the browser crops the matching quadrant from the next coarser level, then falls back to the overview. **Mixed detail** means some patches have coarser sampling.
- **Live US study.** The initial NAIP lookup uses [The National Map](https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPPlus/ImageServer). The browser can check finer intersections at that same destination. A reviewed lookup can add [USDA FPAC](https://apps.geo.fpac.usda.gov/geo-imagery/rest/services/naip/conus_naip/ImageServer) or an eligible local edition. If the initial service fails, the browser waits for that decision. Check a stable feature on each side of a seam. A verified crop grid cannot detect every displacement of objects in a photograph.
- **Live satellite study.** The [Sentinel-2 search](imagery-phase-2/sentinel.md) checks up to 12 distinct scenes. The first useful view can appear before the search finishes. A later clear observation can replace an earlier one even after the area is covered. Time, transfer, retention and request limits can stop the search sooner. A composite can show different dates on either side of a crop change, flood or new building.
- **Quest.** [Compare the two demo textures](https://landform-planner-explorer.patjackson52.workers.dev/docs/quest-previews/compare.html) at a fixed camera position. The offline example uses a 4,000 × 2,400 mosaic from the 1 ft level. It costs about 37 MiB for the decoded RGBA image plus GPU storage. A shared property carries a bounded JPEG. The [optional project refinement](workspace.md) only accepts an opaque, correctly registered improvement over the complete frame. A JPEG by itself cannot retain a satellite transparency mask. Use the live source for coverage checks.
- **Analysis.** The registered analysis crop, user labels and terrain stay separate from display fallback pixels. Model-assisted interpretation continues to use the workflow below. No synthetic imagery is included in the viewer, saved project or terrain.

## Inspect a single day

On a live study turn on **Layers → Aerial imagery** and open **Imagery choices**. **Acquisition** filters the loaded observations before ranking. Tap the map or choose **Inspect map center**. A Sentinel-2 day is a UTC day. Adjacent tiles can supply different portions of it. Aerial dates need an explicit flight record or mapped exposure. A nominal tile date, year or campaign interval cannot establish a local day.

**Finest detail** and **Most recent clear view** can select different observations. Exact date evidence and classified clarity matter for recency. An aerial image can lack a cloud assessment. **Why this image?** explains alternatives and search limits. **Best available coverage** removes the date filter and keeps the priority. **Original overview** restores the original view. See the [ranking order](imagery-phase-2/selection.md) and [timeline and swipe](imagery-phase-2/timeline.md).

The [Sentinel classification](https://sentiwiki.copernicus.eu/web/s2-processing) uses a 20 m grid alongside 10 m true color. The browser keeps only vegetation, non-vegetated ground and water. Unsupported values, defects, shadows, clouds, cirrus and snow leave gaps. Residual haze and classification errors are possible. A display color cannot supply a reflectance measurement. For calibrated bands and conditions on change, see [HLS in Property atlas](imagery-phase-2/indices.md).

An exact day keeps real gaps in Map and 3D, including when zoomed. A missing fine tile can fall back only to visible pixels from eligible observations. Temporary images, the local comparison area and per-pixel records expire with the live study. Print, saved studies, model preparation and project imagery keep the original eligible inputs. Saved overview percentages cannot reconstruct the pixel masks.

## Where AI could help next

For a blurred driveway or field edge, first look for a more recent, better resolved orthophoto or an owner-supplied georeferenced drone mosaic. Verify license, acquisition, footprint, alignment against stable landmarks, and visibility. Keep separate dates available for inspection. A model could prioritize which confusing areas need another image or a visit.

Where several clear satellite passes exist, a candidate experiment is multi-image super-resolution. Subpixel shifts between aligned acquisitions may preserve information that a single crop lacks. Start with small stable areas, reject changes and cloud shadows, and keep a per-pixel source and uncertainty mask. Compare interpolation, registered image stacks and learned reconstruction against independent high-resolution references, following the [MuS2 benchmark](https://arxiv.org/abs/2210.02745) and [OpenSR evaluation tools](https://github.com/ESAOpenSR/opensr-test). Measure alignment, edge displacement and invented or missing paths, buildings and water boundaries. Include seasonal and geographic holdouts.

Any future reconstruction belongs in an optional **Estimated image** comparison with the original one action away. Exclude it from measured elevations, drainage, soil and permeability models, automatic training labels and field placement. For an area with no supporting observations, retain the gap. This experiment is unimplemented. Automatic paid inference would also need a cost limit and location-sharing consent.

## Which pixels are available?

| Study | Imagery used for analysis | Limits |
| --- | --- | --- |
| Bundled Transou study | Embedded [NC OneMap four-band imagery](https://services.nconemap.gov/secure/rest/services/Imagery/Orthoimagery_20242027_analysis/ImageServer/info/iteminfo) from 2026, credited to NC CGIA and the NC 911 Board | The 384 × 309 crop samples about every 5.24 ft. A focused review uses its original pixel edges. Flight day unknown. |
| Live North Carolina study | A separate [NC OneMap four-band lookup](imagery-phase-2/nc-analysis.md) for local screening only | One compatible tile-date group across the area. The probe reports year, red, near infrared and uncalibrated relative greenness. Excluded from AI review and saved files. |
| Live US study with NAIP coverage | Original [USDA NAIP](https://www.usgs.gov/national-map-supporting-themes) overview or checked matching detail | A sharper original crop requires matching source records, date evidence and native sampling. Coverage varies. |
| Live satellite study | Original [Copernicus Sentinel-2](https://documentation.dataspace.copernicus.eu/Data/SentinelMissions/Sentinel2.html) true color with the cloud and gap mask | Narrow tracks, roofs and drains may occupy part of a pixel. Clear areas can have different dates. |

NC OneMap recommends the analytical product because the [display imagery](https://services.nconemap.gov/secure/rest/services/Imagery/Orthoimagery_Latest/ImageServer/info/iteminfo) has processed colors. On an eligible live study use **Review lookup → NC OneMap · 2024–27 four-band → Search NC OneMap**. The planner checks a projected window up to 12,000 ft across, up to 12 primary records and a four-band north-up grid. A 15-second limit covers both reads, with a 5 MiB limit on the image. The source has half-foot sampling. The delivered spacing depends on the extent. Unsupported areas stay blank. Credit under [NC OneMap terms](https://www.nconemap.gov/pages/terms) goes to NC OneMap (2019), North Carolina Department of Information Technology, Enterprise Data Office, Center for Geographic Information and Analysis, and the NC 911 Board.

## What leaves the browser?

Preparing a model review on Transou uses embedded bands locally. On an eligible live study it can request up to 1,024 samples per side from the original imagery provider. The projected window can identify a property. When detail is unavailable the planner may crop a still-authorized overview. Access refusal or study replacement cancels preparation. Selecting a temporary photograph never chooses the model input. Preparing the image does not start a model request.

The review package contains a newly encoded north-up JPEG and a numbered grid of up to 12 × 12 cells. The planner masks pixels outside the study and gaps in the image before encoding. Numbers run eastward from the northwest and continue on the next row south. Missing centers keep their places in the sequence but have no number in the image or data. Small images may be enlarged for legibility. The analysis grid retains its original spacing.

Each included center can have canopy height, a relative vegetation index, historical cover, mapped surface features, terrain measurements and selected soil and geology attributes. Missing measurements remain unavailable. The package omits the street address, geographic coordinates, user notes and drawn polygons. The photograph and associated evidence may still identify the place. Review the image and data before authorizing a model call. Treat exported jobs and results as location-sensitive files.

## How suggestions reach the map

The online model can suggest a broad class at a representative center and flag places for a field visit. The six classes are woody canopy, grass or other herbaceous cover, cultivated land, built surfaces, bare ground and open water. An omitted center means the online model supplied no label there.

1. The browser checks each suggested center against the original unmarked pixels and any overlapping surface labels. A small disk around the center supplies examples only when at least half its pixels pass the visibility, color and label checks. A conflicting drawn surface or an explicit unverified patch blocks that example.
2. The browser combines accepted examples with interiors of mapped roof, water and parking polygons, photo traces and user-labeled surfaces. Each class supplies at most 320 pixels. At least two classes need twelve samples each, and the fit must include model examples. Otherwise the review can still provide field checks without a cover map.
3. A seeded, 25-tree random forest evaluates each observed pixel. It uses RGB, contrast at two scales, canopy height when complete and near infrared plus the relative vegetation index for four-band imagery. The model can suggest cover between numbered centers, including cells the online model skipped. A class needs at least 19 votes and support from similar training colors. Unknown or conflicting user markings stay blank.
4. Blank areas can indicate missing imagery, an unsupported color or disagreement. Vote share measures agreement among the local trees. It provides no independent accuracy estimate. Shadows can resemble water, dormant crops can resemble bare ground, and roofs can resemble paving. Check surface type, condition and runoff connections on site. Model suggestions leave survey elevations, soil and geology records, drainage calculations and planning constraints unchanged.

The numbered overlay draws on [Set-of-Mark prompting](https://arxiv.org/abs/2310.11441). The separation of sparse labels and finer source imagery draws on [research on land-cover mapping across resolutions](https://arxiv.org/abs/2101.01154). The planner uses a regular grid and a local classifier. The cited studies do not establish accuracy for this workflow.
