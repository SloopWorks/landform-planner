# Public source reviews

## Imagery and delivery review · December 29, 2026

The [area assessment](imagery-jurisdictions.csv) records a finding and next check for each of the 56 directories. The [delivery decisions](imagery-deliveries.csv) cover 78 routes. The 263 source and rights pairs preserve all 220 WI-637 keys. Some routes share source photography. Status, cost, coverage and license apply only to the named release and route. See [how to read the evidence](../../../docs/imagery-phase-2/sources.md).

The [WorldCover 2021 RGBNIR median](https://doi.org/10.71570/79k4-x482) is a separate derived product from the WorldCover class map. Match the [Terrascope WMS layer](https://docs.terrascope.be/Developers/WebServices/OGC/WMTSv2.html) to `worldcover-reference`. The `Print` exception is limited to a credited finished map. Review the [file and delivery conditions](../../../docs/imagery-phase-2/sources.md#worldcover-reference-map) before reuse.

This update used publisher documentation and public catalog metadata. The application checks used isolated transports, synthetic data and the published example. They do not prove live coverage, current availability or field accuracy. The dated reviews below refer to their original revisions.

## December 28, 2026

## Regional imagery follow-up

The [MassGIS 2025 release](https://www.mass.gov/info-details/massgis-data-2025-aerial-imagery) and [reuse guidance](https://www.mass.gov/info-details/massgis-frequently-asked-questions) add one research record, bringing the catalog to 220 matching source and rights rows. The file grant covers the published imagery. Hosted cache and quota terms remain separate. We also checked [NC pixel spacing and positional error](https://services.nconemap.gov/secure/rest/services/Imagery/Orthoimagery_Latest/ImageServer) and [Sentinel scene classes](https://sentiwiki.copernicus.eu/web/s2-processing). See the [delivery matrix](../../../docs/geography-sources.md). The link counts and earlier independent reviews below describe their respective snapshots.

[Catalog and maintenance guide](README.md) · [Source rows](sources.csv) · [Jurisdiction directory](jurisdictions.csv)

## Scope and method

The review covers widely applicable US and global products and selected regional examples. It is a maintained selection, not an exhaustive census of every local portal. Separate research passes covered earth observations, agriculture and ecology, weather and pollution, and geographic, historic, utility, park and water records. A land steward reviewed scale and interpretation. A second researcher checked selected access and licensing claims against primary publishers.

A record needed a public no-charge route to a specific dataset, archive, service, map or discovery catalog. For a mixed archive only the free subset qualifies. Paid-only downloads, professional or institutional sign-ins, restricted infrastructure systems, commercial trials and datasets requiring discretionary approval were outside the selection. Registration, a no-cost key, a limited public viewer and reuse restrictions remain visible in the [catalog](sources.csv). No accounts were opened or agreements accepted. No subscribed, gated or production app access was tested.

The research used publisher documentation, release pages, license statements and catalog metadata. Some checks relied on indexed publisher material when direct retrieval failed. The URL and optional reference on each row document where to recheck it. These are source-level checks. The underlying assets can have different permissions, dates, providers or accuracy.

## Link results before the licensing review

Before changes to attribution and rights references, direct HTTP reads, including retries and replacements, covered **404 distinct catalog and directory links**. Of those, 377 returned HTTP 200, including all 56 jurisdiction links and 204 of 219 primary source links. This includes the 17 additional links checked in the [Field Mapper review](field-mapper.md). A reply can be a JavaScript shell, a redirect or a document. It does not verify a download, license, field or site's coverage.

| Result requiring further inspection | Record IDs |
| --- | --- |
| Primary URL rejected automated requests (HTTP 403 or 406) | `railroad-maps`, `sanborn`, `openhistoricalmap`, `noaa-response-imagery`, `natural-earth`, `nrcs-snotel`, `nrcs-scan`, `nrcs-statsgo2`, `nrcs-gssurgo`, `nrcs-lab`, `nrcs-ssurgo`, `fcc-broadband`, `osm-power-2016`, `ebird-gbif`, `inat-gbif` |
| Supporting URL rejected automated requests (HTTP 403 or 406) | `usgs-3dep-contours`, `nz-lidar`, `worldpop`, `old-maps`, `openhistoricalmap`, `natural-earth`, `nrcs-snotel`, `nrcs-scan`, `nrcs-gssurgo`, `nrcs-lab`, `gbif-occurrences` |
| Supporting URL timed out | `opera-water`. The [Earthdata collection](https://search.earthdata.nasa.gov/search/granules?p=C2949811996-POCLOUD) opened. [PO.DAAC metadata](https://podaac.jpl.nasa.gov/dataset/OPERA_L3_DSWX-S1_V1) was available through indexed primary material. |

For the blocked group, alternate evidence included [NRCS inventory metadata](https://catalog.data.gov/dataset/soil-survey-geographic-database-ssurgo), [Library of Congress download instructions](https://guides.loc.gov/fire-insurance-maps/sanborn-downloading), [FCC guidance](https://help.bdc.fcc.gov/hc/en-us/articles/10467446103579-How-to-Use-the-FCC-s-National-Broadband-Map) and the GBIF dataset registry. Recheck access in an ordinary browser before adopting a route. Do not treat a rejected request as evidence of a fee, and do not bypass access controls.

## Repeatable sample checks

These are observations from public endpoints on the review date. Use the links to repeat the tests. Counts can change with revisions. An unchanged count is not a correctness requirement.

| Check | What returned | Why it matters |
| --- | --- | --- |
| NPS trail [metadata](https://mapservices.nps.gov/arcgis/rest/services/NationalDatasets/NPS_Public_Trails/FeatureServer?f=json), [all records](https://mapservices.nps.gov/arcgis/rest/services/NationalDatasets/NPS_Public_Trails/FeatureServer/0/query?where=1%3D1&returnCountOnly=true&f=json) and [empty control](https://mapservices.nps.gov/arcgis/rest/services/NationalDatasets/NPS_Public_Trails/FeatureServer/0/query?where=1%3D0&returnCountOnly=true&f=json) | Layer 0 returned 11,377 records by count, a service limit of 2,000, and a valid zero for the false condition. | Paginate actual features. Keep an empty response distinct from an error. A record is a segment or feature, not a distinct hiking trail. |
| USGS 1 m terrain [first national result](https://tnmaccess.nationalmap.gov/api/v1/products?datasets=Digital%20Elevation%20Model%20%28DEM%29%201%20meter&max=1) and [broad regional box](https://tnmaccess.nationalmap.gov/api/v1/products?datasets=Digital%20Elevation%20Model%20%28DEM%29%201%20meter&bbox=-81%2C36%2C-80%2C37&max=5) | National total 128,948, first item filtered out for a missing download URL. Regional total 160, five items returned. | Check messages, pages, tile footprints and masks. An empty page alone says little about coverage. |
| [Census 2025 state ZIP](https://www2.census.gov/geo/tiger/TIGER2025/STATE/tl_2025_us_state.zip) and [EPA 2023 county AQI ZIP](https://aqs.epa.gov/aqsweb/airdata/annual_aqi_by_county_2023.zip) | Both passed ZIP integrity checks. Census included shape, attribute, index and projection files. EPA contained 993 data rows and a Days with AQI column. | Use county geography and matching identifiers for a county join. Coverage varies by number of monitored days. |
| [NOAA GHCN daily inventory](https://www.ncei.noaa.gov/pub/data/ghcn/daily/ghcnd-inventory.txt) | 40,822 TMIN and 40,932 TMAX station-element rows. | Filter inventory by variable and years, then inspect gaps and quality flags. These are not counts of stations reporting today. |
| geoBoundaries gbOpen ADM1 for the [US](https://www.geoboundaries.org/api/current/gbOpen/USA/ADM1/) and [New Zealand](https://www.geoboundaries.org/api/current/gbOpen/NZL/ADM1/) | Metadata identified 56 units and public domain for 2018 US boundaries, 17 units and CC BY 4.0 for 2017 New Zealand boundaries. | One API can deliver different vintages and licenses. Keep per-item attribution. |
| [New York City tree census](https://data.cityofnewyork.us/resource/uvpi-gqnh.json?$select=count%28*%29), [USGS Water Data collections](https://api.waterdata.usgs.gov/ogcapi/v0/collections?f=json) and [GBIF aggregate query](https://api.gbif.org/v1/occurrence/search?country=US&year=2024&limit=0) | 683,788 census rows, distinct daily and continuous services, and a GBIF count with no occurrence details returned. | Row counts include records with different status. Explore aggregate coverage first, especially for sensitive species. |

## Recheck queue

- The [Cooperative National Geologic Map](https://ngmdb.usgs.gov/nationalgeology/) returned a 503 server maintenance notice. The [Global Human Settlement Layer](https://human-settlement.emergency.copernicus.eu/download.php) redirected to a temporary outage notice despite HTTP 200. The [USA National Phenology Network portal](https://data.usanpn.org/observations/) also returned 503 during the ecology review. These leads are excluded from the source count. Recheck on the next pass.
- [SoilGrids](https://isric.org/explore/soilgrids) stays in scope through downloadable products. Do not assume the paused REST API is operational. [USGS archive photographs](https://www.usgs.gov/centers/eros/science/usgs-eros-archive-aerial-photography-aerial-photo-single-frames) qualify only where a free scan already exists.
- Use the [NPS Lands release](https://irma.nps.gov/DataStore/Reference/Profile/2321443) for administrative boundaries. The release identifies public-domain data. [Recreation.gov bulk files](https://ridb.recreation.gov/download) are subject to the [access agreement](https://ridb.recreation.gov/access-agreement-ridb). A free path does not resolve every use case.

## Independent review of the original 209 records

Separate read-only Codex sessions reviewed the catalog against the public access, topic, evidence and maintenance requirements on December 28, 2026.

- `adversarial_reviewer` returned FIX-FIRST on the Daymet single-pixel date range. The record now distinguishes [single-pixel data from 1980](https://daymet.ornl.gov/overview) from earlier Puerto Rico grids and identifies the [linked archive ending in 2021](https://daac.ornl.gov/cgi-bin/dsviewer.pl?ds_id=1840). Recheck returned SHIP.
- `simplification_reviewer` returned SHIP-AFTER-TWEAKS. The explorations index now identifies the older interactive study by size, and the guide uses two filters instead of a separately maintained subset count. The reviewer confirmed both changes. Round one also reconfirmed the final text.
- Before the Field Mapper additions, both reviewed candidate `2059a7680316358f35617da0e2ceea83e2f14f0abba6d21957a5f0d52d67dbcd` against base `f61e9e0f56e8dd29afd9028a4c617e9cc7da667a`. The identifier is the SHA-256 of the `shasum -a 256` output for the root README, explorations README, then this directory's README.md, check.py, jurisdictions.csv, review.md and sources.csv in that order, using repository-relative paths. The original digest excluded the review receipt. It describes the earlier snapshot only.
- Offline validation passed. Temporary copies exercised duplicate keys and URLs, missing areas and topics, extra and missing fields, date and access errors, spreadsheet formulas, invalid link schemes and the six-month reminder. The review covered the research files only. Individual licenses, credentials, provider uptime and integration readiness still require verification at the time of use.

## Field Mapper follow-up review

On December 28, 2026 a separate Codex explorer checked [Field Mapper](field-mapper.md) and a land steward reviewed the regional parcel examples. Two independent read-only sessions reviewed the additions.

- `adversarial_reviewer` returned SHIP. We clarified that Field Mapper geocodes first and a separate county search can use an existing county code. The reviewer reconfirmed SHIP.
- `simplification_reviewer` returned SHIP-AFTER-TWEAKS. The guide now gives separate filters for the five services, the four regional examples and the county-code list. Both reviewers confirmed the final text with no outstanding findings.
- Both checked candidate `ea0ae92c8774a4c951014d4d8c593d2815bb0b2babfb462c33d2a9beb25ba5dd` against the same branch base as above. Hash the output of `shasum -a 256` with SHA-256, using repository-relative paths for this directory's README.md, field-mapper.md, jurisdictions.csv, review.md, sources.csv and check.py in that order. Exclude this section and its preceding blank line from review.md.
- The original 209 records were unchanged. The executor checked the 17 additional URLs, verified workbook rows against the CSVs and ran the catalog validator. The public code identifies services and import mechanisms. It cannot establish which layers organizations uploaded or whether those files are reusable.

## Licensing and product research

The [rights table](rights.csv) screens each catalog ID for internal retention, commercial use and distribution. Read [how to interpret the decisions](rights.md). Separate researchers covered agriculture and ecology, terrain and imagery, weather and water, and geographic and historical records and utilities. They reviewed publisher terms, distribution metadata, licenses and agency guidance. Some rows rely on the agency default for identifiable original works. No full set of delivery agreements, service response headers or asset licenses was tested. The earlier link-success counts do not cover this expanded link inventory.

The [workflow proposals](layer-ideas.md) draw on separate land management, product and imagery reviews. They describe possible pilots and acceptance tests. They carry no deployment approval or evidence of field performance.

## Independent licensing and workflow review

On December 28, 2026 separate read-only Codex sessions examined the licensing and product research. A research verifier checked selected live terms, including the National Map, CORS, EROS, HydroBASINS, Protected Planet, Nominatim, iNaturalist, NPS and NWS.

- `adversarial_reviewer` returned FIX-FIRST. We added provider switching and job limits for Nominatim, used a local forecast grid at the prediction cutoff for the frost comparison, and separated USGS original downloads from mixed National Map products. Recheck returned SHIP.
- `simplification_reviewer` returned SHIP-AFTER-TWEAKS. We added the aerial imagery source to the crossing pilot. Both reviewers confirmed the final candidate with no outstanding findings.
- The reviewed identifier was `f1271ab00937a6266ba965024b9933972fbaf0733c43b7bceec03572de9c4aba` against base `f61e9e0f56e8dd29afd9028a4c617e9cc7da667a`. Calculate SHA-256 over the output of `shasum -a 256` using repository-relative paths to this directory's README.md, field-mapper.md, jurisdictions.csv, review.md, sources.csv, check.py, rights.csv, rights.md and layer-ideas.md in that order. Exclude this section and its preceding blank line.
- The executor verified all 219 rights matches, all 15 workflow input lists, the 56 directories and the exported workbook. Temporary fixtures tested missing and duplicate rights rows, invalid decisions, absent URLs and stale dates in addition to the original checks. The research review did not cover the production application or authorize data retention.
