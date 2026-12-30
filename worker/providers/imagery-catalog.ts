import { z } from "zod";
import type { ImageryDelivery } from "../../shared/sources/imagery.ts";
import {
  readImageryCatalog,
  type ImageryFrame,
  type ImageryItem,
  type ImageryCatalog,
  type ImageryPin,
} from "../../shared/providers/imagery-contract.ts";
import { fpacSource, imagerySource, naipBinding } from "../usgs.mjs";
import { naipRecords } from "./naip-record.ts";
import { UpstreamStatus } from "./atlas-response.ts";
import { aerialBytes, type Transport } from "./imagery-http.ts";

const ncBase = "https://services.nconemap.gov/secure/rest/services/";
const ctBase = "https://cteco.uconn.edu/ctraster/rest/services/images/";
const vtBase = "https://maps.vcgi.vermont.gov/arcgis/rest/services/EGC_services/";
const txBase = "https://imagery.geographic.texas.gov/server/rest/services/StratMap/";
const onBase =
  "https://ws.geoservices.lrc.gov.on.ca/arcgis5/rest/services/AerialImagery/GEO_Imagery_Data_Service_";
const nbBase = "https://geonb.snb.ca/image/rest/services/Imagery/";
const regional = "OBJECTID,Name,Category,LowPS";

type Service = {
  service: string;
  fields: string;
  where: string;
  lowPS?: number;
  ontario?: { project: string; archive: boolean };
  geoNBYear?: number;
};
const nc = (name: string) => ({
  service: ncBase + "Imagery/" + name + "/ImageServer",
  where: "category=1",
  fields: "objectid,name,category,date,lowps",
  lowPS: 0.5,
});
const primary = (service: string, lowPS: number) => ({
  service,
  lowPS,
  where: "Category=1",
  fields: regional,
});
const stratMap = (name: string) => ({
  service: txBase + name + "/ImageServer",
  lowPS: 0.1524003,
  where: "category=1",
  fields: "objectid,name,category,lowps",
});

// These three GeoNB editions publish Year and Resolution instead of LowPS.
const geoNBArchive = (year: 2014 | 2015 | 2016) => ({
  service: nbBase + "NB_" + year + "/ImageServer",
  where: "Category=1",
  fields: "OBJECTID,Name,Category,Year,Resolution",
  geoNBYear: year,
});

// Ontario's two archives publish resolution and years alongside Project.
// The 2013–17 archive has no coded domain. Require exact project codes
// from the shared 2018–22 domain, never the raster function names.
function ontario(
  project: string,
  edition: "2013to2017" | "2018to2022" | "2023to2027",
  lowPS: number,
): Service {
  const archive = edition !== "2023to2027";
  return {
    service: onBase + edition + "/ImageServer",
    lowPS,
    where: "Category=1 AND Project='" + project + "'",
    fields: regional + ",Project" + (archive ? ",Resolution_m,StartYear,EndYear" : ""),
    ontario: { project, archive },
  };
}

