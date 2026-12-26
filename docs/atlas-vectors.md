# Water, parcels and conservation in the property atlas

The saved Transou study uses records retrieved on 19 December 2026. Its study rectangle covers 74.75 acres and touches 27 county parcel records. Select a mapped pond to inspect the clipped area and habitat code. On a field walk, check whether a modeled runoff exit reaches a mapped channel, where water passes the road and whether the outlet is clear. Treat a dashed connector as a routing link across a waterbody. The overlay leaves the terrain and flow model unchanged.

## What the sources show

| Atlas source | Interpretation and limits |
| --- | --- |
| [USGS 3DHP](https://hydro.nationalmap.gov/arcgis/rest/services/3DHP_all/MapServer/50) | Two channel lines and two waterbody connectors intersect Transou. Feature dates, types, direction labels and stream order come from USGS. |
| [USFWS National Wetlands Inventory](https://www.fws.gov/program/national-wetlands-inventory/web-mapping-services) | Two mapped freshwater ponds cover about 0.83 and 0.30 acres inside the outline. Two riverine polygons also intersect it. The [classification guide](https://www.fws.gov/sites/default/files/documents/A-Guide-to-Understanding-National-Wetlands-Inventory-Mapping-Codes.pdf) explains water regimes. The [Western Piedmont report](https://documentst.ecosphere.fws.gov/wetlands/data/HisMapRep/Western_Piedmont.pdf) lists 1980s aerial photographs for the Winston-Salem sheets. The service omits per-polygon imagery dates. Confirm wetland limits and current water levels on site. |
| [NC OneMap major streams](https://services.nconemap.gov/secure/rest/services/NC1Map_Hydrography/MapServer/1) | The study returned no major stream lines. Small channels may be present. |
| [USGS road crossings](https://www.usgs.gov/data/database-stream-crossings-united-states) | The 2022 inventory uses 2020 roads and high-resolution hydrography. A crossing is a candidate for inspection. No record intersected Transou. |
| [NC OneMap parcels](https://services.gis.nc.gov/secure/rest/services/NC1Map_Parcels/FeatureServer/1) | Geometry and source object ID only. Parcel numbers on the map are display order. Confirm current boundaries against a survey. |
| [USFWS barrier layer](https://www.arcgis.com/home/item.html?id=bfe8caf99011458cbcfc2dacdd9e7b7e) | The public prioritization subset contains dams and selected assessed crossings. For dam NC17252, passage is unknown. Consult the [National Aquatic Barrier Inventory](https://tool.aquaticbarriers.org/) for additional detail. |
| [EPA terrestrial ecoregions](https://www.arcgis.com/home/item.html?id=c673497b7c4f4da9b944448f536c048a) | Regional level III and IV associations within the study envelope. Transou falls in the Northern Inner Piedmont, 45e. |
| [USGS PAD-US 4.1](https://doi.org/10.5066/P96WBCHS) | Only the fee ownership layer is queried. No fee record intersected this study. Easements and additional restrictions may apply. Verify public access separately. |
| [NC Conservation Planning Tool](https://www.ncnhp.org/conservation/north-carolina-conservation-planning-tool) | One [habitat assessment](https://ncnhde.natureserve.org/arcgis/rest/services/NC_Public/Biodiversity_and_Wildlife_Habitat_Assessment/MapServer) sample at the center or an interior point of a concave study. The final rank ranges from 1 to 10. The Transou sample is unrated (0). A value of −1 indicates over 20% impervious cover. The sample cannot describe a whole field. |
| [HydroBASINS](https://www.hydrosheds.org/products/hydrobasins) | WWF HydroSHEDS via the [USGS-hosted level 3 layer](https://www.arcgis.com/home/item.html?id=be83fa81921d41738e46583ba6652880). See Lehner and Grill (2013), [Global river hydrography and network routing](https://doi.org/10.1002/hyp.9740). US studies also request [USGS HUC12 subwatersheds](https://hydro.nationalmap.gov/arcgis/rest/services/wbd/MapServer/6). Two intersect the Transou envelope. These drainage units are regional. A specific catchment requires an outlet. |

## Integration and refresh

The client sends a bounded WGS84 envelope to `GET /api/atlas/vectors/{id}?bbox=west,south,east,north`. Only `nccpt` adds `point=longitude,latitude`. The Worker selects the host, method and allowed attributes. Requests have a 14 second deadline, with at most 200 features, 16,000 vertices and 768 KiB of decompressed map data per service. Oversized or truncated responses produce an error. The supplemental HUC12 request can fail independently.

The browser projects vectors into local feet and clips them to the actual study polygon. It subtracts holes and divides square feet by 43,560. Multiple pieces of a clipped item keep one source ID. Successful empty layers mean the selected service returned no matching geometry. They say nothing about unmapped features or coverage. Dates labeled “Retrieved” are lookup dates.

Run `node --test tests/atlas-vectors.test.mjs` for offline checks. Use `node scripts/atlas-vectors-refresh.mjs --check` to exercise the real services against the study. Omit `--check` to write the compact registration-bound snapshot after reviewing any source changes. The saved shapes are specific to the four study corners in EPSG:6543.
