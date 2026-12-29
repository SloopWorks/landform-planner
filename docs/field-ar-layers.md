# Lines and field evidence in AR

Start with one keyline and its guides. Use the study outline to check orientation, then add the evidence needed for a field question. Hide dense layers before aligning a flag. The phone and spatial views share the same terrain coordinates and route identifiers.

| Field question | Layers to try | What to check |
| --- | --- | --- |
| How does a pass cross this slope? | Keylines, guides, graded routes, contours | Gold pins identify candidate valley keypoints. The route follows existing terrain in AR. A grade is a design target. |
| Where should I inspect after rain? | Drainage, drainage crossings, atlas channels and wetlands | Cyan shows simulated runoff. Pale blue flags incomplete catchments. Violet links show routing across water. Compare with the mapped channel and observations. |
| What could interrupt a pass? | Blocked passes, field edits, buildings, roads, water and parking | Look for model conflicts, mapped obstacles and exclusions. Check footprints and access on site. |
| What is mapped at this location? | Soil boundaries, flood zones, geology, parcel edges and study atlas layers | An outline may be generalized or date from an earlier survey. Pair it with the relevant ground tint. |
| What has been measured? | Wells, logs and field marks | A well pin marks its surface location. The selected reading gives a date and water position relative to ground. A log reports a sampled depth interval at its recorded location. |
| What did the team mark? | Shared marks | Project annotations use the saved color and label. Look for gaps in the terrain under a stroke. Temporary pointers stay on the project map. |
| What needs verification? | Image checks, tree proposal, design, manual trace | AI review points and planned planting positions have separate controls. Coral planting pins identify conflicts. Design lines show horizontal alignments at ground level. |

Read the [layer legend](layer-legends.md) next to the surface selector. Individual groups show colors from the clipped geometry. A green planting line represents a planned row and a green point represents a proposed tree. A gold keyline point marks a candidate valley break. Where several names share a symbol, inspect the feature for its individual label.

## Availability and interpretation

The layer list reflects the current plan and data loaded for this study. A missing layer can mean that an input is still loading, that its geometry lies outside the study or that there is no usable ground under the features. Example patches and the reference alignment have separate controls. An empty view cannot establish that there are no wells, obstacles or flood hazards.

Atlas vectors use the selected date for the active product and the last available frame for other products. The atlas parcel layer takes precedence over the study's parcel file. Regional aquifer polygons, nearby wells and records without a local position stay in their source views. In particular, a historical water-level reading provides no continuous groundwater surface.

## Modeled drainage

The **Drainage** group reuses the planner's directed network. Exact modeled endpoints join. A junction or a change in edge status begins a new reach. Cycles are omitted and ambiguous receivers terminate a chain. A phase based on distance to the end of the visible network keeps tributaries synchronized. The browser preserves phase across clipped fragments without drawing over missing ground. A reach label gives its maximum modeled contributing area. The assessment of incomplete coverage propagates downstream. The graph, wetness tint and colored movement describe terrain-derived drainage. Mapped features and field observations retain separate controls.

## Geometry and limits

`landscape/ar-layers.ts` assembles a snapshot on entry or refresh. Coordinates are east, south and terrain elevation in feet. Each source path is clipped to the study, and separate path fragments remain separate. The primary fragment keeps the planner ID. Later fragments gain a numeric suffix. Polygon edges created by cropping to the outline are suppressed for mapped data.

The adapter samples the existing elevation model at grid crossings and between them, adding vertices on curved ground and breaking paths at missing elevations. It applies no vertical exaggeration. This preserves consistency with the model. Camera registration, map age and the elevation source still limit accuracy in the field.

Each vector layer allows up to 12,000 vertices, 1,200 fragments and 180 pins, with separate input and clipping limits. Dense contours use a coarser regular interval across the study. Check the layer note for the displayed spacing, partial coverage and omitted ground gaps. A headset may also limit the combined geometry. For clearer inspection, select just the relevant layers.

Run `node --test tests/ar-layers.test.mjs` to check the Transou terrain, Mill Creek example, disconnected routes, no-data handling, historical readings, planting conflicts, drainage topology and display limits.