// Only these reviewed bindings can supply upstream requests. LowPS is
// checked in the publisher's units; the delivery declares support in metres.
const bindings = new Map<string, Service>([
  ["nc-2024", nc("Orthoimagery_20242027")],
  ["nc-2020", nc("Orthoimagery_2020_2023")],
  ["nc-rgbn", nc("Orthoimagery_20242027_analysis")],
  ["ct-2023", primary(ctBase + "Ortho_2023_CTspNAD83_2011/ImageServer", 0.25)],
  ["ct-2016", primary(ctBase + "Ortho_2016/ImageServer", 0.0762001524)],
  [
    "nh-2021",
    primary(
      "https://nhgeodata.unh.edu/image/rest/services/ImageServices/NH_2021_2022_6in_tiled/ImageServer",
      0.15240030480060962,
    ),
  ],
  ["vt-2023", primary(vtBase + "IMG_VCGI_CLR2023_SP_CACHE/ImageServer", 0.15)],
  ["vt-2024", primary(vtBase + "IMG_VCGI_CLR2024_SP_CACHE/ImageServer", 0.3)],
  ["tx-brazos-2019", stratMap("StratMap19_NCCIR_6in_Brazos")],
  ["tx-smith-2016", stratMap("StratMap16_NCCIR_6in_Smith")],
  ["on-drape-2024", ontario("DRAPE2024", "2023to2027", 0.16)],
  ["on-swoop-2025", ontario("SWOOP2025", "2023to2027", 0.16)],
  ["on-scoop-2023", ontario("SCOOP2023", "2023to2027", 0.16)],
  ["on-drape-2019", ontario("DRAPE2019", "2018to2022", 0.16)],
  ["on-swoop-2020", ontario("SWOOP2020", "2018to2022", 0.16)],
  ["on-scoop-2018", ontario("SCOOP2018", "2018to2022", 0.16)],
  ["on-coop-2021", ontario("COOP2021", "2018to2022", 0.2)],
  ["on-nwoop-2022", ontario("NWOOP2022", "2018to2022", 0.2)],
  ["on-scoop-2013", ontario("SCOOP2013", "2013to2017", 0.2)],
  ["on-drape-2014", ontario("DRAPE2014", "2013to2017", 0.2)],
  ["on-swoop-2015", ontario("SWOOP2015", "2013to2017", 0.2)],
  ["on-algonquin-2015", ontario("ALGONQUIN2015", "2013to2017", 0.2)],
  ["on-coop-2016", ontario("COOP2016", "2013to2017", 0.2)],
  ["on-nwoop-2017", ontario("NWOOP2017", "2013to2017", 0.2)],
  [
    "es-ib-2023",
    {
      service: "https://ideib.caib.es/geoserveis/rest/services/imatges/GOIB_Ortofoto_2023_IB/ImageServer",
      fields: "OBJECTID,NAME,CATEGORY,LOWPS",
      where: "CATEGORY=1",
      lowPS: 0.15, // Orthophoto grid. The registry limits requests to the flight's 0.18 m GSD.
    },
  ],
  ["nb-2014", geoNBArchive(2014)],
  ["nb-2015", geoNBArchive(2015)],
  ["nb-2016", geoNBArchive(2016)],
  ["nb-2017", primary(nbBase + "NB_2017/ImageServer", 0.075)],
  ["nb-2021", primary(nbBase + "NB_2021/ImageServer", 0.075)],
  ["nb-2023", primary(nbBase + "NB_2023/ImageServer", 0.075)],
  ["nb-2025", primary(nbBase + "Imagery2025/ImageServer", 0.15)],
  ["dc-2025", primary("https://imagery.dcgis.dc.gov/dcgis/rest/services/Ortho/Ortho_2025/ImageServer", 0.08)],
  [
    "ky-2022",
    primary(
      "https://kyraster.ky.gov/arcgis/rest/services/ImageServices/Ky_KYAPED_Phase3_3IN/ImageServer",
      0.25,
    ),
  ],
  [
    "or-2024",
    primary("https://imagery.oregonexplorer.info/arcgis/rest/services/OSIP_2024/OSIP_2024_SL/ImageServer", 1),
  ],
  [
    "in-current",
    {
      service:
        "https://di-ingov.img.arcgis.com/arcgis/rest/services/DynamicWebMercator/Indiana_Current_Imagery/ImageServer",
      fields: regional + ",Image_Year,Pixel_Size,Collection",
      where: "Category=1",
    },
  ],
]);

export function imageryBinding(id: string): Service | undefined {
  const naip = naipBinding(id);
  return naip ? { ...naip, fields: naip.fields + ",Category" } : bindings.get(id);
}

const reference = z.object({ wkid: z.int(), latestWkid: z.int().optional() });
const collection = z.object({
  exceededTransferLimit: z.literal(false).optional(),
  spatialReference: reference.optional(),
  geometryType: z.literal("esriGeometryPolygon").optional(),
  features: z
    .array(
      z.object({
        attributes: z.record(z.string(), z.union([z.number(), z.string(), z.null()])),
        geometry: z.object({
          spatialReference: reference.optional(),
          rings: z.array(z.array(z.tuple([z.number(), z.number()])).max(2048)).max(32),
        }),
      }),
    )
    .max(50),
});
type Attributes = z.infer<typeof collection>["features"][number]["attributes"];

async function query(binding: Service, frame: ImageryFrame, transport: Transport, pins?: ImageryPin[]) {
  const { west, south, east, north, epsg } = frame;
  const filter = pins
    ? " AND " + binding.fields.split(",")[0] + " IN (" + pins.map((p) => p.id).join(",") + ")"
    : "";
  const raw = await aerialBytes(
    binding.service,
    "query",
    {
      f: "json",
      where: binding.where + filter,
      geometryType: "esriGeometryEnvelope",
      geometry: JSON.stringify({
        xmin: west,
        ymin: south,
        xmax: east,
        ymax: north,
        spatialReference: { wkid: epsg },
      }),
      inSR: String(epsg),
      outSR: String(epsg),
      spatialRel: "esriSpatialRelIntersects",
      returnGeometry: "true",
      outFields: binding.fields,
      resultRecordCount: "50",
    },
    transport,
  );
  const result = collection.parse(raw);
  const matches = (sr: z.infer<typeof reference>) => sr.wkid === epsg && (sr.latestWkid ?? epsg) === epsg;
  if (
    (result.spatialReference && !matches(result.spatialReference)) ||
    result.features.some(({ geometry }) =>
      geometry.spatialReference ? !matches(geometry.spatialReference) : !result.spatialReference,
    )
  )
    throw Error("Unexpected footprint reference.");
  return result.features;
}

