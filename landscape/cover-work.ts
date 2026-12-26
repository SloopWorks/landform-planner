/** Cooperatively split CPU-bound reprojection and polygon clipping so the map
 * remains interactive, including on slower mobile devices. */
export function workSlice(signal: AbortSignal) {
  let until = performance.now() + 10;
  return () => {
    signal.throwIfAborted();
    if (performance.now() < until) return;
    return new Promise<void>((resolve) => setTimeout(resolve, 0)).then(() => {
      signal.throwIfAborted();
      until = performance.now() + 10;
    });
  };
}
