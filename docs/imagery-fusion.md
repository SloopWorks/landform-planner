# Reading a model-assisted cover map

Start with the whole study for context. To inspect a small feature such as a driveway meeting a field, move the probe there and prepare a focused image. Check the reported source and pixel spacing before interpreting a boundary. A finer image may reveal a driveway edge, while the underlying elevation grid may still miss a ditch alongside it.

## Which pixels are available?

| Study | Imagery used for analysis | Limits |
| --- | --- | --- |
| Bundled Transou study | [NC OneMap four-band imagery](https://services.nconemap.gov/secure/rest/services/Imagery/Orthoimagery_20242027_analysis/ImageServer/info/iteminfo) from 28 February 2026, credited to NC CGIA and the NC 911 Board | About 1.96 ft per pixel across the study. A 512 ft square at the probe can reach 0.5 ft per pixel. The embedded fallback samples roughly every 5.24 ft. |
| Live North Carolina study, within interior coverage | [NC OneMap analysis](https://services.nconemap.gov/secure/rest/services/Imagery/Orthoimagery_20242027_analysis/ImageServer/info/iteminfo), where available | Checks an area up to 12,000 ft across in UTM 17N or 18N. A focused image can reach 0.5 ft per pixel. A failed lookup keeps the registered live provider. |
| Live U.S. study with NAIP coverage | [USDA NAIP via The National Map](https://www.usgs.gov/national-map-supporting-themes) | The planner requests a sharper window when the same source and date support it. Coverage and spacing vary. |
| Live satellite study | [Copernicus Sentinel-2](https://documentation.dataspace.copernicus.eu/Data/SentinelMissions/Sentinel2.html) true color with the planner's cloud and gap mask | The source RGB grid has 10 m spacing. Narrow tracks, individual roofs and small drains may occupy part of one pixel. |

The NC provider advises using its four-band product for raster analysis because processing changes pixel values in the [display imagery](https://services.nconemap.gov/secure/rest/services/Imagery/Orthoimagery_Latest/ImageServer/info/iteminfo). The planner requests a north-up GeoTIFF with the two [recorded source IDs](../assets/credits.json) in EPSG:6543. It checks the projected extent, dimensions and band count before using the response. The request allows up to 15 seconds and 5 MiB. If the request fails, the planner crops the embedded four-band image to the same window. The bundled example uses those embedded bands directly.

The live North Carolina lookup uses the projected window and up to 12 primary source IDs. It requires matching dates, sample scale, CRS, extent and coverage. The imagery and date can differ from the base map. Select **Analysis image** to see the matching source pixels on the terrain. Credit per [NC OneMap terms](https://www.nconemap.gov/pages/terms) goes to NC OneMap (2019), North Carolina Department of Information Technology, Enterprise Data Office, Center for Geographic Information and Analysis, and the NC 911 Board.

For the contiguous United States, the planner can also request [USDA FPAC imagery](https://apps.geo.fpac.usda.gov/geo-imagery/rest/services/naip/conus_naip/ImageServer) if The National Map is slow or fails. Both services share an eight-second overview budget. A prompt no-coverage response from The National Map skips the second request. Each FPAC scene requires a date that matches its quarter-quad identifier. Detail requests keep the winning provider and source IDs. A confirmed 30 cm product can still yield a coarser overview, depending on study size. See [USDA NAIP metadata](https://catalog.data.gov/dataset/national-agriculture-imagery-program-naip-imagery) for acquisition context.

Preparing a live image reuses the map's registered imagery providers. If detail is unavailable, the planner crops the existing overview. Source samples stay at or below 1,024 pixels per side. A focused window can cover the whole study if the original imagery is already coarse. A higher pixel count alone cannot improve positional accuracy, recover missing ground measurements or bring an old acquisition up to date.

## What leaves the browser?

Preparing an image can request the selected window from an imagery provider. For Transou, NC OneMap receives the projected bounds of the requested window. Preparing the image does not start a model request.

The review package contains a newly encoded north-up JPEG and a numbered grid of up to 12 × 12 cells. The planner masks pixels outside the study and gaps in the image before encoding. Numbers run eastward from the northwest and continue on the next row south. Missing centers keep their places in the sequence but have no number in the image or data. Small images may be enlarged for legibility. The analysis grid retains its original spacing.

Each included center can have canopy height, a relative vegetation index, historical cover, mapped surface features, terrain measurements and selected soil and geology attributes. Missing measurements remain unavailable. The package omits the street address, geographic coordinates, user notes and drawn polygons. The photograph and associated evidence may still identify the place. Review the image and data before authorizing a model call. Treat exported jobs and results as location-sensitive files.

## How suggestions reach the map

The online model can suggest a broad class at a representative center and flag places for a field visit. The six classes are woody canopy, grass or other herbaceous cover, cultivated land, built surfaces, bare ground and open water. An omitted center means the online model supplied no label there.

1. The browser checks each suggested center against the original unmarked pixels and any overlapping surface labels. A small disk around the center supplies examples only when at least half its pixels pass the visibility, color and label checks. A conflicting drawn surface or an explicit unverified patch blocks that example.
2. The browser combines accepted examples with interiors of mapped roof, water and parking polygons, photo traces and user-labeled surfaces. Each class supplies at most 320 pixels. At least two classes need twelve samples each, and the fit must include model examples. Otherwise the review can still provide field checks without a cover map.
3. A seeded, 25-tree random forest evaluates each observed pixel. It uses RGB, contrast at two scales, canopy height when complete and near infrared plus the relative vegetation index for four-band imagery. The model can suggest cover between numbered centers, including cells the online model skipped. A class needs at least 19 votes and support from similar training colors. Unknown or conflicting user markings stay blank.
4. Blank areas can indicate missing imagery, an unsupported color or disagreement. Vote share measures agreement among the local trees. It provides no independent accuracy estimate. Shadows can resemble water, dormant crops can resemble bare ground, and roofs can resemble paving. Check surface type, condition and runoff connections on site. Model suggestions leave survey elevations, soil and geology records, drainage calculations and planning constraints unchanged.

The numbered overlay draws on [Set-of-Mark prompting](https://arxiv.org/abs/2310.11441). The separation of sparse labels and finer source imagery draws on [research on land-cover mapping across resolutions](https://arxiv.org/abs/2101.01154). The planner uses a regular grid and a local classifier. The cited studies do not establish accuracy for this workflow.