function sourceDay(value: unknown) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0 || value > Date.now())
    throw Error("Unknown date.");
  return new Date(value).toISOString().slice(0, 10);
}

function text(value: unknown) {
  if (typeof value !== "string" || !value.trim() || value.length > 256 || /overview/i.test(value))
    throw Error("Unknown raster.");
  return value;
}

function describe(source: ImageryDelivery, binding: Service, row: Attributes) {
  const lower = binding.fields.startsWith("objectid,");
  const upper = source.product === "es-ib-2023";
  const field = (key: string) => row[lower ? key.toLowerCase() : upper ? key.toUpperCase() : key];
  const id = field("OBJECTID");
  if (
    typeof id !== "number" ||
    !Number.isSafeInteger(id) ||
    id < 1 ||
    id > 2147483647 ||
    field("Category") !== 1
  )
    throw Error("Invalid image identity.");
  if (source.product === "usda-naip") {
    const attrs = { ...row, OBJECTID: id };
    const record = source.id === "fpac-naip" ? fpacSource(attrs) : imagerySource(attrs);
    if (!record?.native || !record.acquired) throw Error("Unverified NAIP item.");
    return { id, native: record.native, date: record.acquired, year: +record.acquired.slice(0, 4) };
  }
  const name = text(field("Name"));
  if (upper && name.length > 200) throw Error("Invalid IDEIB raster name.");
  if (source.product === "geonb-ortho" && name.length > 200) throw Error("Invalid GeoNB raster name.");
  if (binding.geoNBYear !== undefined) {
    if (row.Year !== binding.geoNBYear || row.Resolution !== 0.075)
      throw Error("Unexpected GeoNB imagery release.");
    return { id, native: row.Resolution, date: null, year: row.Year };
  }
  const lowPS = field("LowPS");
  if (
    typeof lowPS !== "number" ||
    lowPS <= 0 ||
    (binding.lowPS !== undefined && Math.abs(lowPS - binding.lowPS) > 1e-6)
  )
    throw Error("Unexpected pixel support.");
  if (source.region === "in") {
    text(row.Collection);
    const year = row.Image_Year;
    const size = /^(3|6)(?:-|\s+)inch(?:es)?$/i.exec(text(row.Pixel_Size).trim());
    if (!size || typeof year !== "number") throw Error("Unknown collection.");
    const native = size[1] === "3" ? 0.0762 : 0.1524;
    // Allow nominal spacing or its EPSG:3857 map scale across Indiana
    // (sec latitude ≈ 1.27–1.34), with rounding room. LowPS only checks plausibility.
    const ratio = lowPS / native;
    const nominal = ratio >= 0.99 && ratio <= 1.01;
    const projected = ratio >= 1.24 && ratio <= 1.36;
    return { id, native, date: null, year, conflict: !nominal && !projected };
  }
  const native = source.native;
  if (!native || !source.start || !source.end) throw Error("No fixed release.");
  if (binding.ontario) {
    if (row.Project !== binding.ontario.project) throw Error("Unexpected imagery project.");
    if (binding.ontario.archive) {
      const { StartYear, EndYear, Resolution_m } = row;
      if (
        Resolution_m !== native ||
        typeof StartYear !== "number" ||
        !Number.isInteger(StartYear) ||
        typeof EndYear !== "number" ||
        !Number.isInteger(EndYear) ||
        StartYear > EndYear ||
        StartYear < +source.start.slice(0, 4) ||
        EndYear > +source.end.slice(0, 4)
      )
        throw Error("Unexpected archived imagery release.");
    }
  }
  if (source.region === "nc") {
    // A primary tile name can group compatible tiles, but does not
    // establish a flight day for every pixel within its boundary.
    const match = /^OF6i0_37_000_\d+_(202[0-7])(\d\d)(\d\d)_[a-z0-9]+$/i.exec(name);
    if (!match || sourceDay(row.date).slice(0, 4) !== match[1]) throw Error("Unknown edition.");
    const group = z.iso.date().parse(match.slice(1, 4).join("-"));
    if (group > new Date().toISOString().slice(0, 10)) throw Error("Unknown tile date.");
    return { id, native, date: null, year: +match[1], group };
  }
  const year = source.start.slice(0, 4) === source.end.slice(0, 4) ? +source.start.slice(0, 4) : null;
  return { id, native, date: source.start === source.end ? source.start : null, year };
}

async function revision(
  source: ImageryDelivery,
  binding: Service,
  row: Attributes,
  item: Omit<ImageryItem, "revision">,
  epsg: number,
) {
  // Fingerprint the full projected footprint, not the zoom viewport.
  const input = [
    source.id,
    source.product,
    source.version,
    binding.service,
    epsg,
    item,
    binding.fields.split(",").map((key) => [key, row[key]]),
  ];
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(input)));
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}

