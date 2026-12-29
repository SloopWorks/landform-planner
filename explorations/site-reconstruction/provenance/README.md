# Capture dates and provenance

**Local reference catalog for the [private property model](../progressive-mapping.md).** The [SQLite schema](schema.sql) records which observations contributed to a product and how their dates were established. The [sample inventory](example.sql) and [query](observations.sql) run in memory. The optional [Gaussian training command](../../../docs/gaussian.md) writes a new private SQLite snapshot only with `--catalog`. The browser, projects and lab server never open this database.

## One property, several clocks

The example uses a spring photo, an autumn video frame and an undated photo in a Gaussian reconstruction. A public aerial helps align the model and supplies some pixels to the overhead map.

| Question | Records in the example |
| --- | --- |
| When were the training images taken? | April 2025, October 2025 and one unknown. The January 2026 training run has its own date. |
| Which dates describe the west patch? | Its source set contains the April photo and the October frame. Both the pixel mask and the splat index map point to that set. |
| When was the public aerial acquired? | May 2023, known to the month. Its publisher released it in 2024 and a client retrieved it in November 2025. |
| When was an individual Gaussian photographed? | The cameras photographed the scene. Training produced the Gaussian. Without more specific attribution, only the training inputs are known. |

## Record the evidence once

1. Create an `origin` for a visit, release or processing run. Record the publisher or producer, version, rights and processing references. Keep synthetic and proposed work separate. One visit can contain images from several dates.
2. Create an `asset` revision per observation, recording, selected frame, dataset item, source set or derived tile. Use an opaque, stable revision key for references outside this index. A digest identifies bytes. Two distinct acquisitions or imports can have matching bytes. Retain both histories without counting copies as independent observations.
3. Append one `time_claim` per reported event or distinct acquisition window. Record the basis, original date text including any offset, precision and known uncertainty. Keep disjoint windows separate. A range can describe a survey period without implying continuous observation. A missing claim and an explicitly unknown date both leave the acquisition time unknown.
4. Record each output's exact `dependency` edges. Group repeated input lists as immutable set assets with `member` edges. Preserve the role of each dependency. Training images, control points, registration references, validation images and pixels used in a mosaic answer different questions.
5. Bind a registered tile to its immutable grid revision, level and cell. The grid fixes the coordinate system, datum, origin, units, axes and addressing. Keep unplaced captures outside the tile index. A grid change gets a new revision.

### Time rules

| Input | Representation |
| --- | --- |
| A photo with an explicit UTC offset | Retain the original capture timestamp and offset. Use inclusive Unix microsecond bounds for the UTC time. Equal bounds denote an instant at the stated precision. Preserve finer digits in the original text. |
| A local camera time with no offset | Preserve the wall clock reading. Index its civil day only. Do not assume the phone's current zone, the property's zone or UTC. |
| A month, year or local survey period | Store inclusive civil search bounds as YYYY-MM-DD with original precision. Leave UTC bounds empty. The first day of the month is a search boundary. |
| A clip frame or Quest exposure | Keep the recording, track or clock segment, integer ticks and rational seconds per tick in `frame_clock`. Preserve ticks as decimal strings when crossing a JavaScript boundary. A documented clock tie can support a separate acquisition claim. |
| A public product with only a representative date | Record `nominal`. Use `published`, `retrieved`, `imported` and `generated` for the corresponding events. File modification time supplies no capture date. |
| A corrected or disputed date | Append a new claim. Use `supersedes` only for an explicit correction to the same event on the same asset. Independent claims coexist. A calculation that consumed a particular date pins its original claim in `time_input`. |

The source adapter validates the timestamp against its stated precision, offset and clock basis before insertion. The database enforces bound pairs, ordering and correction scope. An absent uncertainty means unknown uncertainty. Keep the source of a clock correction in `basis` or reference a versioned private clock record there.

The [private training export](../lab/app.py) joins recovered camera names to the frame manifest and source ordinals. It retains original file digests and validated [EXIF capture tags](https://exiftool.sourceforge.net/TagNames/EXIF.html) for the recovered inputs. The [lab](../lab/clip.py) supplies presentation timestamps and rational time bases. [Quest](../lab/headset.py) supplies device time. Neither alone establishes UTC. Never assume all prepared views trained the model. The [atlas](../../../landscape/atlas-contract.ts) permits several meanings for a date. Map each provider's documented fields independently. Existing studies and exports without acquisition evidence stay undated.

The [OGC STAC time fields](https://docs.ogc.org/cs/25-004/25-004.html) distinguish nominal time and acquisition ranges. The catalog also keeps local dates and explicit unknowns. Its input and process relationships follow the distinction between entities, activities and derivations in [W3C PROV](https://www.w3.org/TR/prov-dm/).

## Bound the cost of tracing a patch

Store one training set reference per model or tile sharing that set. The example query walks only the selected revision's input graph. It deduplicates repeated paths and retains conflicting and missing dates. Its roles cover imagery. Registration inputs stay available through their own edges.

An optional `support_map` identifies a separate versioned mask or index buffer and its exact target asset. Verify both revision keys, both content digests, format and dimensions or splat count before use. A pixel or splat reads a small integer slot from that buffer. Each nonzero `support_slot` points to a reusable set of source observations. Keep the attribution method and version with the map's producer. An estimated visibility association remains an estimate. Slot zero, an absent map or a mismatched target leaves local support unknown. Never assign the whole model's newest input to that location.

For a million splats with at most 255 distinct nonempty source sets, one byte per slot costs 1 MB before compression, plus the shared sets. For more sets use a wider format or smaller chunks. Keep this optional buffer outside the render payload. A reordered or retrained model needs its own mapping. Correcting a capture date leaves those slot numbers intact.

Use one catalog per private profile and study outside the checkout. Enable [SQLite foreign keys](https://www.sqlite.org/foreignkeys.html) on every connection. Insert inputs before outputs in a transaction and publish revisions as immutable units. On rebuild, remap local integers by stable revision key in dependency order. Add new product kinds, formats and maps alongside existing assets. Keep original media retention separate from the index. The catalog, capture times and source identifiers stay outside shared projects, offline study exports, centered viewers, AI summaries and field placement.

## Verify

Run from this directory with Python 3.12 and SQLite 3.37 or newer.

```sh
python3 -B test_provenance.py -v
```

The [tests](test_provenance.py) exercise mixed visits, separate date meanings, clock precision, duplicate bytes, conflicting claims, corrections, invalid relationships, shared pixel and Gaussian attribution, and indexed lookups across 50,000 synthetic tiles. They require no media, GPU, account or network.
