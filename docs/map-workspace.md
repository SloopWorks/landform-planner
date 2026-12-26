# Landform Planner map workspace evaluation

## Where the map was lost

Before the redesign, the public atlas (release 3142b0a3) stacked property information, the map, the line profile and field-design workbenches on a scrollable page. At 1366 × 768, opening the field profile left 20 vertical pixels of map visible. Finishing a profile left the map entirely outside the viewport. At 390 × 844, opening the profile scrolled the document about 1,609 pixels.

## What changed

The atlas now keeps one terrain surface mounted as the user works. Desktop uses a compact property bar, an inspector with Plan, Field design and Info tabs, and an expandable line profile below the map. On portrait phones the map stays above the controls. The inspector scrolls independently. Focus map expands the canvas, and Restore tools returns to the selected panel.

A spatial edit starts and finishes on the visible map. Accepted values for scan bearing, spacing, manual grade, shading, ground grading and tile spacing update the current view. A partially entered number can stay in the input while the prior valid result remains visible. Search, imported files, finished outlines, and export remain explicit actions.

The property explorer uses a separate world map for search, pin placement and field boundaries. Its search and study-area controls stay with that map. Printing opens a sheet with the map and analysis selected for the report.

## Measured map visibility

These figures are the actual 2D map element clipped to the visible browser viewport with the default Plan tab open. The percentages include the small controls over the map. The height after drawing is measured after completing a multipoint field profile with its result visible. Both versions used the bundled North Carolina property at the same viewport dimensions.

| Browser viewport | Previous map area | Redesigned map area | Previous map height after drawing | Redesigned map height after drawing |
|---|---:|---:|---:|---:|
| 1440 × 900 | 39.0% | 67.8% | 80 px | 803 px |
| 1366 × 768 | 38.2% | 66.4% | 0 px | 671 px |
| 1024 × 768 | 33.1% | 60.2% | 0 px | 650 px |
| 768 × 1024 | 29.3% | 54.5% | 203 px | 908 px |
| 390 × 844 | 44.8% | 56.6% | 0 px | 478 px |
| 320 × 568 | 8.6% | 53.2% | 0 px | 302 px |

Across all six sizes, drawing a field profile kept the document at its initial scroll position. At 1440 × 900, a hit test across the window found that 64.8% of the viewport could interact directly with the map with tools open, and 90.2% could interact directly in Focus map. The explorer also loaded a U.S. field from live USGS elevation and imagery services and opened its aerial surface in 3D. Additional interaction checks ran in WebKit and Firefox.

## GIS interaction references

- ArcGIS Map Viewer groups tools around a map and lets users open a settings pane for the item they are working on. Landform uses task-specific panels and keeps a map-only control within reach. [ArcGIS Map Viewer](https://doc.esri.com/en/arcgis-online/latest/reference/view-maps.html)
- QGIS supports docking an elevation profile below the canvas and following a position between the plot and the map. Landform’s line-profile tray and map marker use the same relationship. [QGIS elevation profile](https://docs.qgis.org/4.4/en/docs/user_manual/map_views/elevation_profile.html)
