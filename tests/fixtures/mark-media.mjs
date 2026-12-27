// A fixed synthetic clip avoids MediaRecorder returning only a header when
// the map is busy rendering in software. No encoder is required at test time.
// ffmpeg -f lavfi -i color=c=0x245e49:s=64x36:r=10:d=0.8 -an -fflags +bitexact
//   -flags:v +bitexact -map_metadata -1 -c:v libvpx -f webm pipe:1 | base64
const clip =
  "GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwH/////////EU2bdKtNu4tTq4QVSalmU6yBoU27" +
  "i1OrhBZUrmtTrIG7TbuMU6uEElTDZ1OsggEI7AEAAAAAAABoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" +
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" +
  "AAAVSalmlSrXsYMPQkBNgIRMYXZmV0GETGF2ZhZUrmvIrgEAAAAAAAA/14EBc8WIAAAAAAAAAAGcgQAitZyDdW5kiIEA" +
  "hoVWX1ZQOIOBASPjg4QF9eEA4JCwgUC6gSSagQJVsIRVuYEBElTDZ6xzc6ljwItjxYgAAAAAAAAAAWfImEWjh0VOQ09E" +
  "RVJEh4tMYXZjIGxpYnZweB9DtnVA4eeBAKO1gQAAgLACAJ0BKkAAJAAARwiFhYiFhIgCAgAGjla50+hNmQD+/YQQ//+v" +
  "R//56P//PR/nAACjloEAZADRAQAFEKwAGAAYWC/0AAiMAACjloEAyADRAQAFEKwAGAAYWC/0AAiMAACjloEBLADRAQAF" +
  "EKwAGAAYWC/0AAiMAACjloEBkADRAQAFEKwAGAAYWC/0AAiMAACjloEB9ADRAQAFEKwAGAAYWC/0AAiMAACjloECWADR" +
  "AQAFEKwAGAAYWC/0AAiMAACjlYECvACxAQAFEBAUYABhYL/QACIwAA==";

export async function fieldFiles(page) {
  const image = await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 36;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ddbf82";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const png = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    return [...new Uint8Array(await png.arrayBuffer())];
  });
  return [
    { name: "test-image.png", mimeType: "image/png", buffer: Buffer.from(image) },
    { name: "test-video.webm", mimeType: "video/webm", buffer: Buffer.from(clip, "base64") },
  ];
}
