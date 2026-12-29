// Use the same inclusive byte budgets for the final build and streamed downloads.
// Only the aerial overview and the fixed first-party bundle have larger allowances.
export function exceedsOfflineLimit(path: string, bytes: number): boolean {
  const mib = path.startsWith("blob:") ? 18 : path === "assets/vendor-field/landscape.js" ? 3 : 2;
  return bytes > mib * 1024 * 1024;
}
