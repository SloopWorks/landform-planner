# Property atlas · interaction design

Start with a decision about a named place. The owner should be able to inspect a creek crossing, compare growing seasons or propose a planting from the same camera and probe. The first scene pairs the terrain with the two ponds and mapped channels on the Transou study. Keep a fixed scale relationship as the user follows evidence from individual field checks to basin context.

## References and design choices

- [FieldView](https://climate.com/en-ca/resources/getting-started/fieldview-201-overview/put-your-data-to-work.html) ties scouting to field and crop comparisons. A timeline and local check list should share the selected area. Separate a suggested working field from parcel and study boundaries.
- [Copernicus Browser](https://documentation.dataspace.copernicus.eu/Applications/Browser.html) compares aligned dates and layers. Use an adjustable comparison edge, consistent legends and native resolution labels on a single terrain mesh so changes in camera do not look like changes on the ground.
- [ArcGIS 3D](https://doc.arcgis.com/en/3d/workflows/visualization/explore-layers-and-scenes.htm) keeps exploratory interaction in context. The probe links the flat map, cutaway and atlas. Make provenance, coverage and distance visible at the point of use.
- [Cornell eBird](https://ebird.github.io/ebirdst/articles/status.html) separates seasonal estimates and sightings. Design a calendar of regional evidence, with a different scale for each taxon, and reserve individual pins for user-approved observations.
- [NC Extension](https://plants.ces.ncsu.edu/find_a_plant/) narrows species by site conditions. Bring the soil and shade at the probe into a reversible planting proposal. Quantify coverage and gaps without claiming animals will move or plants will survive.

## Layout

Desktop keeps a wide scene and a narrow left-aligned reading column. Portrait uses the same controls below a persistent touch map. A compact field legend and active date stay on the scene when the panel scrolls.

    [Property · study extent                         | explore]
    [Map / 3D    layers        camera      | Property atlas   ]
    [                                       | question / lens  ]
    [      Terrain + mapped evidence         | evidence at probe]
    [        probe and proposal              | compare or plan  ]
    [ active legend           date / scale  | sources & checks ]

    [Map / 3D              camera]
    [Terrain + probe             ]
    [Legend                  date]
    [Atlas · question            ]
    [Actions and details         ]

Palette follows the atlas shell with fir #173F36, channel #087394, lagoon #55D5CC, hay #F7CD70, iris #6B57A7 and paper #F8FBFA. Use the planner's serif headings and system sans labels with tabular numbers. Color and stroke distinguish mapped channels, pond connectors, modeled flow and possible obstacles. One map owns motion. Allow pause and respect reduced motion.

A directory of 42 equal options would hide the reason to combine them. Lead with field tasks, a visible observation or question, and the next inspection. Keep the full source ledger one step away with filters for scale, scope and availability. A coarse climate grid belongs in a trend or regional readout. Sensitive records, missing measurements and inferred relationships must never turn into precise local features.

## Working with a property

Open [the atlas](https://landform-planner-explorer.patjackson52.workers.dev/#atlas) for the 74.8-acre Transou study in North Carolina. For another site, outline an area in the property explorer, load its terrain and select **Property atlas** in the plan or landscape panel. Survey coverage and observation dates vary. A study can cross multiple legal parcels.

Use **Map** for the overhead view and **3D** for the same layers on the terrain mesh. Move the white probe to an area of interest. The **Layers** shortcut opens opacity and visibility controls for loaded sources. The general map’s **Layers** button controls the background, contours and plan separately. A regional series does not paint its data across the field. Check the map caption for the name of the layer still visible.

| Question | What to do | How to read it |
| --- | --- | --- |
| Where would I inspect a channel after rain? | In **Water**, turn modeled flow off to isolate mapped lines. Inspect a pond, then compare the water history and radar products. | A modeled flow path may meet a road or miss a culvert. On this study, NWI maps two ponds. JRC and the sampled OPERA previews miss small water features. Visit the site before treating either as dry ground. |
| Has this field been consistently planted? | In **Fields**, choose a block, inspect rotation history, then select **Compare** and drag the divider. **Play** cycles through the recorded dates. | The left year stays fixed. Current and earlier pixels may differ in size. Field estimates use the same crop classifications, so the agreement is not independent validation. |
| Could this soil take up a particular storm? | Choose duration and recurrence interval under **Climate**, then send the displayed depth to the soil simulator. | The transferred depth is rounded to the simulator's nearest quarter inch. Amounts outside 0.25–6 inches stay readable but cannot be transferred. Compare component and antecedent moisture assumptions. |
| When should I look for pollinators? | Choose a month in **Wildlife** and compare the regional GBIF, bee and flowering calendars. | Publishing effort differs by date, species and source. Do not add the overlapping iNaturalist and GBIF totals. Absence of reports leaves occupancy unresolved. |
| Where could I connect two stands? | Under **Planting**, draw a line, adjust spacing and compare baseline, saplings and mature crowns. Inspect the longest open run, conflicts and native plant shortlist. | Suggested lines sample several possible east–west transects. These illustrate a scenario, without predicting growth, animal movement or survival. Unknown baseline segments stay separate. |
| Which places deserve a second visit? | In **AI change**, select **Find peak**, inspect the dated classes and match a reference spot. **Find match** searches at least 50 m away. | A high change score can reflect management, seasonality or a different input observation. Similarity alone does not identify vegetation or soil. |

## Compare two dates

In **Fields → Source**, choose **Study imagery** to inspect [loaded aerial and satellite views](imagery-phase-2/timeline.md). This option appears in a live study with eligible dated images. Check the label for a UTC satellite day, a mapped flight day, a tile record or a program interval. The latter two can leave the exposure day unknown. For mapped classes, load two years from **USGS Annual NLCD**. In the [local preview](project-service.md#imagery-routes-and-access), load or refresh **NASA HLS vegetation indices** for a greenness change estimate from verified native samples. The hosted beta provides visual references only. Use non-sensitive areas for evaluation.

1. With two frames available, select **Compare**. Set **Left side** to the earlier view and **Right side** to the later one. **Play** advances the right side. **Single** keeps the right frame.
2. Pan or zoom the shared map. Move **Divider** to inspect a join. Tap a point or choose **Inspect map center** to read both sides. In **Study imagery**, use [**Footprints** and **Quality**](layer-legends.md) to check coverage. Zoom enlarges the loaded comparison. Use [**Imagery choices**](imagery-phase-2/controls.md) for finer detail or another lookup.
3. For a smaller **Comparison area**, choose **Around probe**, adjust **Side length** and check the dashed square clipped to the study. **Use this area** fixes the selection. Moving the probe or divider leaves it in place. If it misses all sample centers, enlarge it or move the probe and apply again. **Study outline** resets the area. The study boundary and full-study charts stay unchanged.

### Which observations count

For coverage, count all grid centers in the applied area, including those with missing values. In **Study imagery**, each side reports the share with valid imagery. **Both** counts centers with valid imagery on both dates, regardless of divider position or opacity. These are display samples. Lighting, season and alignment can change how the field looks. Check a fixed landmark. **Unregistered archive photos** opens separate references. **Original overview** exits the imagery comparison.

**Land cover** reports how many display centers have a class on both maps. Check for verified years, different assets and the same release. Resized annual maps can repeat a source pixel. Use the divider for visual inspection. The planner withholds class change counts, percentages and transitions. Each year's chart describes that year's classified samples.

**Greenness** averages right minus left NDVI over distinct native 30 m pixels valid on both dates. At least half the selected centers must have valid pairs across four or more distinct common pixels. Repeated samples count toward coverage. Each distinct pixel contributes only once to the result. For example, four centers in a small square can sample one pixel. That gives 100% paired coverage and too little evidence to measure change.

Use different days on the same verified HLS S30 v2.0 tile and grid, in the same calendar month, with day numbers at most 14 apart. At the probe, check the mask and the available [NDVI, NDMI and MNDWI readings](imagery-phase-2/indices.md). Only NDVI contributes to the change estimate.

For each verified HLS date, the charts take the median greenness (NDVI), moisture signal (NDMI) and water index (MNDWI) over distinct usable native pixels across the study. **Valid greenness samples** counts the percentage of study centers with valid NDVI. A water flag excludes both vegetation indices and can leave MNDWI available. This signal cannot establish water depth.

The planner explains when it can offer only visual comparison. Older prepared maps, reopened copies and resized HLS references lack the live registration needed for measurement. Counts cannot establish acreage or independent ground observations. Check crop stage, harvest timing, shadows and mapped edges in the field.

## Access and provenance

See [live evidence and recovery](data-foundation.md) for **Load year**, **Load history**, **Cancel** and **Retry subwatersheds**. Check the exclusions beside **Export data**. Temporary imagery, its comparison area and live NLCD, HLS and OPERA layers stay out of print, downloads, projects and AI. [Packaged examples and the original overview](data-foundation.md#retention-and-recovery) have separate permissions. The gridMET chart leaves incomplete months blank and shows the earlier saved summary on reopening an eligible project.

The [source inventory](../landscape/atlas-catalog.json) lists 42 products. Each has an entry in **42 sources** with coverage, use, caveats and a provider link. The Transou example has 33 prepared products, including a regional plant reference and a local embedding model. Prepared results are accepted only for the registered study geometry. They remain available if a refresh fails. A completed empty lookup differs from a failed lookup.

- **31 sources offer live queries** through the planner’s Worker. These comprise [10 vector and conservation sources](atlas-vectors.md), [eight field and satellite products](atlas-crops.md), [seven wildlife and vegetation services](atlas-life.md), and the six climate, monitoring and disturbance services below. The initial water view requests channels, wetlands and barriers when a registered site lacks saved layers. Other lookups use **Load** or **Source & access → Refresh**. Workers send a bounded study box, center or reporting region to a fixed provider. Network errors, size limits and throttling can restrict coverage.
- **Seven products rely on local exports**. Use [the import guide](atlas-import.md) for Dynamic World, OpenET, SMAP, TreeMap, GAP, eBird and StreamStats. WorldCereal also accepts a local export. Use the provider’s permitted access process. The planner does not supply provider accounts. Files are interpreted locally.
- **Two reference workflows require review**. Use the [NC Natural Heritage Program](https://www.ncnhp.org/request-information) and [USFWS IPaC](https://ipac.ecosphere.fws.gov/) for official project checks. Only the local review stage and date enter the study. Project clearances and sensitive locations stay in the official reports.
- **Two additional products** are the [NC Extension plant reference](atlas-life.md) and the AlphaEarth model below.

**Export data** saves geometry, the probe and permitted results, including eligible comparisons, source records, proposals and analysis, as JSON. Local positions are in feet east and south from the dataset’s northwest corner. The geographic study boundary provides a registration reference. **Export checks** includes user observations separately. **Save offline** packages the current study, private imports, notes and model in a self-contained HTML file. Treat these downloads as private. A public site deployment does not publish anyone’s working study.

### Climate, monitoring and disturbance

| Product | Sampling rule | Interpretation |
| --- | --- | --- |
| [NOAA Atlas 14 PFDS](https://hdsc.nws.noaa.gov/pfds/) | Partial duration series at the study center. Read 1, 6 and 24 hour depths for ten recurrence intervals. | Depths are in inches with the published 90% confidence interval. Storms are scenarios. Local standards and site investigations govern engineering design. |
| [PRISM Climate Group, Oregon State University](https://prism.oregonstate.edu/normals/) | Center cell, 800 m, monthly and annual 1991–2020 normals. | Expected climatic conditions across the reference period. |
| [gridMET](https://www.climatologylab.org/gridmet.html) | 2025 daily precipitation at the closest roughly 4 km grid center. Convert tenths of millimeters to inches, sum by month and retain daily peaks. | Missing days suppress affected months. Comparisons with PRISM also reflect resolution and methods. |
| [NC State ECONet](https://econet.climate.ncsu.edu/about/) | Nearest reporting station within 110 km on the [daily summary](https://econet.climate.ncsu.edu/products/econet-daily-summary/). | Soil moisture at 20 cm and temperature at 10 cm describe that station. The example station is 57 km from the study. |
| [Water Quality Portal](https://www.waterqualitydata.us/) | Search WQX 3 monitoring locations, then keep those within about 5 km. | Station types, identifiers and distances help locate records. No pollution source or water quality grade is inferred. |
| [Monitoring Trends in Burn Severity](https://www.mtbs.gov/) | Retrieve large fire perimeters intersecting a 20 km box. | Report acres for the entire event. A zero count cannot exclude a small or recent fire. |

Refresh this example with `node scripts/atlas-climate-refresh.mjs`. This command uses curl and the same parsers as the Worker. The station coordinate list is the December 2026 public network snapshot. The 2025 gridMET daily index and the PRISM normals period are pinned so that a comparison stays interpretable across releases.

### Annual satellite models and review

The AlphaEarth Foundations Satellite Embedding dataset is produced by Google and Google DeepMind. [Source and format](https://developers.google.com/earth-engine/guides/aef_on_gcs_readme) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Landform clips and repacks the original 10 m annual vectors. A normalized cosine comparison over 64 channels gives either distance from the first year or similarity to a reference in the latest year. The map samples at approximately 10 m in the local study frame. Blank cells indicate missing measurements. Neither the imagery nor the terrain elevations are synthetically upscaled.

To prepare another property, use **AI change → Source & access** for a command containing the study bounds. Download the [helper](../scripts/atlas-embeddings.py) and Google’s [GeoParquet index](https://storage.googleapis.com/alphaearth_foundations/satellite_embedding/v1/annual/aef_index.parquet). Run in a directory with Python 3 and the GDAL command-line tools, including a Parquet-enabled `ogrinfo` with JSON feature output and Int8 raster support. The following recreates the example’s padded window.

```sh
python3 atlas-embeddings.py study.json --index aef_index.parquet --bbox -80.36434 36.16594 -80.35736 36.17054 --years 2017 2021 2025
```

The script reads the matching windows from Google Cloud Storage. Supply two to four aligned years and a single-tile extent up to 20,000 native cells. A study spanning tile edges may require a smaller outline. Alternatively supply explicit `YEAR=path.tif` arguments in place of `--index` and `--years`. Choose **Load locally** to ingest the JSON in the browser. For the bundled example, selecting `assets/atlas-embeddings.js` as the output path produces the deferred browser asset.

[Online image review](intelligence.md) is optional. A new image preview can include reviewed, dated summaries from up to seven public products. No free-form notes, imported layers or precise wildlife records enter these summaries. Sending an image still uses the local companion and requires explicit confirmation. The public site stores no model credentials. Model suggestions and plans stay separate from observed data.
