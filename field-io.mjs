import proj4 from "proj4";
import { parseShp, parseDbf } from "shpjs";
import writeShape from "@mapbox/shp-write/src/write.js";
import { unzipSync, zipSync, strToU8, strFromU8 } from "fflate";

proj4.defs(
  "EPSG:6543",
  "+proj=lcc +lat_1=36.1666666667 +lat_2=34.3333333333 +lat_0=33.75 +lon_0=-79 +x_0=609601.2192024384 +y_0=0 +ellps=GRS80 +units=us-ft +no_defs",
);
export function transform(site) {
  const d = site.dataset;
  if (d?.toGeographic && d?.toLocal)
    return { toGeo: d.toGeographic, toLocal: d.toLocal };
  if (!d?.extent || !d.crs) return null;
  try {
    const conv = proj4(d.crs, "EPSG:4326");
    const [west, , east, north] = d.extent;
    const scale = (east - west) / d.width;
    return {
      toGeo: (x, y) => conv.forward([west + x * scale, north - y * scale]),
      toLocal: (lon, lat) => {
        const [x, y] = conv.inverse([lon, lat]);
        return [(x - west) / scale, (north - y) / scale];
      },
    };
  } catch {
    return null;
  }
}
export function download(name, content, type) {
  const href = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement("a");
  a.href = href;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(href), 30000);
}
function unpack(bytes) {
  let total = 0,
    count = 0;
  return unzipSync(bytes, {
    filter: (file) => {
      if (
        !/\.(?:shp|prj|dbf|kml)$/i.test(file.name) ||
        /__MACOSX/.test(file.name)
      )
        return false;
      total += file.originalSize;
      if (++count > 256 || total > 32 * 1024 * 1024)
        throw Error("Crop the file to the fields you need and try again.");
      return true;
    },
  });
}
function kmlFeatures(text) {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.querySelector("parsererror"))
    throw Error("The KML file contains invalid XML.");
  const features = [];
  for (const place of doc.getElementsByTagNameNS("*", "Placemark")) {
    const properties = {
      name:
        place.getElementsByTagNameNS("*", "name")[0]?.textContent ||
        "Field feature",
    };
    for (const type of ["Point", "LineString", "Polygon"])
      for (const geometry of place.getElementsByTagNameNS("*", type)) {
        const rings = Array.from(
          geometry.getElementsByTagNameNS("*", "coordinates"),
          (tag) =>
            tag.textContent
              .trim()
              .split(/\s+/)
              .map((pair) => pair.split(",").slice(0, 2).map(Number)),
        );
        if (rings.length)
          features.push({
            type: "Feature",
            properties,
            geometry: {
              type,
              coordinates:
                type === "Polygon"
                  ? rings
                  : type === "Point"
                    ? rings[0][0]
                    : rings[0],
            },
          });
      }
  }
  return features;
}
function flatten(value, properties = {}) {
  if (!value) return [];
  if (value.type === "FeatureCollection")
    return value.features.flatMap((f) => flatten(f));
  if (value.type === "Feature")
    return flatten(value.geometry, value.properties || {});
  if (value.type === "GeometryCollection")
    return value.geometries.flatMap((g) => flatten(g, properties));
  if (value.type?.startsWith("Multi"))
    return value.coordinates.flatMap((coords) =>
      flatten({ type: value.type.slice(5), coordinates: coords }, properties),
    );
  return [{ type: "Feature", properties, geometry: value }];
}
export async function read(file) {
  if (!file || file.size > 12 * 1024 * 1024)
    throw Error("Choose a field file smaller than 12 MB.");
  const ext = file.name.split(".").pop().toLowerCase();
  if (ext === "kml") return kmlFeatures(await file.text());
  if (ext === "json" || ext === "geojson")
    return flatten(JSON.parse(await file.text()));
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (ext === "shp") return parseShp(bytes).flatMap((g) => flatten(g));
  if (ext !== "zip" && ext !== "kmz")
    throw Error("Choose GeoJSON, KML, KMZ or a shapefile.");
  const all = unpack(bytes),
    files = new Map(
      Object.entries(all).map(([key, value]) => [key.toLowerCase(), value]),
    );
  const features = [];
  for (const [name, data] of files)
    if (name.endsWith(".shp")) {
      const prefix = name.slice(0, -4),
        prj = files.get(prefix + ".prj");
      const definition = prj && strFromU8(prj);
      if (definition) proj4(definition);
      const fields = files.has(prefix + ".dbf")
        ? parseDbf(files.get(prefix + ".dbf"))
        : [];
      parseShp(data, definition).forEach((g, i) =>
        features.push(...flatten(g, fields[i])),
      );
    }
  if (features.length) return features;
  return [...files]
    .filter(([name]) => name.endsWith(".kml"))
    .flatMap(([, data]) => kmlFeatures(strFromU8(data)));
}
const xml = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&apos;",
      })[c],
  );
