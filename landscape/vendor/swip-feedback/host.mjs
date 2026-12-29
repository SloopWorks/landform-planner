/**
 * The application supplies an already verified, single-adult storage namespace.
 * Never pass origin-wide localStorage or share this capability between users.
 * No storage or submit capability is granted by a feed.
 * @param {{feed: {product:string,channel:string,name?:string,releases:object[]},
 * product:string,channel:string,installed:number,
 * submit?:(form:FormData,signal:AbortSignal)=>Promise<unknown>,
 * storage?:{get(key:string):string|undefined,set(key:string,value:string):void,delete(key:string):void},
 * remember?:boolean,now?:()=>number}} options
 */
export function createSession({feed, product, channel, installed, storage, submit,
                              remember = false, now = Date.now}) {
  if (typeof product !== "string" || !product || !channel || feed.product !== product || feed.channel !== channel ||
      !Number.isSafeInteger(installed) || installed < 1 || !Array.isArray(feed.releases)) {
    throw new Error("Feedback scope mismatch");
  }
  const key = JSON.stringify(["swip-feedback-v1", product, channel]);
  const token = /^rpt_[a-f0-9]{32}$/;
  const controller = new AbortController();
  const {signal} = controller;
  let saved;
  try { saved = JSON.parse(storage?.get(key) || "{}"); } catch { /* memory only */ }
  let seen = saved?.seen;
  const canRemember = remember && product.toLowerCase() !== "pickedplate";
  const retained = Array.isArray(saved?.receipts) ? saved.receipts : [];
  const records = canRemember ? retained.filter(r => typeof r?.id === "string" && token.test(r.id) &&
    Number.isSafeInteger(r.at) && r.at <= now() && now() - r.at < 30 * 86400000).slice(-20) : [];
  const persist = () => storage?.set(key, JSON.stringify({seen, receipts:records}));
  if (records.length !== retained.length) {
    try { persist(); } catch { /* expired records are never shown */ }
  }
  const releases = feed.releases.slice(0,20).filter(entry =>
    Number.isSafeInteger(entry?.build) && entry.build > 0 && entry.build <= installed &&
    [entry.id, entry.date, entry.version, entry.notes].every(text => typeof text === "string" && text.trim()) &&
    entry.notes.length <= 4000);
  const latest = releases[0];
  const notice = latest?.build === installed && /^[1-9][0-9]*$/.test(latest.id) &&
    latest.id !== seen ? latest.id : null;
  const config = {product, channel, name:feed.name, build:installed, releases,
    receipts:records.map(r => r.id), showNavigation:true};
  if (typeof submit === "function") {
    config.submit = async (form, viewSignal) => {
      const active = AbortSignal.any([signal, viewSignal]);
      active.throwIfAborted();
      const result = await submit(form, active);
      active.throwIfAborted();
      return result;
    };
    config.onReceipt = id => {
      if (!canRemember || signal.aborted || !token.test(id) || config.receipts.includes(id)) return;
      records.push({id,at:now()});
      if (records.length > 20) records.shift();
      config.receipts = records.map(r => r.id);
      persist();
    };
  }
  return {
    config, signal, get notice() { return seen === notice ? null : notice; },
    dismiss() {
      if (signal.aborted || !notice) return;
      seen = notice;
      try { persist(); } catch { /* read state is optional */ }
    },
    revoke() {
      controller.abort();
      records.length = config.receipts.length = 0;
      try { storage?.delete(key); } catch { /* View and capabilities are already revoked. */ }
    },
  };
}

/** Inject only reviewed static release data. No submission capability in a packaged preview. */
export function renderPreview(template, feed) {
  if (!template.includes("<!--CONFIG-->") || "receipts" in feed || "submit" in feed) {
    throw new Error("Expected a static release feed");
  }
  const {config} = createSession({feed, product:feed.product, channel:feed.channel, installed:feed.build});
  const json = JSON.stringify(config).replaceAll("<", "\\u003c");
  return template.replace("<!--CONFIG-->", () => "<script>window.feedbackConfig="+json+"</script>");
}

/** Same-origin browser transport. All authorization is rechecked by the host server. */
export async function submitFeedback(form, signal, session = "") {
  const response = await fetch("/feedback/report", {
    method:"POST", body:form, signal, credentials:"same-origin", mode:"same-origin",
    redirect:"error", cache:"no-store", referrerPolicy:"no-referrer",
    headers:{"X-Feedback-Action":"submit", ...(session && {"X-Feedback-Session":session})},
  });
  if (session && [401,403].includes(response.status)) throw new DOMException("Session expired", "NotAllowedError");
  if (session && response.status >= 400 && response.status < 500 && ![408,425,429].includes(response.status))
    throw new DOMException("Report rejected", "DataError");
  if (!response.ok) throw new Error("Feedback unavailable");
  return response.json();
}

/**
 * Open the bundled editor as a native modal. The same-origin frame is trusted
 * application code. It isolates styles and keyboard events from the host.
 * Pass only the pinned template and host-authored options, never remote HTML.
 * @param {{template:string,session:ReturnType<typeof createSession>,trigger?:HTMLElement,
 * view?:"feedback"|"updates",accent?:"ocean"|"forest",
 * categories?:Record<"areas"|"bug"|"feedback",Record<string,string>>,
 * privacyHint?:string,simulate?:boolean,updatesUnavailable?:boolean,onRead?:()=>void,onClose?:()=>void}} options
 */
export function openFeedback({template, session, trigger = document.activeElement,
                              view = "feedback", accent = "forest", categories = undefined,
                              privacyHint = "", simulate = false, updatesUnavailable = false,
                              onRead = () => {}, onClose = () => {}}) {
  session.signal.throwIfAborted();
  if (!template.includes("<!--CONFIG-->")) throw new Error("Missing editor");
  const dialog = document.createElement("dialog");
  const frame = document.createElement("iframe");
  dialog.className = "swip-feedback";
  dialog.setAttribute("aria-label", "Feedback & updates");
  dialog.style.cssText = "position:fixed;inset:0;margin:0 0 0 auto;width:min(100%,444px);height:100%;max-height:100%;max-width:none;border:0;padding:0;overflow:hidden";
  frame.title = "Feedback & updates";
  frame.style.cssText = "display:block;width:100%;height:100%;border:0";
  frame.referrerPolicy = "no-referrer";
  function close() {
    session.signal.removeEventListener("abort",close);
    window.removeEventListener("pagehide",close);
    frame.contentWindow?.disposeFeedback?.();
    delete frame.feedbackConfig;
    dialog.close();
    dialog.remove();
    if (trigger?.isConnected) trigger.focus({preventScroll:true});
    onClose();
  }
  frame.feedbackConfig = {
    ...session.config, view, accent, categories, privacyHint, simulate, close,
    unread:!!session.notice, updatesUnavailable,
    onRead() {
      session.dismiss();
      onRead();
    },
  };
  // Keep functions and private data out of srcdoc. Untrusted release values
  // reach only the editor's text rendering and bounded PNG reader.
  frame.srcdoc = template.replace("<!--CONFIG-->",
    "<script>window.feedbackConfig=window.frameElement.feedbackConfig</script>");
  dialog.oncancel = event => { event.preventDefault(); close(); };
  dialog.onclose = () => { if (dialog.isConnected) close(); };
  session.signal.addEventListener("abort",close,{once:true});
  window.addEventListener("pagehide",close,{once:true});
  dialog.append(frame);
  document.body.append(dialog);
  dialog.showModal();
  return close;
}
