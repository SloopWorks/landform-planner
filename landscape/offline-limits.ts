// Apply the same budget to built scripts and the streamed offline download.
// Only the study's aerial overview can use the larger blob allowance.
export function exceedsOfflineLimit(path: string, bytes: number): boolean {
  return bytes > (path.startsWith("blob:") ? 18 : 2) * 1024 * 1024;
}
