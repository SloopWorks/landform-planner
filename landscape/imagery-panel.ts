import { hasImageryFilter } from "./imagery-choice.ts";
import {
  describeObservation, exposureOptions, flight, imageryAcknowledgements, imageryReferences, metres, tileDate, unknownExposure,
} from "./imagery-inspect.ts";
import { sampling } from "./imagery-window.ts";
import { coveragePercent as percent } from "./markup.ts";
import type { ImagerySession } from "./imagery-session.ts";
import type { ImageContributor, ImageryBudget, ImageryPreference } from "./imagery-types.ts";

const byId = <E extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as E;
const input = (id: string) => byId<HTMLInputElement>(id);
const select = (id: string) => byId<HTMLSelectElement>(id);
const day = 86_400_000;
const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function write(id: string, value: string) {
  const element = byId(id);
  if (element.textContent !== value) element.textContent = value;
}

function available(budget: ImageryBudget) {
  return !budget.stopped && budget.requests > 0 && budget.remaining > 0;
}

function remaining(budget: ImageryBudget) {
  if (!available(budget)) return "no further reads";
  const mib = Math.floor(100 * budget.remaining / 2 ** 20) / 100;
  return budget.requests + (budget.requests === 1 ? " read" : " reads") + " and " + (mib || "<0.01") + " MiB left";
}

export function appendImageryAttribution(container: HTMLElement, credit: string) {
  for (const ref of imageryReferences(credit)) {
    const terms = document.createElement("span");
    terms.className = "imagery-terms";
    for (const [name, url] of [["Source", ref.source], ["License", ref.license]]) {
      const link = document.createElement("a");
      link.textContent = name;
      link.href = url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.setAttribute("aria-label", ref.name + " " + name.toLowerCase());
      if (terms.childElementCount) terms.append(" · ");
      terms.append(link);
    }
    container.append(" ", terms);
  }
}

function summarize(session: ImagerySession) {
  const { choice, context, items, preference, view, analysisVisible } = session;
  const { dataset } = context;
  const original = dataset.aerial
    ? (context.satellite ? "Sentinel-2 overview · " + (dataset.aerialDate || "Date unknown") :
      "Original overview · " + tileDate(dataset.aerialDate))
    : "No original image";
  if (dataset.aerial && !context.satellite && context.overviewAlpha !== true && (session.original || !view)) {
    return [original, "Visual reference only. The original has no verified coverage mask."];
  }
  if (session.original && dataset.aerialClipped)
    return [original, "Visual reference only. New evidence has changed the verified coverage."];
  if (session.original) return [original, "Showing the starting view. Choose a priority or acquisition to preview loaded images."];
  if (analysisVisible && view?.url) return [
    view.label,
    percent(analysisVisible.covered, analysisVisible.total) + " valid four-band samples in the outline. " +
    "Relative greenness only. Use Property atlas → Fields for calibrated indices.",
  ];
  if (!items.length && view && preference.priority !== "analysis") return [
    "No matching image", "No eligible samples for this view. Search again or change the filter.",
  ];
  if (!items.length && preference.priority !== "analysis") return [
    original, "No dated images in this study.",
  ];
  if (view?.zoomLabel) return [
    view.zoomLabel, "No matching preview centers. Zoom to check mapped coverage. Gaps show terrain.",
  ];
  const contributors = items.filter((_, i) => choice.selected[i]);
  const [only] = contributors;
  const label = contributors.length === 1 && view?.url !== null
    ? (only.label ?? only.id) + " · " + (only.days && preference.date || flight(only))
    : view?.label ?? original;
  const clear = choice.clear || contributors.some(item => item.classes)
    ? " · " + percent(choice.clear, choice.total) + " classified clear"
    : "";
  const coverage = choice.total && preference.priority !== "analysis"
    ? percent(choice.covered, choice.total) + " of preview samples inside the outline are valid" + clear + ". "
    : "";
  const tip = preference.priority === "analysis" && session.analysis && !analysisVisible
    ? " Choose Best available coverage to see the loaded four-band view." : "";
  return [label, coverage + choice.reason + tip];
}

function describeGrid({ context, analysisVisible, view, grid }: ImagerySession) {
  if (analysisVisible && view?.url) {
    const { width, height, columns, rows } = analysisVisible.frame;
    const spacing = Math.max(width / columns, height / rows) * 0.3048;
    return "Four-band grid · " + metres(spacing) + " per sample. No zoom requests.";
  }
  if (!view && context.dataset.aerial) return "Original overview · " + metres(context.overviewNative) +
    " at source · " + metres(context.overviewSampling) + " delivered.";
  if (!view?.url) return "No imagery shown for this choice.";
  return "Preview grid · " + metres(sampling(grid)) + " per sample. Zoom can reveal finer imagery.";
}

