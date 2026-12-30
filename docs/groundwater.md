# Groundwater in Landform

Open **Landscape → Groundwater** or [the public groundwater view](https://landform-planner-explorer.patjackson52.workers.dev/#groundwater). Guests can inspect the saved Transou records. For **Refresh**, **Explore around well** and the Wake County preview, [sign in with an invitation](workspace.md#sign-in-and-manage-your-account) or start the local preview with `npm run dev`.

Start with a registered outline. Geographic coordinates locate reported points. Only points within that outline get terrain markers. Offsite records stay on the vicinity map. A missing record says nothing about whether a well exists.

## Reading the workspace

```text
┌───────────────────────────────────┬─────────────────────────────┐
│                                   │ Landscape         Refresh   │
│   Terrain and aerial photography  │ Groundwater                 │
│                                   │ Wells Aquifers Logs Sources │
│       W2     W1                   │                             │
│       │      ┝                    │ Well locations · north up   │
│       ┝      │                    │ Depth comparison            │
│       │      │                    │ Selected record and dates   │
│   Recorded well depth · water     │ Save and export             │
└───────────────────────────────────┴─────────────────────────────┘
```

On phones the scene sits above the tool. The rail uses the atlas serif heading and tabular body figures. Dark blue is the shaft, cyan the recorded water level and ochre the selection. Every color has a text, symbol or position cue. Depth comparisons share a ground line and distance scale. The vicinity map preserves geographic spacing. Neither view joins readings from different wells into a continuous water table.

The regional map has a fixed scale because aquifer boundaries have far less precision than parcel terrain. Locations and distances help identify records outside the property. The Sources tab distinguishes a completed search with no results from a failed or incomplete lookup.

## Start with two examples

- **Transou, Forsyth County.** The registered example includes seven nearby USGS wells. None of their published coordinates falls within the outline. FO-46 is about 1,528 ft from the study center. Its reported well depth is 133 ft. A single 1948 observation places water 23 ft below local ground. The observation is historical and its date is known only to the year. The [Forsyth County collection service](https://maps.co.forsyth.nc.us/arcgis/rest/services/PublicHealth/PH_Collections/MapServer) identifies itself as an internal test. Landform excludes it.
- **Wake County (live terrain).** Choose **Preview 3D wells in Wake County**, leave the square at 800 m, then choose **Load property terrain**. This opens a new study near [USGS station WK-332](https://waterdata.usgs.gov/monitoring-location/USGS-354315078300101). Results depend on agency coverage. The review found eight published points within the outline. Some position uncertainties exceed the width of the study. Treat the geometry as a way of finding records. Confirm locations before relying on them.

## What changes on screen

1. **Wells** lists on-property records first, then offsite records. Distance is the straight-line distance in the study's local projection from an interior center point, usually the center of the outline's bounding box. Choose a bar, use the record selector or tap a marker. The W numbers identify the current returned set. The agency ID identifies the original record. **Explore around well** opens a preview of a new study. The current terrain remains until you load it.
2. **3D shafts** starts at the terrain mesh at the reported coordinates and draws vertically. Actual bore deviations and screen intervals are unknown. Terrain relief and shaft depth have independent multipliers. For true relative proportions, set both to 1×. A marker can lack a shaft when the well depth is unknown. A missing terrain sample can prevent placement. The list remains available even for overlapping or hidden markers. **Map** shows the inside locations in plan view.
3. **Water mark** picks a returned measurement for a station with multiple readings. It updates the chart and matching shaft. Each well has its own selected date. Refresh returns selection to the latest available records after a successful well lookup. A depth of zero is at land surface. Negative values indicate water above local ground. The time plot positions individual daily observations by date and excludes partial dates. Open the table for all returned readings, including partial dates and qualifiers. The [well data guide](groundwater-wells.md) describes the selection, query caps, datum and method.
4. **Aquifers** highlights a regional footprint. Choose any listed unit to see the corresponding release and available framework links. Read the [aquifer guide](groundwater-aquifers.md) for the map's scale limits and differences between published identifiers. An aquifer can overlap a site in plan view without being the source of water in a particular well.
5. **Logs** connects the probe to mapped soil drainage and seasonal high water, with links to the existing soil section and geology views. These values describe different depths and processes. They cannot determine groundwater recharge, flow direction, available supply or water quality.

## North Carolina records

The [NC Division of Water Resources directory](https://www.deq.nc.gov/about/divisions/water-resources/groundwater-resources/groundwater-management-data-tools-technical-reports) links to four public tables. The saved extract was retrieved on 2026-12-20 UTC. Lookups run locally within 25 miles of the study center, display up to 20 nearest records per table and include all within range in the export. Each row keeps its original quad ID. Use the quad and county to look up the full record. A single location may have several logs or tests. An active state station can also appear in the federal inventory.

| Index | Rows | What the extract contains |
| --- | ---: | --- |
| [Active monitoring network](https://www.ncwater.org/?page=343) | 695 | Station location, construction date and reported aquifer code. Inactive stations are excluded. |
| [Geophysical logs](https://www.ncwater.org/?page=346) | 3,639 | Log type, location and date. Follow the state link for original curves. |
| [Hydrogeologic framework](https://www.ncwater.org/?page=348) | 870 | Borehole locations. The raw table includes sentinel elevations. No layer depth is inferred from them. |
| [Aquifer characteristics](https://www.ncwater.org/?page=349) | 142 | Single-well or multiple-well tests, date, aquifer code and reported hydraulic conductivity and transmissivity where present. |

The state position code is reproduced without converting it to a numeric tolerance. Missing and invalid dates remain unknown. The index preserves state aquifer abbreviations separately from federal codes. Test values apply at their original site and tested interval. The state describes its databases as works in progress.

## Saving and privacy

**Add a well at the probe** records an ID, source, optional total and casing depth, water depth and observation date, and reported yield. Positions are user placed. Each entry is labeled unverified. Records exist for this open study in memory. Save before switching studies or reloading. An offline HTML copy includes field records, source metadata and current display choices. Opening that copy requires no network connection. The hosted **Refresh** control updates USGS data. The state tables change with a new app extract.

The public lookup sends outward-rounded bounds to the same-origin well service and coarse tile indices to the aquifer service. The latter retrieves USGS vector tiles. Neither groundwater request sends the precise property vertices, selected probe, notes or user-entered records. Imported local elevation grids require an explicit refresh for a new groundwater lookup. Exploring a public well uses the usual terrain and imagery services.

**Refresh** checks the well and aquifer services independently. If a service declines access or retires, its requests stop for this study. When both stop, the button is disabled. A temporary rate limit shows a retry time. A partial response may still contain locations without water levels. Missing measurements stay unknown.

**Export GeoJSON** includes all returned well points, even those hidden by filters. Identity, reported coordinates, local distance, observation history, displayed reading, construction and accuracy fields travel with the points. The collection includes source statuses, dates, regional unit references and state record indexes with input file hashes. Regional geometry is available from the linked releases. Coordinates are longitude and latitude. Exported measurements use feet, US gallons per minute, feet per day for conductivity and square feet per day for transmissivity. Null means unknown. GIS readers may omit collection metadata and nested arrays. Keep the original file.

## Reproducing the data and checks

From the repository root, use Node.js 24 with dependencies installed, Python 3 and curl. The refresh commands replace the checked-in snapshots with current public data. Review counts, source dates, codes and provider status before committing. The Transou snapshots require the registered geographic and local vertices. Changing the study resets the prior view and cancels in-flight requests.

```sh
node scripts/groundwater-wells-refresh.mjs
node scripts/groundwater-aquifers-study.mjs
python3 scripts/groundwater-nc.py
npm run typecheck
node --test tests/groundwater-*.test.mjs
npm run check:cloudflare
node --test tests/browser/groundwater.test.mjs
```

For the hosted checks, point `LANDFORM_URL` at the running Worker. The suite also exercises a simulated service outage, a dated observation change and an offline round trip.
