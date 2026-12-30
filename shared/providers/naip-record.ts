// Legacy FPAC pins use the high bit. Catalog items always use the
// service-local ID. Each list is ordered by its own response, so compare
// identities by ID, never by a second response's position in that list.
export function readNaipRecords(value: string | null, ids?: readonly number[]) {
  if (value === null) return;
  const invalid = () => Error("Unexpected aerial record identities.");
  if (!ids?.length || ids.length > 12 || value.length > 911) throw invalid();
  const pairs = value.split(",");
  if (pairs.length !== ids.length) throw invalid();
  const records = new Map<number, string>();
  for (const [i, pair] of pairs.entries()) {
    const id = ids[i];
    const match = /^([1-9]\d{0,9})\.([a-f0-9]{64})$/.exec(pair);
    if (!match || +match[1] !== id || id >= 2 ** 32 || id === 2 ** 31 || records.has(id)) throw invalid();
    records.set(id, match[2]);
  }
  return records;
}