function describeEvidence(session: ImagerySession) {
  const { items, choice, reports, analysisVisible, context } = session;
  const result = document.createDocumentFragment();
  function line(text: string, heading = false) {
    const el = document.createElement(heading ? "h4" : "p");
    el.textContent = text;
    result.append(el);
    return el;
  }
  if (session.original) {
    line(context.dataset.aerialCredit || "No original imagery.");
  }
  if (analysisVisible) {
    const { source, covered, total, credit } = analysisVisible;
    line(source);
    line(covered + " of " + total + " four-band sample centers inside the outline. " + credit);
  }
  line("Search history", true);
  for (const report of reports) line(report);
  if (context.satellite && !context.satellite.start) line("The initial Sentinel-2 search requested the previous 370 days.");
  if (!reports.length) line("No completed catalog checks.");
  const preview = !session.original && session.preference.priority !== "analysis";
  items.forEach((item, i) => {
    const selected = choice.selected[i];
    const heading = !preview ? "Loaded" : selected ? "Preview selection" : "Preview alternative";
    line(heading + " · " + item.id, true);
    const description = line(describeObservation(item));
    appendImageryAttribution(description, item.credit);
    if (!session.original) line(choice.reasons[i]);
    if (!preview) return;
    if (choice.valid[i]) line("Preview samples inside the outline · " +
      percent(choice.valid[i], choice.total) + " eligible · " + percent(selected, choice.total) + " selected.");
    if (selected && item.days) {
      const dates = new Set<string>();
      for (let index = 0; index < choice.source.length; ++index) {
        if (choice.source[index] === i)
          dates.add(item.days.labels[item.days.index[index] - 1] ?? "Unknown day");
      }
      line("Preview flight days · " + [...dates].sort().join(", "));
    }
  });
  const notices = imageryAcknowledgements(items.map(item => item.id), context.overviewService);
  if (notices.length) line("Source credits", true);
  for (const notice of notices) line(notice);
  byId("imagery-evidence").replaceChildren(result);
}

// The displayed crop can include a flight or date that never won a
// preview cell. Keep its evidence separate from the whole-outline counts.
function describeZoom(items?: ImageContributor[]) {
  const zoom = byId("imagery-zoom-evidence");
  zoom.replaceChildren();
  if (!items?.length) return;
  const heading = document.createElement("h4");
  heading.textContent = "Zoom window";
  zoom.append(heading);
  const line = (text: string) => {
    const p = document.createElement("p");
    p.textContent = text;
    zoom.append(p);
  };
  for (const item of items.slice(0, 6)) {
    const day = item.date ? item.date + (item.product === "satellite" ? " UTC" : "") : unknownExposure(item.tileYear);
    const delivery = item.delivered ? " · " + metres(item.delivered) + " delivered" : "";
    line(item.id + " · " + day + delivery + (item.fallback ? " · Fallback" : ""));
  }
  if (items.length > 6) line((items.length - 6) + " more entries in this window.");
  line("Inspect a point to see its source and sampling.");
}

