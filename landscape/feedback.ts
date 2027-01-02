import { feedbackBuild } from "../shared/feedback-build.ts";
import { createSession, openFeedback, submitFeedback } from "./vendor/swip-feedback/host.mjs";
import { request, type Me } from "./workspace-client.ts";

declare const LANDFORM_FEEDBACK_SHA256: string;

const product = "landform";
const channel = "production";
// These choices describe the approved interactions. Keep Other available
// for people whose issue concerns a different control in the same view.
const categories = {
  areas: {
    other: "Other",
    map: "Fit area",
    "3d": "3D to Map",
    layers: "Toggle layer",
    edit: "Cancel flag",
    projects: "Guest panel",
  },
  bug: {
    other: "Other",
    wont_open: "Won’t open",
    wrong_result: "Wrong result",
    missing_information: "State missing",
    slow_or_stuck: "Slow or stuck",
  },
  feedback: {
    other: "Other",
    add_tool: "Add a tool",
    improve_controls: "Keyboard access",
    improve_clarity: "Clearer active state",
  },
};

function read(path: string, signal: AbortSignal, credentials: RequestCredentials = "omit") {
  return fetch(path, {
    mode: "same-origin",
    credentials,
    cache: "no-store",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
  }).then((response) => {
    if (!response.ok) throw Error("Feedback unavailable");
    return response;
  });
}

// Only the editor pinned by this installed bundle may run in the same-origin frame.
async function editor(signal: AbortSignal) {
  const response = await read(`/assets/vendor-field/feedback-${LANDFORM_FEEDBACK_SHA256}.txt`, signal);
  const bytes = await response.arrayBuffer();
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  if (Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("") !== LANDFORM_FEEDBACK_SHA256)
    throw Error("Editor version changed");
  return new TextDecoder().decode(bytes);
}

async function releases(signal: AbortSignal) {
  const feed = { product, channel, name: "Landform Planner", releases: [] as object[] };
  try {
    const response = await read("/feedback/releases", signal);
    const data = await response.json();
    if (data?.product === product && data.channel === channel && Array.isArray(data.releases)) {
      if (data.build !== feedbackBuild) return { feed, stale: true, unavailable: true };
      feed.releases = data.releases;
      return { feed, stale: false, unavailable: false };
    }
  } catch {
    // Recheck on the next launch. The release service never grants delivery.
  }
  return { feed, stale: false, unavailable: true };
}

async function grant(profile: string | undefined, signal: AbortSignal) {
  if (!profile) return;
  try {
    const response = await read("/feedback/session", signal, "same-origin");
    const data = await response.json();
    if (data?.enabled !== true) return;
    if (data.build !== feedbackBuild) return { stale: true };
    if (typeof data.session !== "string" || !/^[\w-]{43}$/.test(data.session)) return;
    const current = await request<Me>("/me", "GET", undefined, signal);
    if (current.access === "full" && current.user?.id === profile)
      return { stale: false, session: data.session as string };
  } catch {
    // Missing, disabled or unverifiable credentials only permit preview.
  }
  return undefined;
}

export function mountFeedback(owner: () => string | undefined) {
  let scope = new AbortController();
  let active: ReturnType<typeof createSession> | undefined;
  let opening = false;
  const storage = new Map<string, string>();
  const info = document.querySelector<HTMLButtonElement>("#atlas-info [data-feedback]")!;

  function notice(unread: boolean) {
    for (const badge of document.querySelectorAll<HTMLElement>("[data-feedback] .feedback-new"))
      badge.hidden = !unread;
  }

  // One memory namespace per page and account. Never save receipts or drafts.
  function reset() {
    scope.abort();
    scope = new AbortController();
    active?.revoke();
    active = undefined;
    storage.clear();
    notice(false);
  }

  async function options(signal: AbortSignal) {
    const history = await releases(signal);
    signal.throwIfAborted();
    return { product, channel, installed: feedbackBuild, storage, ...history };
  }

  async function showNotice() {
    const { signal } = scope;
    const settings = await options(signal).catch(() => null);
    if (settings && !signal.aborted) notice(!!createSession(settings).notice);
  }

  async function launch(button: HTMLButtonElement) {
    if (opening || active) return;
    opening = true;
    const { signal } = scope;
    const profile = owner();
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    const status = button.nextElementSibling!;
    status.textContent = "Opening feedback…";
    try {
      const [template, settings, permission] = await Promise.all([
        editor(signal),
        options(signal),
        grant(profile, signal),
      ]);
      if (
        signal.aborted ||
        owner() !== profile ||
        !button.getClientRects().length ||
        (button === info && document.querySelector("dialog[open]"))
      )
        return;
      if (settings.stale || permission?.stale) {
        notice(false);
        status.textContent = "The planner has changed. Reload this page to open feedback and updates.";
        return;
      }
      const session = permission?.session;
      active = createSession({
        ...settings,
        submit: session
          ? async (form, viewSignal) => {
              if (owner() !== profile) {
                reset();
                throw Error("Account changed");
              }
              try {
                return await submitFeedback(form, viewSignal, session);
              } catch (error) {
                if (!viewSignal.aborted && error instanceof DOMException && error.name === "NotAllowedError")
                  reset();
                throw error;
              }
            }
          : undefined,
      });
      notice(!!active.notice);
      openFeedback({
        template,
        session: active,
        trigger: button,
        categories,
        updatesUnavailable: settings.unavailable,
        privacyHint:
          "When you send, your choices alone can start a preset task. Choose Other if unsure. Other and Add a tool go to human review. Leave out addresses, names and private property details. An authorized reviewer can read your note and PNG for 7 days.",
        onRead: () => notice(false),
        onClose: () => {
          active = undefined;
        },
      });
    } catch {
      if (!signal.aborted) {
        active?.revoke();
        active = undefined;
        status.textContent = "Couldn’t open feedback. Reload the planner and try again.";
      }
    } finally {
      if (signal.aborted || status.textContent === "Opening feedback…") status.textContent = "";
      opening = false;
      button.disabled = false;
      button.removeAttribute("aria-busy");
    }
  }

  function bind(button: HTMLButtonElement) {
    button.onclick = () => void launch(button);
    button.hidden = false;
  }
  bind(info);
  new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) void showNotice();
  }).observe(info);
  window.addEventListener("pagehide", reset);
  return {
    reset,
    profile(panel: HTMLElement) {
      bind(panel.querySelector<HTMLButtonElement>("[data-feedback]")!);
      void showNotice();
    },
  };
}
