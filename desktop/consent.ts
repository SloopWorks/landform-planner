import { desktopOrigin, productionOrigin, type VisionJob } from "../landscape/vision-contract.ts";
import { knownImageCredit } from "../landscape/imagery-credit.ts";
import { model, radarTiming } from "./runner.ts";
import { guideFocus, type GuideJob, type Focus } from "../landscape/capture-guide-contract.ts";

// This function runs in a separate, loopback-only document. The host page never gets the nonce.
function consent(
  api: boolean,
  trusted: string[],
  nonce: string,
  guiding: boolean,
  acceptsCredit: typeof knownImageCredit,
) {
  const id = (s: string) => document.getElementById(s)!;
  const submit = id("submit") as HTMLButtonElement,
    cancel = id("cancel") as HTMLButtonElement;
  const status = (s: string) => (id("status").textContent = s);
  let job: VisionJob | undefined,
    parentOrigin = "",
    busy = false,
    task: AbortController | undefined;
  const photo = id("photo") as HTMLImageElement;
  let generation = 0;
  const focus = id("focus") as HTMLSelectElement;
  let guide: GuideJob | undefined;

  // Read JPEG frame dimensions before asking the browser to allocate pixel storage.
  // A small compressed file can still claim an enormous image.
  function boundedJpeg(src: string) {
    if (
      typeof src !== "string" ||
      src.length > 1_950_000 ||
      !/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(src)
    )
      return false;
    const raw = atob(src.slice(src.indexOf(",") + 1));
    if (!raw.endsWith("\xff\xd9")) return false;
    const word = (at: number) => raw.charCodeAt(at) * 256 + raw.charCodeAt(at + 1);
    let pos = 2,
      frame = false,
      comment: string | undefined;
    while (pos + 4 < raw.length && raw.charCodeAt(pos) === 0xff) {
      while (raw.charCodeAt(pos) === 0xff) pos++;
      const marker = raw.charCodeAt(pos++),
        length = word(pos);
      if (length < 2 || pos + length > raw.length) return false;
      // Stop at the first scan. A second header comment makes the credit ambiguous.
      if (marker === 0xda)
        return frame && { credit: comment && acceptsCredit(comment) ? comment : "" };
      if (marker === 0xfe) comment = comment === undefined ? raw.slice(pos + 2, pos + length) : "";
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        const height = word(pos + 3),
          width = word(pos + 5);
        if (frame || length < 8 || !width || !height || Math.max(width, height) > 1024) return false;
        frame = true;
      }
      pos += length;
    }
    return false;
  }

  async function preview(data: VisionJob | undefined, sender: string, file?: File) {
    if (busy || job) return;
    const current = ++generation;
    submit.disabled = submit.hidden = true;
    photo.hidden = true;
    photo.removeAttribute("src");
    if (file && file.size > 2_100_000) {
      status("Choose a Landform job under 2.1 MB.");
      return;
    }
    status("Checking the image and grid…");
    try {
      if (file) data = JSON.parse(await file.text());
      if (current !== generation) return;
      if (!data || data.version !== 1) throw Error();
      const jpeg = boundedJpeg(data.image);
      if (
        !jpeg ||
        ![data.cells, data.soils, data.rocks].every((items) => Array.isArray(items) && items.length <= 144) ||
        (data.atlas !== undefined && (!Array.isArray(data.atlas) || data.atlas.length > 12)) ||
        !data.cells.length
      )
        throw Error();
      const details = JSON.stringify({ ...data, image: "Shown above" }, null, 2);
      photo.src = data.image;
      await photo.decode();
      if (current !== generation) return;
      if (
        !photo.naturalWidth ||
        !photo.naturalHeight ||
        Math.max(photo.naturalWidth, photo.naturalHeight) > 1024
      )
        throw Error();
      // Bind the payload and its reply destination only after this preview has loaded.
      job = data;
      parentOrigin = sender;
      photo.hidden = false;
      if (jpeg.credit) id("image-credit").textContent = "Image credit reported by the file · " + jpeg.credit;
      id("count").textContent =
        data.cells.length +
        (data.cells.length === 1 ? " grid center · " : " grid centers · ") +
        data.soils.length +
        (data.soils.length === 1 ? " soil record · " : " soil records · ") +
        data.rocks.length +
        (data.rocks.length === 1 ? " rock unit" : " rock units") +
        (data.atlas?.length ? " · " + data.atlas.length + " whole-study atlas summaries" : "");
      id("radar-day").hidden = !data.atlas?.some((f) => f?.source === "NASA OPERA S1");
      id("data").textContent = details;
      id("inspect").hidden = false;
      id("file-warning").hidden = !!sender;
      status("Review this image and the included measurements before sending.");
      submit.hidden = false;
      submit.disabled = false;
      cancel.hidden = false;
      id("file").hidden = true;
    } catch {
      if (current !== generation) return;
      photo.removeAttribute("src");
      status("Choose a valid Landform job with a readable JPEG up to 1024 × 1024 pixels.");
    }
  }
  window.addEventListener("message", (event) => {
    if (!window.opener || event.source !== window.opener || event.origin !== origin) return;
    if (event.data?.type === "landform-cancel") {
      generation++;
      task?.abort();
      window.close();
      return;
    }
    if (guiding) {
      if (guide || event.data?.type !== "landform-guide-job") return;
      const summary = event.data.summary;
      if (summary !== null && (!summary || typeof summary !== "object")) return;
      parentOrigin = event.origin;
      focus.value = summary ? "gaps" : "photos";
      const update = () => {
        guide = { version: 1, summary, focus: focus.value as Focus };
        id("data").textContent = JSON.stringify(guide, null, 2);
      };
      focus.onchange = update;
      update();
      id("inspect").hidden = submit.hidden = cancel.hidden = submit.disabled = false;
      status("Review the exact summary below before sending.");
      return;
    }
    if (event.data?.type !== "landform-grid" || job) return;
    void preview(event.data.job, event.origin);
  });
  const origin = trusted.find((candidate) => encodeURIComponent(candidate) === location.hash.slice(1));
  if (window.opener && origin)
    window.opener.postMessage({ type: guiding ? "landform-guide-ready" : "landform-ready" }, origin);
  if (!guiding)
    id("file").onchange = (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (file) void preview(undefined, "", file);
    };
  cancel.onclick = () => {
    generation++;
    task?.abort();
    if (window.opener) window.close();
    else location.reload();
  };
  submit.onclick = async () => {
    if ((!job && !guide) || busy) return;
    if (guiding) focus.disabled = true;
    busy = submit.disabled = true;
    task = new AbortController();
    status(
      guiding
        ? "Choosing lessons… Keep this window open."
        : "Reading the image with " + (api ? "OpenAI" : "Codex") + "… Keep this window open.",
    );
    try {
      const res = await fetch(guiding ? "/guide" : "/review", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Review": nonce },
        body: JSON.stringify(guide ?? job),
        signal: task.signal,
      });
      const body = await res.json();
      if (!res.ok) throw Error(body.error || "Review unavailable.");
      if (guiding) {
        if (window.opener && !window.opener.closed) {
          window.opener.postMessage({ type: "landform-guide-result", plan: body }, parentOrigin);
          status("Return to Site model for your three lessons.");
        } else status("The planner closed. Reopen Site model to start again.");
        submit.hidden = true;
        cancel.textContent = "Close";
        return;
      }
      const a = id("save") as HTMLAnchorElement;
      a.href = URL.createObjectURL(new Blob([JSON.stringify(body)], { type: "application/json" }));
      a.hidden = false;
      if (parentOrigin && window.opener && !window.opener.closed) {
        window.opener.postMessage({ type: "landform-result", report: body }, parentOrigin);
        status("Review complete. Return to the planner to see the map.");
      } else status("Save the result. In the planner, choose Import result for the same prepared image.");
      submit.hidden = true;
      cancel.textContent = "Close";
      id("result").textContent = body.prediction.summary;
    } catch (e) {
      if (guiding) focus.disabled = false;
      status(e instanceof Error ? e.message : "Review failed. Please retry.");
      submit.disabled = false;
    } finally {
      busy = false;
    }
  };
}