export function mountImageryPanel(options: { center(): void; openInfo(): void }) {
  const panel = byId("satellite-review");
  const choices = byId("imagery-choices");
  const priority = select("imagery-priority"), date = select("satellite-date");
  const months = byId<HTMLDetailsElement>("imagery-months");
  const from = input("imagery-from"), to = input("imagery-to");
  const review = byId<HTMLDetailsElement>("imagery-review-lookup");
  const provider = select("imagery-provider");
  const start = input("imagery-start"), end = input("imagery-end");
  const search = byId<HTMLButtonElement>("imagery-search");
  const cancel = byId<HTMLButtonElement>("imagery-cancel");
  const summary = review.querySelector("summary")!;
  let session: ImagerySession | undefined;
  let lastChoice: ImagerySession["choice"] | undefined;
  let lastReportCount = 0;
  let lastZoom: ImageContributor[] | undefined;
  let overviewTitle = "";
  let boundary: ImagerySession["context"]["site"]["boundary"] | undefined;
  let acquisitions: ReturnType<typeof exposureOptions> = [];

  choices.onclick = () => {
    if (!session) return;
    options.openInfo();
    byId<HTMLDetailsElement>("source-details").open = true;
    panel.scrollIntoView({ block: "start" });
    priority.focus({ preventScroll: true });
    priority.scrollIntoView({ block: "nearest" });
  };
  byId("imagery-center").onclick = () => { if (session) options.center(); };
  byId("imagery-original").onclick = () => {
    if (session?.original) session.select({ priority: "detail" });
    else session?.restore();
  };
  priority.onchange = () => {
    const value = priority.value;
    if (session && (value === "detail" || value === "analysis" || value === "recent"))
      session.select({ ...session.preference, priority: value });
  };
  date.onchange = () => {
    const filter = acquisitions.find(option => option.key === date.value);
    if (session && (!date.value || filter))
      session.select({ priority: session.preference.priority, ...filter?.preference });
  };
  byId("imagery-season").onclick = () => {
    if (!session) return;
    if (![from, to].every(el => /^\d{4}-(0[1-9]|1[0-2])$/.test(el.value)) || from.value > to.value) {
      write("imagery-month-error", "Choose both months in order.");
      return;
    }
    write("imagery-month-error", "");
    session.select({ priority: session.preference.priority, season: [from.value, to.value] });
    months.open = false;
    date.focus();
  };

  function updateFilter(p: ImageryPreference) {
    const season = p.season?.join(" to ");
    const value = p.withdrawnAcquisition ? "withdrawn:" + p.withdrawnAcquisition : p.date ?? (p.acquisition ? "item:" + p.acquisition :
      p.collection ? "group:" + p.collection : season ? "season" : "");
    // Keep the old filter visible. A replacement with the same record ID
    // must have its own selectable option, distinct from the disabled one.
    const missing = value && !season && !acquisitions.some(a => a.key === value);
    const withdrawn = date.querySelector<HTMLOptionElement>("option[data-withdrawn]");
    if (withdrawn && (!missing || withdrawn.value !== value)) withdrawn.remove();
    if (missing && withdrawn?.value !== value) {
      const option = new Option((p.withdrawnAcquisition ?? value) + " · no longer verified", value);
      option.dataset.withdrawn = "";
      option.disabled = true;
      date.append(option);
    }
    const current = date.querySelector('option[value="season"]');
    if (season) {
      const option = current || new Option("", "season");
      option.textContent = "Season · " + season;
      if (!current) date.append(option);
    } else current?.remove();
    if (date.value !== value) date.value = value;
    if (priority.value !== p.priority) priority.value = p.priority;
    write("imagery-selected", value && !p.date ? date.selectedOptions[0]?.text ?? "" : "");
  }

  function updateTargets(current: ImagerySession) {
    const { targets, context } = current;
    // Reset consent when the study changes, including a change to the
    // analysis rectangle inside the same registered terrain frame.
    if (boundary !== context.site.boundary) {
      boundary = context.site.boundary;
      review.open = false;
    }
    if (targets.length === provider.length && targets.every((t, i) => provider.options[i].value === t.id))
      return;
    const selected = provider.value;
    provider.replaceChildren(...targets.map(t => new Option(t.label, t.id)));
    if (targets.some(t => t.id === selected)) provider.value = selected;
    else review.open = false;
  }

  function reviewLookup() {
    if (!session) return;
    const target = session.targets.find(t => t.id === provider.value);
    const { discovery, zoom } = session.context;
    const eligible = !!target && available(discovery);
    const busy = !!session.busy;
    const title = busy ? "Search in progress · cancel" : "Review lookup";
    if (summary.textContent !== title) summary.textContent = title;
    if (!eligible && !busy && review.contains(document.activeElement)) priority.focus();
    review.hidden = !eligible && !busy;
    provider.disabled = start.disabled = end.disabled = busy;
    if (!target || review.hidden) {
      search.disabled = true;
      return;
    }
    const sentinel = target.id === "sentinel-2", analysis = target.id === "nc-rgbn";
    byId("imagery-period").hidden = !sentinel;
    const invalid = sentinel && (!start.validity.valid || !end.validity.valid ||
      start.value > end.value || end.valueAsNumber - start.valueAsNumber >= 370 * day);
    write("imagery-period-error", invalid ? "Choose dates in order from 23 June 2015 to today, within 370 days." : "");
    const period = sentinel ? invalid ? "" : start.value + " to " + end.value + " UTC" :
      target.start ? target.start + " to " + target.end : "All available years";
    const scope = analysis
      ? "Send the projected rectangle around the current outline to " + target.recipient +
        " for uncalibrated relative greenness. Success clears the date filter unless you make another choice. Up to 2 reads and 5.25 MiB. No zoom requests."
      : sentinel
        ? "Earth Search receives the study bounds and dates. AWS receives scene and image range requests for color and quality."
        : "Send the projected rectangle to " + target.recipient + " for a visual preview.";
    write("imagery-disclosure", target.label + (period ? " · " + period : "") + ". " + scope +
      (analysis ? "" : " This covers the original survey including padding, even with an edited outline." +
        " Zoom may request finer detail within those bounds."));
    write("imagery-remaining", "Study search · " + remaining(discovery) + "." +
      (analysis ? "" : " Zoom · " + remaining(zoom) + "."));
    write("imagery-search", "Search " + target.recipient);
    search.disabled = !eligible || invalid || busy || session.preparing;
  }
  provider.onchange = start.oninput = end.oninput = reviewLookup;
  search.onclick = () => {
    if (!session || !review.open || search.disabled) return;
    const period = provider.value === "sentinel-2" ? { start: start.value, end: end.value } : undefined;
    void session.search(provider.value, period);
    if (session.busy) {
      cancel.focus({ preventScroll: true });
      cancel.scrollIntoView({ block: "center" });
    }
  };
  cancel.onclick = () => {
    session?.cancel();
    review.open = false;
    if (!review.hidden) summary.focus();
  };

  function clear() {
    for (const disclosure of panel.querySelectorAll("details")) disclosure.open = false;
    for (const field of [start, end, from, to]) field.value = "";
    for (const id of ["imagery-title", "satellite-status", "satellite-probe", "imagery-notice", "imagery-scope",
      "imagery-budget", "imagery-evidence", "imagery-selected", "imagery-month-error", "imagery-guide-date",
      "imagery-disclosure", "imagery-remaining", "imagery-period-error", "imagery-search"]) write(id, "");
    acquisitions = [];
    date.replaceChildren();
    provider.replaceChildren();
    priority.value = "detail";
    write("imagery-original", "Original overview");
    write("imagery-date-label", "Acquisition");
    summary.textContent = "Review lookup";
    lastChoice = undefined;
    lastZoom = undefined;
    describeZoom();
    overviewTitle = "";
    boundary = undefined;
  }
  return {
    update(current: ImagerySession | undefined, visible: boolean, detail?: string, detailTitle?: string, zoom?: ImageContributor[]) {
      const active = current?.context.denied || current?.context.signal.aborted ? undefined : current;
      if (active !== session) {
        clear();
        session = active;
        if (active) {
          end.value = start.max = end.max = utcDay(Date.now());
          start.value = utcDay(Date.now() - 364 * day);
        }
      }
      choices.hidden = panel.hidden = !session;
      if (!session) return;
      if (lastZoom !== zoom) {
        lastZoom = zoom;
        describeZoom(zoom);
      }
      updateTargets(session);
      byId("imagery-hidden").hidden = visible || (!session.context.dataset.aerial && !session.view?.url);
      write("satellite-probe", detail || "Tap a point on the map or inspect the center.");
      write("imagery-notice", session.notice);
      const { discovery, zoom: zoomBudget } = session.context;
      byId("imagery-limit").hidden = available(discovery) || !!session.busy;
      write("imagery-budget", "Study search · " + remaining(discovery) + " of 32 reads and 40 MiB. " +
        "Zoom · " + remaining(zoomBudget) + " of 32 reads and 64 MiB.");
      reviewLookup();
      // A new texture can change the contributing days without changing
      // the selected overview, its coverage counts or the filter controls.
      if (lastChoice === session.choice && lastReportCount === session.reports.length) {
        write("imagery-title", detailTitle ?? overviewTitle);
        return;
      }
      lastChoice = session.choice;
      lastReportCount = session.reports.length;
      const { items, preference } = session;
      const [title, status] = summarize(session);
      overviewTitle = title;
      write("imagery-title", detailTitle ?? overviewTitle);
      write("satellite-status", status);
      write("imagery-original", session.original ? "Preview loaded imagery" : "Original overview");
      write("imagery-scope", "Only loaded imagery is ranked. " + describeGrid(session) +
        " Local haze, occlusion and seam accuracy are unverified.");
      write("imagery-date-label", items.some(i => i.product === "satellite") ? "Acquisition · satellite days in UTC" : "Acquisition");
      const next = exposureOptions(items, session.mappedDays);
      if (next.length !== acquisitions.length || next.some((entry, i) => entry.key !== acquisitions[i].key || entry.label !== acquisitions[i].label)) {
        acquisitions = next;
        date.replaceChildren(new Option("Best available coverage", ""),
          ...acquisitions.map(a => new Option(a.label, a.key)));
      }
      byId("imagery-filter").hidden = !acquisitions.length && !hasImageryFilter(preference);
      byId("imagery-guide-compare").hidden = items.length < 2;
      write("imagery-guide-date", acquisitions.length ? "Choose a loaded acquisition or season, then select a priority."
        : review.hidden ? "No additional imagery is available for this study." :
        "Review an eligible lookup to find imagery for this study.");
      updateFilter(preference);
      describeEvidence(session);
    },
  };
}
