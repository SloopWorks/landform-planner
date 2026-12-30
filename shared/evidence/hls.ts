const scene =
  /^HLS\.S30\.(T(?:0[1-9]|[1-5]\d|60)[C-HJ-NP-X][A-HJ-NP-Z]{2})\.(20\d{2})(\d{3})T(?:[01]\d|2[0-3])[0-5]\d[0-5]\d\.v2\.0$/;

// An HLS S30 item identifies its UTC acquisition by year and day of year.
export function sceneInfo(id: unknown) {
  const match = typeof id === "string" && scene.exec(id);
  if (!match || +match[2] < 2016) return;
  const day = Date.UTC(+match[2], 0, +match[3]);
  if (day > Date.now()) return;
  const date = new Date(day).toISOString().slice(0, 10);
  return date.startsWith(match[2] + "-") ? { tile: match[1], date } : undefined;
}

export function sceneDate(id: unknown) {
  return sceneInfo(id)?.date;
}