export function consentPage(nonce: string, api: boolean, guiding = false) {
  const origins = [productionOrigin, "http://127.0.0.1:8789", "http://localhost:8789"];
  const title = guiding ? "Plan a site capture" : "Review image for OpenAI";
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · Landform</title>
 <style nonce="${nonce}">*{box-sizing:border-box}body{margin:0 auto;padding:24px;max-width:660px;background:#f7f9f5;color:#18392e;font:15px/1.48 system-ui}h1{font:600 30px Georgia;margin:12px 0}p{margin:10px 0}img{width:100%;max-height:44vh;object-fit:contain;background:#1f3535;border-radius:6px}small{color:#4c6257}button,a{display:inline-block;border-radius:6px;border:none;background:#184f41;color:white;font-weight:bold;text-decoration:none;cursor:pointer;padding:12px 16px;margin:8px 6px 4px 0}button:disabled{opacity:.6}#cancel{background:#dde8dd;color:#18392e}pre{white-space:pre-wrap;max-height:24em;overflow:auto}select{display:block;font:inherit;width:100%;padding:10px;margin:6px 0}#status{font-weight:600}details{margin:10px 0}[hidden]{display:none!important}</style>
 <main><small>Landform Planner · ${desktopOrigin}</small><h1>${title}</h1>
 <p>${api ? "Responses API · uses the local API key and API billing" : "Codex · uses this computer’s signed-in account"} · ${model}</p>
 ${
   guiding
     ? `
 <p>Choose a goal for three suggested lessons. OpenAI receives the goal and the summary shown here. Photos, video, coordinates and model geometry stay on this device. This request uses account quota.</p>
 <p id="status" role="status">Waiting for Site model.</p>
 <div id="inspect" hidden><label>Goal<select id="focus">${Object.entries(guideFocus)
   .map(([key, value]) => `<option value="${key}">${value}</option>`)
   .join("")}</select></label>
 <pre id="data"></pre></div>`
     : `
 <img id="photo" hidden alt="The masked aerial grid to be sent"><p id="image-credit"></p><p id="count"></p>
 <p id="radar-day" hidden>${radarTiming}</p>
 <details id="inspect" hidden><summary>Inspect included data</summary><pre id="data"></pre></details>
 <p>OpenAI receives the image, selected source attributes and terrain measurements. The image itself may identify the location. This review uses account quota.</p>
 <p id="file-warning">Only open files you exported from Landform Planner. The JPEG is sent unchanged. Images from other sources can contain hidden location metadata.</p>
 <input type="file" id="file" accept=".json,application/json" aria-label="Open a landscape job">
 <p id="status" role="status">Waiting for Landform Planner, or choose an exported job.</p>
 <p id="result"></p>`
 }<button id="submit" hidden disabled>Send to OpenAI</button><a hidden id="save" download="landform-result.json">Save result</a><button id="cancel" hidden>Cancel</button>
 </main><script nonce="${nonce}">(${consent.toString()})(${api},${JSON.stringify(origins)},${JSON.stringify(nonce)},${guiding},${knownImageCredit.toString()})</script></html>`;
}
