// Enforce this budget both in the bundle build and when saving a study.
// Only the fixed path of the first-party application receives the extra space.
export function offlineAssetLimit(path: string) {
  if (path.startsWith("blob:")) return 18 * 1024 * 1024;
  return (path === "assets/vendor-field/landscape.js" ? 3 : 2) * 1024 * 1024;
}
