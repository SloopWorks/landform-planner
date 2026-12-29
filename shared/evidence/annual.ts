const yearKey = "X-Landform-Annual-Year";
const itemKey = "X-Landform-Annual-Item";
const releaseKey = "X-Landform-Annual-Release";
const validVersion = /^[A-Za-z0-9][A-Za-z0-9._: -]{0,63}$/;
function releaseForYear(release: string, requested: number) {
  const period = /: *(\d{4})$/.exec(release)?.[1];
  return validVersion.test(release) && (!period || Number(period) === requested);
}

// A year filter alone does not identify an asset. Only pin a unique,
// complete catalog response from the approved image service.
export function annualHeaders(result: unknown, requested: number): Record<string, string> {
  const data = result as {
    features?: { attributes?: Record<string, unknown> }[];
    error?: unknown;
    exceededTransferLimit?: boolean;
  };
  if (data?.error || !Array.isArray(data?.features)) throw Error("Invalid item metadata.");
  const rows = data.features.map((feature) => feature?.attributes);
  if (rows.some((r) => !r || (r.Year != null && r.Year !== requested)))
    throw Error("Conflicting annual metadata.");
  const row = rows[0];
  if (data.exceededTransferLimit || rows.length !== 1 || row?.Year !== requested) return {};
  const item = row.OBJECTID;
  if (typeof item !== "number" || !Number.isSafeInteger(item) || item <= 0) return {};
  const headers: Record<string, string> = { [yearKey]: String(requested), [itemKey]: String(item) };
  if (row.Version != null && row.Version !== "") {
    if (typeof row.Version !== "string" || !releaseForYear(row.Version, requested))
      throw Error("Unexpected annual map release.");
    headers[releaseKey] = row.Version;
  }
  return headers;
}

export function readAnnualProof(headers: Headers, requestedYear: number) {
  const year = headers.get(yearKey),
    id = headers.get(itemKey),
    release = headers.get(releaseKey);
  if (year === null && id === null && release === null) return;
  if (
    year !== String(requestedYear) ||
    !/^\d{4}$/.test(year) ||
    !id ||
    !/^[1-9]\d*$/.test(id) ||
    !Number.isSafeInteger(Number(id)) ||
    (release !== null && !releaseForYear(release, requestedYear))
  )
    throw Error("Unexpected annual map identity.");
  return { year: requestedYear, item: Number(id), ...(release ? { release } : {}) };
}