export async function exportRoutes(site, name, routes) {
  const conv = transform(site);
  if (!conv) {
    if (!routes.some(r => r.points.length)) throw Error("Draw or calculate a design first.");
    const metric = globalThis.LandformFieldUnits?.isMetric() === true;
    const fields = [...new Set(routes.flatMap(route => Object.keys(route.properties || {})))].filter(key => key !== "name");
    const csv = values => values.map(value => {
      const text = value == null ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
      return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"','""') + '"' : text;
    }).join(",");
    const rows = [csv(["feature","point","east_ft","south_ft",...(metric ? ["east_m","south_m"] : []),"name",...fields])];
    routes.forEach((route,index) => route.points.forEach(([x,y],point) => {
      rows.push(csv([index+1,point+1,x,y,...(metric ? [x*.3048,y*.3048] : []),
        route.name || name+" "+(index+1),...fields.map(key=>route.properties?.[key])]));
    }));
    download(name + "-local-feet.csv", rows.join("\r\n"), "text/csv");
    return;
  }
  const features = routes
    .filter((r) => r.points.length)
    .map((r, i) => {
      const coords = r.points.map((p) => conv.toGeo(...p));
      return {
        type: "Feature",
        properties: { name: r.name || name + " " + (i + 1), ...r.properties },
        geometry:
          coords.length === 1
            ? { type: "Point", coordinates: coords[0] }
            : { type: "LineString", coordinates: coords },
      };
    });
  if (!features.length) throw Error("Draw or calculate a design first.");
  const geo = { type: "FeatureCollection", features };
  const archive = {};
  for (const type of ["Point", "LineString"]) {
    const records = features.filter((f) => f.geometry.type === type);
    if (!records.length) continue;
    const point = type === "Point",
      stem = point ? "points" : "lines";
    const shapes = records.map((f) =>
      point ? f.geometry.coordinates : [f.geometry.coordinates],
    );
    writeShape(
      records.map((f) => f.properties),
      point ? "POINT" : "POLYLINE",
      shapes,
      (err, files) => {
        if (err) throw err;
        for (const ext of ["shp", "shx", "dbf"])
          archive[stem + "." + ext] = new Uint8Array(files[ext].buffer);
        archive[stem + ".prj"] = strToU8(files.prj);
      },
    );
  }
  const places = features.map((f) => {
    const { type, coordinates } = f.geometry;
    const coords = type === "Point" ? [coordinates] : coordinates;
    return (
      "<Placemark><name>" +
      xml(f.properties.name) +
      "</name><ExtendedData>" +
      Object.entries(f.properties).filter(([key,value]) => key !== "name" && value != null)
        .map(([key,value]) => '<Data name="' + xml(key) + '"><value>' + xml(value) + '</value></Data>').join("") +
      "</ExtendedData><" +
      type +
      "><coordinates>" +
      coords.map((c) => c.join(",")).join(" ") +
      "</coordinates></" +
      type +
      "></Placemark>"
    );
  });
  archive[name + ".kml"] = strToU8(
    '<kml xmlns="http://www.opengis.net/kml/2.2"><Document>' +
      places.join("") +
      "</Document></kml>",
  );
  archive[name + ".geojson"] = strToU8(JSON.stringify(geo));
  download(name + ".zip", zipSync(archive), "application/zip");
}
