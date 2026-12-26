export const photonEndpoint = "https://photon.komoot.io/api/";
const attribution = "Photon · OpenStreetMap";

export function photonResults(value) {
  if (!Array.isArray(value?.features)) return null;
  const results = [];
  const pins = new Set();
  for (const feature of value.features.slice(0, 10)) {
    const { coordinates, type } = feature?.geometry ?? {};
    if (type !== "Point" || !Array.isArray(coordinates)) continue;
    const [lon, lat] = coordinates;
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    const key = String(lon) + "," + lat;
    if (pins.has(key)) continue;
    pins.add(key);
    const props = feature.properties ?? {};
    const fields = [props.name, props.street && [props.housenumber, props.street].filter(Boolean).join(" "),
      props.city ?? props.district ?? props.county, props.state, props.postcode, props.country];
    const label = [...new Set(fields.filter(value => typeof value === "string" && value))].join(", ").slice(0, 220);
    const detail = props.housenumber ? "Address" :
      props.street || props.type === "street" ? "Street location" : "Place location";
    results.push({ lat, lon, name: label || (lat.toFixed(5) + ", " + lon.toFixed(5)), detail, source: attribution });
    if (results.length >= 6) break;
  }
  return results;
}