const seamFields = [
  "exposureda",
  "exposuredate",
  "exposuredate",
  "dm",
  "imagedate",
  "imagedate",
  "imagedate",
];
function exposure(value: unknown, year: number) {
  if (year >= 2024) return sourceDay(value);
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?: 12:00:00 [AP]M)?$/i.exec(text(value).trim());
  if (!match) throw Error("No exposure day.");
  return z.iso.date().parse([match[3], match[1].padStart(2, "0"), match[2].padStart(2, "0")].join("-"));
}

export function encodeCatalog(catalog: ImageryCatalog) {
  const bytes = new TextEncoder().encode(JSON.stringify(catalog));
  if (bytes.length > 256 * 1024) throw Error("Catalog too large.");
  return bytes;
}

async function addExposures(catalog: ImageryCatalog, transport: Transport) {
  // Share one short, optional budget across the edition's four years.
  const signal = AbortSignal.any([transport.signal, AbortSignal.timeout(2000)]);
  const tilesLimited = catalog.limited;
  const unanswered = new Set(catalog.items.map((i) => i.year!));
  for (const year of unanswered) {
    const fields = seamFields[year - 2020];
    if (!fields) {
      catalog.limited = true;
      continue;
    }
    const service = ncBase + "NC1Map_Ortho_Acquisition_Related/MapServer/" + (year - 2009);
    try {
      const records = await query({ service, fields, where: "1=1" }, catalog.frame, { ...transport, signal });
      const exposures = records.map(({ attributes, geometry }) => {
        const date = exposure(attributes[fields], year);
        if (+date.slice(0, 4) !== year) throw Error("Wrong exposure year.");
        return { date, rings: geometry.rings };
      });
      const next = readImageryCatalog(
        { ...catalog, exposures: catalog.exposures.concat(exposures) },
        catalog.delivery,
        catalog.frame,
      );
      encodeCatalog(next);
      catalog = next;
      // An empty validated layer is complete. A timeout leaves untried years in the set.
      unanswered.delete(year);
    } catch (error) {
      transport.signal.throwIfAborted();
      if (
        error instanceof UpstreamStatus &&
        ([403, 410, 429].includes(error.status) || error.retryAt !== undefined)
      )
        throw error;
      catalog.limited = true;
      if (signal.aborted) break;
    }
  }
  const limits = [...unanswered].sort((a, b) => a - b).map(String);
  if (tilesLimited) limits.unshift("tiles");
  return { catalog, limits: limits.join(",") };
}

export async function loadImageryCatalog(
  source: ImageryDelivery,
  binding: Service,
  frame: ImageryFrame,
  transport: Transport,
  pins?: ImageryPin[],
): Promise<{ catalog: ImageryCatalog; identities?: string; limits?: string; conflicts?: string } | undefined> {
  const records = await query(binding, frame, transport, pins);
  if (pins && records.length !== pins.length) return;
  const all = records.map(({ attributes, geometry }) => {
    const { group, conflict, ...values } = describe(source, binding, attributes);
    return { attributes, group, conflict, item: { ...values, rings: geometry.rings } };
  });
  if (new Set(all.map(({ item }) => item.id)).size !== all.length) throw Error("Duplicate item.");

  const batchSize = 12;
  const validate = async (batch: typeof all, limited: boolean) => {
    const items = await Promise.all(
      batch.map(async ({ item, attributes }) => ({
        ...item,
        revision: await revision(source, binding, attributes, item, frame.epsg),
      })),
    );
    return readImageryCatalog(
      { version: 1, delivery: source.id, frame, items, exposures: [], limited },
      source.id,
      frame,
    );
  };
  // A contradictory primary can withdraw a prior observation. Require the
  // same identity, release and footprint checks even for excluded records.
  const rejected = all.filter((row) => row.conflict);
  for (let i = 0; i < rejected.length; i += batchSize)
    await validate(rejected.slice(i, i + batchSize), false);
  const conflicts = rejected.map((row) => row.item.id).sort((a, b) => a - b).join(",");
  const rows = all.filter((row) => !row.conflict);
  rows.sort(
    (a, b) =>
      a.item.native - b.item.native ||
      (b.item.year ?? 0) - (a.item.year ?? 0) ||
      (b.item.date ?? "").localeCompare(a.item.date ?? "") ||
      a.item.id - b.item.id,
  );
  const selected = rows.slice(0, batchSize);
  const catalog = await validate(selected, selected.length < rows.length);
  if (pins && source.operation === "analysis" && new Set(rows.map((row) => row.group)).size !== 1) return;
  if (!pins && source.region === "nc" && source.operation === "display")
    return addExposures(catalog, transport);
  const identities = !pins && source.product === "usda-naip" && selected.length
    ? await naipRecords(source, binding, selected)
    : undefined;
  return { catalog, identities, conflicts };
}
