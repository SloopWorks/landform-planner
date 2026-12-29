// A revoked or superseded image must not be recovered from a local copy.
// An ordinary service timeout or outage may still use a current overview.
export function imageryStopped(error: unknown): boolean {
  const failure = error as { name?: string; reason?: string; status?: number } | undefined;
  return failure?.name === "AbortError" || failure?.reason === "denied" || failure?.reason === "retired" ||
    failure?.status === 401 || failure?.status === 403 || failure?.status === 410;
}
