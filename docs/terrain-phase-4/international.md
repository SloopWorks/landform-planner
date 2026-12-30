# International terrain evidence and sparse coverage

Checked 2026-12-30 UTC against public publisher documentation. No property searches, service probes, survey downloads or terms acceptance. The [catalog](../../explorations/data-sources/catalog/sources.csv) and [rights register](../../explorations/data-sources/catalog/rights.csv) supply the four stable IDs below. This review adds no delivery or export permissions. Product specifications cannot establish coverage, acquisition time or accuracy at a particular point.

**Decision.** Retain the existing regional ground grids where supported. A higher sampling rate alone cannot justify switching the survey. Offer modeled terrain and then a surface model for reconnaissance when regional ground is unavailable. Preserve unsupported samples and disclose the fallback. No international product reviewed here establishes additional coverage of the packaged example.

## Regional choices

### Switzerland · `swissalti3d`

[swissALTI3D](https://www.swisstopo.admin.ch/en/height-model-swissalti3d) supplies 1 km square tiles as LZW cloud optimized GeoTIFF (COG) or XYZ in LV95 with LN02 heights in metres. The 2 m and 0.5 m bare-earth grids are derived. The finer option can oversample sparse inputs. Publisher 1σ figures across three dimensions vary by method, from 0.3 m for newer LiDAR through 0.5 m for older low-elevation LiDAR to 1–3 m for high-elevation stereo. Retain the tile mask and declared NoData. The overview establishes no universal fill value.

The [2026 first release report, pp. 1–4](https://www.swisstopo.admin.ch/dam/de/sd-web/YqXLbUT40NUw/swissALTI3D-release-2026_1_de_bf.pdf) describes interpolation over triangulated points and breaklines. Earlier inputs included 2000–2008 LiDAR and 2008–2011 stereo. In the updated region, 2024 LiDAR underlies 2025 photogrammetric edits. The six-year cycle and tile edition cannot date an individual return. The [planner's Swiss reader](../../regional-terrain.mjs) selects the 2 m asset and collects contributing years. Label these as editions unless separate acquisition evidence exists.

[swissSURFACE3D](https://www.swisstopo.admin.ch/en/height-model-swisssurface3d) is a separate research lead without a new catalog ID. Both generations use 1 km square tiles, LV95 and LN02. The publisher reports 1σ horizontal 0.20 m and vertical 0.10 m. Earlier LAS 1.2 files average 15–20 points/m² (minimum 5). The refresh starting in 2024 uses COPC (LAZ 1.4), averaging 25–40 (minimum 15). These counts include non-ground returns. Check the [edition's classification](https://www.swisstopo.admin.ch/de/hoehenmodell-swisssurface3d). Class 2 is candidate ground, 3 spans vegetation heights, 9 is water and 17 covers bridges. New classes 26 and 27 include façades and bridge structures. Exclude withheld, duplicate and suspect points before estimating ground support. A current-only COPC search can hide archived LAS.

### Canada · `nrcan-hrdem`

[NRCan HRDEM specification 1.7, 2026-05-19, §§2–3, 6–8 and 11](https://download-telecharger.services.geo.ca/pub/elevation/dem_mne/highresolution_hauteresolution/HRDEM_Product_Specification.pdf) distinguishes two acquisition methods. Obtain temporal extent, accuracy, legal constraints and footprint from project metadata. Project boundaries lack automatic edge matching. Treat vertical offsets as unresolved until tested.

| Product | Source and footprint | Interpretation |
| --- | --- | --- |
| Airborne LiDAR, mainly southern | At least 2 pulses/m² gives a 1 m grid on 10 km square tiles. Lower density gives 2 m on 20 km tiles. Typically UTM NAD83(CSRS). | Ground and water feed the terrain model (DTM). The highest returns feed the surface model (DSM). Small DTM voids may be interpolated and DSM gaps may borrow terrain. A zero difference cannot establish absence of canopy. Use project accuracy. |
| Optical, mainly northern | ArcticDEM v4.1 derived DSM, 2 m on 50 km square tiles, WGS84 polar stereographic north (EPSG:3413). | Smoothed surface only. The reported 2.08 m LE90 comes from spatially limited checks. Sparse vegetation gives no assurance of bare ground. |

HRDEM uses CGVD2013 metres and −32767 for voids. Distinguish original tiles from Lambert (EPSG:3979) project COGs. The latter include `hrdem-lidar` DTM and DSM assets and `hrdem-arcticdem` surface coverage grouped into 500 km squares. The [planner catalog](../../field-data.mjs) requests a 2 m WCS terrain layer. Neither the finer files nor the optical DSM establish the actual resolution or availability of this response. Confirm its own registration and mask.

## Global choices

| Product | Acquisition and reference | Support and uncertainty |
| --- | --- | --- |
| [Google GEM-15 v1.1](https://developers.google.com/earth-engine/datasets/catalog/projects_climate-and-sustainability_assets_gem-15_v1_1) · `google-gem-15` | Experimental 15 m local UTM COGs, EGM2008 metres. Optical stereo through 2024, mainly 2022–24. Predicted ground incorporates 2019–25 GEDI and 2025–26 radar. The catalog's 2025 date cannot represent a single survey. | 60°S–84°N with regional exclusions. Preserve masks at water plus a 9 m buffer, ice, low texture and missing forest tiles. The publisher reports DTM RMSE 2.20 m across nine airborne datasets. Training overlaps some US sites and GEDI is an input. DSM spread measures variation within a cell. Neither statistic bounds local ground error. |
| [Copernicus GLO-30 and GLO-90](https://dataspace.copernicus.eu/explore-data/data-collections/copernicus-contributing-missions/collections-description/COP-DEM) · `copernicus-dem` | Edited TanDEM-X DSM, 2011–15 with older infill. DGED uses 1° square point-registered grids, 1″ or 3″ latitude spacing, WGS84-G1150 and EGM2008 metres. [Public AWS COGs](https://registry.opendata.aws/copernicus-dem/) derive from the 2021 release, with incomplete public GLO-30 and no ocean tiles. | Publisher absolute LE90 <4 m vertical and CE90 <6 m horizontal describe surface performance. Buildings, vegetation and edited water remain relevant. Respect editing, fill, water and height-error layers where available. Their presence in the source specification cannot establish delivery with a COG. |

**Sparse-case check.** [Regional terrain](../../regional-terrain.mjs) rejects a GEM frame below 96% valid cells. [Global terrain](../../global-terrain.mjs) then tries GLO-30 and uses GLO-90 on remaining support, reporting the coarsest contributor. A 30 m output grid may therefore contain 90 m surface data. Retain gaps if both fail. Distinguish a missing tile from a service outage. Never substitute ocean zero for an unknown land height, bridge a profile gap or merge LN02, CGVD2013 and EGM2008 by horizontal reprojection. Withhold change estimates until dates, epoch, datum conversion, comparable support and independent control are established.

## Rights by operation

Each entry describes the data grant after its conditions are met. “Review” holds expanded use pending the stated checks. No row authorizes new shared caching, bulk traffic, account access or private study disclosure. Keep [destination checks](../data-foundation.md) in force for project, offline, scene and other copies. Service quotas, response times and costs were unmeasured.

| Data and terms | Read and display | Keep files | Derive | Commercial | Share originals or derivatives |
| --- | --- | --- | --- | --- | --- |
| [swisstopo OGD](https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices), both full products | Credit ©swisstopo | Yes | Yes | Yes | Credit each representation and copy. Excessive service use may be refused. Product-page samples are test-only and excluded from products. |
| HRDEM under [Open Government Licence – Canada](https://open.canada.ca/en/open-government-licence-canada/?wbdisable=true) | Credit NRCan | Perpetual grant | Yes | Yes | Carry specified attribution and licence link where possible. If no specific credit, include “Contains information licensed under the Open Government Licence – Canada.” Exclude unlicensed third-party material and endorsement. |
| GEM-15 public COGs under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/legalcode.en) | Credit Google | Yes | Yes | Yes | Include “This dataset is produced by Google”, source, licence link, supplied notices and changes. Preserve recipients' rights. Review Earth Engine access separately. |
| [WorldDEM-90 and -30 public licences, pp. 19–24](https://dataspace.copernicus.eu/sites/default/files/media/files/2025-06/copernicus_contributing_mission_data_access_v2_cop_dem_licenses.pdf#page=19) | Accepted terms and applicable notices | No time limit | Yes under Art. 4 | Review Art. 7 liability | Review Art. 6 for each contributing size. Include exact original or modified attribution and liability notice, avoid endorsement and bind downstream distributors. Exclude restricted EEA-10. |

The existing Copernicus source string combines product names for mixed coverage. That string alone cannot demonstrate compliance with separate notices and downstream conditions. Verify each delivery before any expansion. No new provider, bulk archive, point-cloud import or redistribution path follows from this review.
