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

In **Fields**, choose **USGS Annual NLCD** and load two years. For vegetation, choose **NASA HLS vegetation indices** and refresh the live layer. Select **Compare** and set **Left side** to the earlier observation. The date slider controls the right side. Move **Divider** to inspect an edge or move the probe to read both values. **Single** closes the comparison.

The count below the divider uses sample centers inside the outline with observations on both dates. Moving the divider leaves the comparison area unchanged. The planner shows change only when at least half the study centers have paired values across at least four distinct pixels in both delivered maps. Several centers can share one pixel. They count toward study coverage but only once toward the four-pixel minimum. Counts measure neither surveyed acreage nor independent confirmations.

- **Land cover** reports how many paired classes changed, their share of all pairs and a leading transition from left to right. Two maps need verified years, different item IDs and the same annual release. Check a mapped forest edge on the ground before drawing conclusions about tree loss or development.
- **Greenness** reports the mean of right minus left NDVI on clear pairs from the same HLS S30 v2.0 tile. Choose the same calendar month with day numbers no more than 14 apart. Compare similar crop stages. Shadows, atmospheric effects, registration error and harvest timing can change the result. A lower index alone cannot diagnose a restoration failure or drought.

These comparisons require a common registered grid and an active session’s source records. Older prepared maps, reopened copies and HLS responses from older Workers without scene and acquisition headers support visual comparison only. The browser rejects partial or conflicting HLS identity headers. A matching grid alone cannot establish ground accuracy. Keep unregistered photos as separate visual references. The live land-cover layer and its comparison stay out of print, downloaded files and shared projects.

## Access and provenance

See [live evidence and recovery](data-foundation.md) for **Load year**, **Load history**, **Cancel** and **Retry subwatersheds**. A live layer can be usable on the map and excluded from a file. Check the exclusions beside Export data. The gridMET chart leaves incomplete months blank and shows the earlier saved summary on reopening an eligible project.

The [source inventory](../landscape/atlas-catalog.json) lists 42 products. Each has an entry in **42 sources** with coverage, use, caveats and a provider link. The Transou example has 33 prepared products, including a regional plant reference and a local embedding model. Prepared results are accepted only for the registered study geometry. They remain available if a refresh fails. A completed empty lookup differs from a failed lookup.

- **31 sources offer live queries** through the planner’s Worker. These comprise [10 vector and conservation sources](atlas-vectors.md), [eight field and satellite products](atlas-crops.md), [seven wildlife and vegetation services](atlas-life.md), and the six climate, monitoring and disturbance services below. The initial water view requests channels, wetlands and barriers when a registered site lacks saved layers. Other lookups use **Load** or **Source & access → Refresh**. Workers send a bounded study box, center or reporting region to a fixed provider. Network errors, size limits and throttling can restrict coverage.
- **Seven products rely on local exports**. Use [the import guide](atlas-import.md) for Dynamic World, OpenET, SMAP, TreeMap, GAP, eBird and StreamStats. WorldCereal also accepts a local export. Use the provider’s permitted access process. The planner does not supply provider accounts. Files are interpreted locally.
- **Two reference workflows require review**. Use the [NC Natural Heritage Program](https://www.ncnhp.org/request-information) and [USFWS IPaC](https://ipac.ecosphere.fws.gov/) for official project checks. Only the local review stage and date enter the study. Project clearances and sensitive locations stay in the official reports.
- **Two additional products** are the [NC Extension plant reference](atlas-life.md) and the AlphaEarth model below.

**Export data** saves the permitted results, geometry, date comparison, probe, available source records, proposal and analysis as JSON. Local positions are in feet east and south from the dataset’s northwest corner. The geographic study boundary provides a registration reference. **Export checks** includes user observations separately. **Save offline** packages the current study, private imports, notes and model in a self-contained HTML file. Treat these downloads as private. A public site deployment does not publish anyone’s working study.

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
