import { mountFeedback } from "./feedback.ts";
import { mountEditPanel } from "./edit-panel.ts";
import { liveTable, peerName } from "./live-table.ts";
import { escape as e } from "./markup.ts";
import { uploadFiles } from "./mark-upload.ts";
import type { Point, Profile, ProjectSummary, Room } from "../shared/project.ts";
import { projectPath, request, roomLink, WorkspaceError } from "./workspace-client.ts";
import type { MarkTool, Me, Member, Project, WorkspaceBridge } from "./workspace-client.ts";
import { coveredStroke } from "./workspace-paint.ts";
import type { FlowChecks } from "./flow-inspector.ts";
import { annotationSchema } from "../shared/schema.ts";
import { isLinkProvider, type LinkProvider } from "../shared/account.ts";
import * as ui from "./workspace-ui.ts";
import { mountEmailLogin } from "./email-login.ts";

/** Reserved fragments are invitations, never authorization or a request to approve a device. */
function readIntent() {
  const url = new URL(location.href);
  const params = new URLSearchParams(url.hash.slice(1));
  const result = url.searchParams.get("signin");
  const done = result === "done";
  const error = result === "failed" || result === "restricted" || result === "conflict" ? result : null;
  const candidate = params.get("project") || "";
  const project = /^[a-z0-9-]{1,64}$/i.test(candidate) ? candidate : "";
  // A link must never choose which headset receives access.
  const pair = params.has("pair");
  const open = done || !!error || params.has("workspace") || pair || !!project;
  if (open) {
    url.searchParams.delete("signin");
    url.hash = "";
    history.replaceState(history.state, "", url);
  }
  return { open, done, error, project, pair };
}

const denied = (error: unknown) => error instanceof WorkspaceError && [401, 403, 404].includes(error.status);
const message = (error: unknown) =>
  error instanceof Error && !(error instanceof TypeError) && error.name !== "TimeoutError"
    ? error.message
    : "Unable to reach the project service. Check your connection and retry.";
const codeValue = (code: string) => code.replace(/[\s-]/g, "").toUpperCase();
const field = (form: HTMLFormElement, key: string) => String(new FormData(form).get(key) || "").trim();

function confirmAction(title: string, detail: string, label: string, destructive = false) {
  const prompt = document.createElement("dialog");
  prompt.className = "wp wp-confirm";
  prompt.setAttribute("aria-labelledby", "wp-confirm-title");
  prompt.innerHTML = `<div class="wp-body"><h3 id="wp-confirm-title"></h3>${ui.confirmAction(detail, label, destructive)}</div>`;
  prompt.querySelector("h3")!.textContent = title;
  document.body.append(prompt);
  return new Promise<boolean>((resolve) => {
    prompt.onclick = (e) => {
      const action = (e.target as Element).closest<HTMLElement>("[data-wp]")?.dataset.wp;
      if (action) prompt.close(action);
    };
    prompt.onclose = () => {
      prompt.remove();
      resolve(prompt.returnValue === "confirm");
    };
    prompt.showModal();
    if (destructive) prompt.querySelector<HTMLButtonElement>('[data-wp="cancel"]')?.focus();
  });
}

export function mountWorkspace(bridge: WorkspaceBridge) {
  const trigger = document.querySelector<HTMLButtonElement>("#project-workspace");
  const editor = mountEditPanel(bridge, confirmAction);
  const mapControls = {
    pick: editor.pick,
    preview: editor.preview,
    offlineDrawings: editor.offlineDrawings,
    offlineDrawingFiles: editor.offlineDrawingFiles,
  };
  if (!trigger || !bridge.hosted) return { ...mapControls, siteChanged: editor.reset };
  const button = trigger;
  const panel = document.createElement("dialog");
  panel.className = "wp wp-drawer";
  panel.setAttribute("aria-labelledby", "wp-title");
  panel.innerHTML = `<div class="wp-heading"></div><div class="wp-status" role="status" hidden></div><div class="wp-body"></div>`;
  document.body.append(panel);
  const head = panel.querySelector<HTMLElement>(".wp-heading")!;
  const status = panel.querySelector<HTMLElement>(".wp-status")!;
  const body = panel.querySelector<HTMLElement>(".wp-body")!;
  const bar = document.createElement("div");
  bar.className = "wp-bar";
  bar.hidden = true;
  bar.innerHTML = `<button type="button" data-wp="session" aria-haspopup="dialog"></button><button type="button" data-wp="leave">Leave</button>`;
  document.querySelector(".site-header")?.append(bar);

  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
  let me: Me = { user: null, loginEnabled: false };
  const feedback = mountFeedback(() => me.access === "full" ? me.user?.id : undefined);
  let projects: ProjectSummary[] = [];
  let active: Project | undefined;
  let members: Member[] = [];
  let channel: ReturnType<typeof roomLink> | undefined;
  let joined = false;
  let room: Room | null = null;
  let offline = false;
  let screen = "";
  let shareBack = "home";
  let busy = false;
  let access = new AbortController();
  let loading: AbortController | undefined;
  let staging: AbortController | undefined;
  let submittedImagery: { label: string; withdrawn: boolean } | undefined;
  let waiting = false;
  let linking: LinkProvider | undefined;
  let changed = false;
  let drawing: AbortController | undefined;
  let generation = 0;
  let intent = readIntent();
  const callbackDeadline = intent.done ? Date.now() + 15000 : 0;
  let eager = true;
  const contents = new WeakMap<HTMLElement, string>();
  const auth = typeof BroadcastChannel === "function" ? new BroadcastChannel("landform-account") : null;

  function notice(text = "", error = false) {
    status.textContent = text;
    status.hidden = !text;
    status.classList.toggle("wp-warning", error);
  }
  function show(next: string, title: string, html: string, back = "home") {
    screen = next;
    if (next !== "profile") linking = undefined;
    changed = false;
    head.innerHTML = ui.heading(title, back, next, me.user);
    body.innerHTML = html;
    body.scrollTop = 0;
    notice();
    if (!panel.open) panel.showModal();
    head.querySelector("h2")?.focus({ preventScroll: true });
    ui.preview(body.querySelector("canvas"));
  }
  function home() {
    const goal = intent.pair ? "pair" : intent.project ? "open" : "";
    show(
      "home",
      me.access === "demo" ? "Sign in" : "Projects",
      (goal ? "" : ui.study(bridge.name(), active?.project)) +
        (me.user
          ? ui.library(projects, active, joined)
          : (!active && (editor.pending() || editor.drafts())
              ? '<p class="wp-warning">Signing in reloads the planner and clears local drafts and files. To keep a copy, finish your mark, select Include drawings in Edit, then use Landscape → Save offline first.</p>'
              : "") + (editor.hasBatch()
                ? '<p class="wp-warning">Download your model batch before signing in. Reloading clears it. Offline studies exclude model batches.</p>'
                : "") + ui.signIn(me, goal)),
      "",
    );
    const host = body.querySelector<HTMLElement>("[data-email-login]");
    if (host) {
      // Checking an inbox can blur this window after an abandoned provider
      // sign-in. Preserve the email challenge across the subsequent focus.
      host.addEventListener("focusin", () => {
        waiting = false;
      });
      mountEmailLogin(host, () => {
        auth?.postMessage("signed-in");
        resumePlanner();
      });
    }
  }
  function resumePlanner() {
    const target = intent.pair ? "pair" : intent.project ? "project=" + intent.project : "workspace";
    history.replaceState(history.state, "", "#" + target);
    location.reload();
  }
  function profile() {
    if (!me.user) return;
    show("profile", "Profile", ui.profile(me));
    feedback.profile(body);
  }
  function pair() {
    if (me.user) show("pair", "Pair headset", ui.pairing(me.user), "profile");
  }
  function updateTrigger(user = me.user) {
    const demo = document.body.hasAttribute("data-demo");
    button.innerHTML = demo ? '<span class="wp-caption">Sign in</span>' : ui.launch(user);
    button.title = demo
      ? "Sign in"
      : user
        ? `Projects and account · @${user.handle}`
        : "Projects and account";
    button.setAttribute("aria-label", demo ? "Sign in" : "Projects and account");
    button.hidden = false;
  }
  liveTable.mount({
    room: () => room,
    mediaScope: () =>
      me.user && active && !offline && room && room.revision === active.project.revision && room.role === active.project.role
        ? { project: active.project.id, profile: me.user.id }
        : undefined,
    hidden: editor.hidden,
    setHidden: editor.setHidden,
    cursor: () => bridge.cursor(),
    inspect(id) {
      const mark = room?.annotations.find((a) => a.id === id);
      if (mark && active && !editor.pending()) {
        const [x, y] = mark.points[0];
        bridge.focus(mark.points[0], true);
        editor.pick([x, y], 0, false, id);
      }
    },
    refresh: () => {
      void channel?.poll();
    },
    denied: (code) => expired(new WorkspaceError(code === 4401 ? 401 : 403, "Access changed.")),
    update(full) {
      if (!joined || !room) return;
      if (full) {
        syncEditor();
        live();
      } else editor.motion(liveTable.peers());
    },
  });
  function leave(notify = true) {
    liveTable.leave();
    drawing?.abort();
    channel?.leave(notify);
    bridge.presence(false);
    joined = false;
    channel = undefined;
    room = null;
    updateCheckAccess();
    offline = false;
    bar.hidden = true;
    bar.firstElementChild!.replaceChildren();
  }
  function clearProject(reset = false, notify = true) {
    bridge.clearProjectOutputs?.();
    staging?.abort();
    leave(notify);
    active = undefined;
    editor.reset();
    members = [];
    if (reset) bridge.reset();
  }
  // A cached document may paint before /me returns. Forget project access
  // now, including an approved Open whose response has yet to arrive.
  function discardSession(cached = false) {
    generation++;
    accountRead++;
    eager = waiting = changed = false;
    loading?.abort();
    staging?.abort();
    access.abort();
    access = new AbortController();
    if (active) clearProject(false, false);
    projects = [];
    linking = undefined;
    intent = { open: false, done: false, error: null, project: "", pair: false };
    for (const prompt of document.querySelectorAll<HTMLDialogElement>(".wp-confirm")) {
      prompt.close();
      prompt.replaceChildren();
    }
    panel.close();
    head.replaceChildren();
    body.replaceChildren();
    notice();
    // Keep only the identity check on return. Opening Projects always
    // rechecks /me and membership before another project can be selected.
    if (!cached) {
      feedback.reset();
      me = { user: null, access: "demo", loginEnabled: false };
    }
    updateTrigger(null);
  }
  function identify(next: Me) {
    if (next.access === "demo" || (!loopback && (next.access !== "full" || !next.user?.id)))
      next = { ...next, access: "demo", user: null };
    if (me.user?.id !== next.user?.id) feedback.reset();
    if (me.user && me.user.id !== next.user?.id) {
      clearProject(true, false);
      projects = [];
      document.querySelector<HTMLDialogElement>(".wp-confirm")?.close();
      head.replaceChildren();
      body.replaceChildren();
      notice();
      if (me.access === "full") {
        // A failed navigation must not let an older profile check unlock this page.
        discardSession();
        location.reload();
        return false;
      }
    }
    if (next.access === "full" && me.access === "demo" && next.user) {
      if (waiting) auth?.postMessage("resumed");
      resumePlanner();
      return false;
    }
    if (next.access === "full" || (loopback && !next.access)) bridge.enablePlanner?.(next.user?.id);
    if (next.user && me.user?.units !== next.user.units) bridge.units(next.user.units);
    me = next;
    updateTrigger();
    return true;
  }

  // A study switch or loss of access must invalidate pending captures, fetches and strokes.
  function siteChanged() {
    generation++;
    clearProject();
    panel.close();
    body.replaceChildren();
    document.querySelector<HTMLDialogElement>(".wp-confirm")?.close();
  }
  function check(current: number) {
    if (generation !== current) throw new DOMException("Project changed.", "AbortError");
  }
  function expired(error: unknown) {
    const reopen = panel.open || !!channel;
    generation++;
    if (error instanceof WorkspaceError && error.status === 401) identify({ ...me, user: null });
    else if (active) {
      projects = projects.filter((p) => p.id !== active!.project.id);
      clearProject(true, false);
      // Losing this property may leave the account active. Only a fresh
      // profile check can resume independent lookups on the new study.
      if (me.user) void checkAccount();
    }
    document.querySelector<HTMLDialogElement>(".wp-confirm")?.close();
    if (reopen) {
      home();
      notice("Access changed. Sign in or ask the project owner for access.", true);
    }
  }
  async function run(task: (current: number) => void | Promise<void>) {
    if (busy) return;
    const current = generation;
    busy = true;
    panel.setAttribute("aria-busy", "true");
    notice();
    try {
      await task(current);
    } catch (error) {
      if (current !== generation || (error instanceof DOMException && error.name === "AbortError")) return;
      if (error instanceof WorkspaceError && error.status === 401) expired(error);
      else if (panel.open) {
        if (screen === "loading") show("offline", "Projects", ui.action("refresh", "Retry", "wp-link"), "");
        notice(message(error), true);
      }
    } finally {
      loading = undefined;
      busy = false;
      panel.removeAttribute("aria-busy");
    }
  }
  async function api<T>(current: number, path: string, method = "GET", data?: unknown): Promise<T> {
    check(current);
    try {
      const signal = loading && screen === "loading" && method === "GET" ? loading.signal : access.signal;
      const result = await request<T>(
        path,
        method,
        data,
        signal,
        path === "/projects" || path.startsWith("/projects/") ? me.user?.id : undefined,
      );
      check(current);
      return result;
    } catch (error) {
      if (generation === current && active && denied(error) && error instanceof WorkspaceError) {
        const base = projectPath(active.project.id);
        if (path === base || (path.startsWith(base + "/") && error.status === 404)) expired(error);
      }
      throw error;
    }
  }

  async function openProject(current: number, id: string) {
    const name = projects.find((p) => p.id === id)?.name || "this property";
    const approved = await confirmAction(
      "Open project?",
      `Opening ${name} replaces your current map and clears unsaved edits and the private model batch. Save your changes first if you want to keep them.`,
      "Open project",
    );
    if (!approved) return;
    notice("Opening saved map…");
    const { project, notes, snapshot } = await api<Project & { snapshot: unknown }>(current, projectPath(id));
    clearProject();
    await bridge.restore(snapshot);
    check(current);
    active = { project, notes };
    observe(false);
    home();
    notice("Project opened. Close this panel to explore the map.");
  }

  function signInError(result: string | null) {
    if (result === "restricted") {
      notice("This account doesn’t have an invitation we can verify. Try another sign-in method or join the waitlist.", true);
    } else if (result === "conflict") {
      notice("We couldn’t connect this account. It may already be in use. Check Profile or choose another account.", true);
    } else if (result === "failed") {
      const githubOnly = me.loginEnabled && !me.googleLoginEnabled && !me.appleLoginEnabled;
      notice(githubOnly ? "GitHub sign-in did not complete. Try again." : "Sign-in did not complete. Try again or choose another method.", true);
    }
  }

  async function refresh(current: number) {
    eager = false;
    if (!panel.open || screen === "offline") {
      loading = new AbortController();
      show("loading", "Projects", '<p role="status">Loading projects…</p>', "");
    }
    const response = await api<Me>(current, "/me");
    if (!identify(response)) return;
    if (!me.user) {
      if (body.querySelector("[data-email-login]") && screen === "home" && !intent.open) return;
      home();
      if (intent.done) {
        notice("Landform couldn’t confirm your sign-in. Allow cookies for this site and try again.", true);
        intent.done = false;
      } else signInError(intent.error);
      intent.error = null;
      return;
    }
    if (waiting) auth?.postMessage("resumed");
    waiting = false;
    const list = await api<{ projects: ProjectSummary[] }>(current, "/projects");
    projects = list.projects;
    if (active) {
      const existing = projects.find((p) => p.id === active!.project.id);
      if (!existing) {
        expired(new WorkspaceError(403, "Access revoked."));
        return;
      }
      if (active.project.role !== existing.role || existing.revision !== active.project.revision) {
        if (room) room = { ...room, role: existing.role, revision: existing.revision };
        if (existing.role === "viewer" || existing.revision !== active.project.revision) drawing?.abort();
        active.project.role = existing.role;
        liveTable.leave();
        updateCheckAccess(true);
        syncEditor();
        void channel?.poll();
      }
    }
    const target = intent;
    intent = { open: false, done: false, error: null, project: "", pair: false };
    if (target.error) {
      profile();
      signInError(target.error);
      return;
    }
    home();
    if (target.pair) pair();
    else if (target.project) await openProject(current, target.project);
    else if (target.done) notice("Signed in. You can return to your original map.");
  }

  async function save(current: number, form: HTMLFormElement, copy = false) {
    const name = field(form, "name");
    const notes = String(new FormData(form).get("notes") || "");
    if (!name) throw new Error("Enter a project name.");
    if (/[<>]/.test(name)) throw new Error("Remove angle brackets from the project name.");
    const previous = copy ? undefined : active?.project;
    if (previous?.role === "viewer") return;
    if (editor.pending())
      throw Error("Return to Edit and finish or cancel the open draft before saving the property.");
    const finer = new FormData(form).has("finer");
    const drafts = !active && new FormData(form).has("drafts") ? editor.drafts() : undefined;
    if (drafts?.annotations.some((mark) => !bridge.reviewPath(mark.points)))
      throw Error(
        "A local mark is outside the current study or crosses missing terrain. Move or remove it before sharing.",
      );
    if (
      !active &&
      !drafts &&
      editor.drafts() &&
      !(await confirmAction(
        "Leave local drawings behind?",
        "The new property will replace these local marks and layers. Cancel and include them to keep your drawings.",
        "Discard drawings",
        true,
      ))
    )
      return;
    check(current);
    notice(finer ? "Checking for finer imagery…" : "Preparing terrain and layers…");
    const { imageNote, onSaved, assertCurrent, snapshot, scene } = await bridge.capture(finer, () => check(current));
    assertCurrent();
    if (drafts) {
      staging = new AbortController();
      form.inert = true;
      try {
        await uploadFiles(
          editor.draftFiles(),
          staging.signal,
          (text) => {
            assertCurrent();
            notice(text + " Close to cancel.");
          },
          me.user!.id,
        );
      } finally {
        staging = undefined;
        form.inert = false;
      }
    }
    notice("Saving project…");
    try {
      assertCurrent();
      const grid = snapshot.grid;
      const sent = grid?.aerial || grid?.imageryCoverage != null || grid?.imageryContributions?.length ||
        grid?.aerialDate || grid?.aerialCredit
        ? { label: grid.aerial ? "photograph" : "imagery record", withdrawn: false }
        : undefined;
      submittedImagery = sent;
      const { project } = await api<{ project: ProjectSummary }>(
        current,
        previous ? projectPath(previous.id) : "/projects",
        previous ? "PUT" : "POST",
        { name, notes, revision: previous?.revision, drafts, snapshot, scene },
      );
      submittedImagery = undefined;
      projects = [project, ...projects.filter((p) => p.id !== project.id)];
      const message = previous ? "Project updated." : "Project saved. Only you have access.";
      // Every new property retires captures, sheets and reference choices,
      // even when a deleted project's map is still open. A first save
      // keeps the local reconstruction batch. A copy closes the old project.
      if (!previous) {
        if (active) clearProject();
        else bridge.clearProjectOutputs?.();
      }
      if (sent?.withdrawn) {
        // The authorized write already included the previous image or its
        // coverage. Never attach the now-cleared study to that revision.
        if (active) clearProject();
        home();
        notice(message + " The submitted " + sent.label + " was included. Live imagery changed. Reopen the saved property to edit it.", true);
        return;
      }
      active = { project, notes };
      onSaved();
      if (!previous) observe(false);
      else void channel?.poll();
      home();
      notice(imageNote ? message + " " + imageNote : message);
    } catch (error) {
      const withdrawn = submittedImagery?.withdrawn;
      submittedImagery = undefined;
      if (withdrawn && generation === current) withdrawImagery();
      if (error instanceof WorkspaceError && error.status === 409 && previous) {
        notice(error.message, true);
        const conflict = body.querySelector<HTMLElement>("[data-conflict]")!;
        conflict.hidden = false;
        conflict.scrollIntoView({ block: "nearest" });
      } else throw error;
    }
  }

  async function sharing(current: number) {
    if (!active) return;
    if (screen !== "share") shareBack = screen === "session" ? "session" : "home";
    const project = active.project;
    members =
      project.role === "owner"
        ? (await api<{ members: Member[] }>(current, projectPath(project.id) + "/members")).members
        : [];
    const url = location.origin + "/#project=" + encodeURIComponent(project.id);
    show("share", "Share project", ui.sharing(project, members, url), shareBack);
  }
  async function grant(current: number, handle: string, role: string) {
    if (!active || active.project.role !== "owner") return;
    handle = handle.replace(/^@/, "");
    if (!/^[a-z0-9-]{1,39}$/i.test(handle)) throw new Error("Enter a Landform handle, for example @river.");
    await api(current, projectPath(active.project.id) + "/members", "PUT", { handle, role });
    await sharing(current);
    notice(`@${handle} now has ${role} access.`);
  }

  function live() {
    if (!joined || !channel || !active || !me.user) return;
    bar.hidden = false;
    const roster = liveTable.roster();
    const peers = liveTable.peers();
    const participants = roster?.peers.map((p) => ({
      ...p,
      name: peerName(roster, p) + (roster.presenter === p.id ? " · Presenting" : ""),
      point: peers.find((peer) => peer.id === p.id)?.point,
    }));
    const display = room && participants ? { ...room, participants } : room;
    bar.firstElementChild!.innerHTML = ui.liveBar(display, offline);
    if (screen !== "session") return;
    const text = offline
      ? "Connection interrupted. Retrying…"
      : !room
        ? "Joining session…"
        : room.revision > active.project.revision
          ? "New map version available. Reopen it from Projects."
          : "";
    const report = body.querySelector<HTMLElement>("[data-room-status]")!;
    if (report.textContent !== text) report.textContent = text;
    if (!room) return;
    const update = (selector: string, content: string) => {
      const slot = body.querySelector<HTMLElement>(selector)!;
      if (contents.get(slot) === content) return;
      contents.set(slot, content);
      const focused = slot.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
      slot.innerHTML = content;
      if (focused) {
        Array.from(slot.querySelectorAll<HTMLElement>("[data-wp]"))
          .find((b) => b.dataset.id === focused.dataset.id && b.dataset.wp === focused.dataset.wp)
          ?.focus({ preventScroll: true });
      }
    };
    const state = liveTable.status();
    update(
      "[data-room-live]",
      state
        ? `<div class="lt-head"><span>${e(state)}</span>${roster ? ui.action("tabletop", "Open tabletop", "wp-primary") : ""}</div>`
        : "",
    );
    const consent = body.querySelector<HTMLElement>(".lt-consent");
    if (consent) {
      consent.hidden = !roster;
      if (!roster) consent.querySelector("input")!.checked = false;
    }
    update("[data-room-people]", ui.people(display!, me.user));
    update("[data-room-marks]", ui.marks(room, me.user));
  }
  function session() {
    if (active && channel && joined) {
      show("session", "Live session", ui.session(active.project, active.project.role));
      live();
    }
  }
  function syncEditor() {
    if (!active || !me.user) return;
    const project = active.project;
    const current = generation;
    editor.update({
      project,
      user: me.user,
      room:
        room && (!joined || liveTable.connected())
          ? { ...room, participants: joined ? liveTable.peers() : [] }
          : room,
      offline,
      async send({ path, method, body }, upload) {
        if (
          !channel ||
          active?.project.id !== project.id ||
          !room ||
          offline ||
          room.revision !== project.revision
        )
          throw Error("Reopen the property before editing.");
        try {
          if (upload) {
            await uploadFiles(upload.files, upload.signal, upload.progress, me.user!.id, project);
            check(current);
            if (
              !channel ||
              offline ||
              room.revision !== project.revision ||
              active?.project !== project ||
              room.role === "viewer"
            )
              throw Error("The property changed. Review your mark again before sharing.");
            upload.progress("");
          }
          await api(current, projectPath(project.id) + path, method, body);
        } catch (error) {
          if (error instanceof WorkspaceError && error.status === 401 && generation === current)
            expired(error);
          throw error;
        } finally {
          if (generation === current && active?.project.id === project.id) await channel?.poll();
        }
      },
    });
  }
  function observe(presence: boolean) {
    if (!active || !me.user) return;
    const profile = me.user.id;
    if (!channel || joined !== presence) {
      channel?.leave();
      joined = presence;
      bridge.presence(presence);
      syncEditor();
      channel = roomLink(
        active.project.id,
        bridge,
        (next) => {
          if (!active) return;
          const changed = active.project.role !== next.role;
          active.project.role = next.role;
          room = next;
          if (next.role === "viewer" || next.revision !== active.project.revision) drawing?.abort();
          offline = false;
          const eligible = joined && next.revision === active.project.revision;
          if (changed || !eligible) liveTable.leave();
          updateCheckAccess(changed);
          syncEditor();
          // Install the current layer catalog before matching the presenter.
          if (eligible) liveTable.join(active.project.id, active.project.revision, profile);
          if (changed && (panel.open || drawing?.signal.aborted) && screen === "session") session();
          else live();
        },
        (error) => {
          if (denied(error)) {
            expired(error);
            return;
          }
          offline = true;
          if (room) room = { ...room, participants: [] };
          liveTable.leave();
          syncEditor();
          updateCheckAccess();
          live();
        },
        presence,
        profile,
      );
      void channel.poll();
    }
    if (presence) session();
  }
  async function draw(current: number, form: HTMLFormElement, kind: MarkTool) {
    if (!active || !joined || !channel || !me.user || active.project.role === "viewer") return;
    const label = field(form, "label");
    if (!label) throw new Error("Name the mark before drawing.");
    if (/[<>]/.test(label)) throw new Error("Remove angle brackets from the label.");
    const color = me.user.color;
    const { revision } = active.project;
    const path = projectPath(active.project.id) + "/annotations";
    if (room && room.revision !== revision) throw new Error("Reopen the newer project before placing marks.");
    drawing = new AbortController();
    const { signal } = drawing;
    panel.close();
    try {
      // A local stroke can outlive the connection that was allowed to preview it.
      const visit = liveTable.roster()?.self;
      const progress =
        kind !== "pin" && visit && form.querySelector<HTMLInputElement>("[name=preview]")?.checked
          ? (points: Point[]) => {
              if (!signal.aborted && liveTable.roster()?.self === visit) liveTable.sketch(points);
            }
          : undefined;
      const points = await bridge.draw(kind, { color, signal, coveredStroke, progress });
      liveTable.sketch(null);
      check(current);
      if (signal.aborted || !channel || !points.length) return;
      await api(current, path, "POST", { id: crypto.randomUUID(), revision, label, color, points });
      form.reset();
      void channel.poll();
      notice("Mark shared with the project.");
    } finally {
      liveTable.sketch(null);
      drawing = undefined;
      if (current === generation && joined && channel && !panel.open) panel.showModal();
    }
  }

  // Room updates can change permissions without changing a single annotation.
  // Keep the trace or layout open while hiding actions and dismissing reviews.
  const accessListeners = new Set<() => void>();
  let pendingReview: HTMLDialogElement | undefined;
  function updateCheckAccess(roleChanged = false) {
    if (roleChanged || !checks.canShareCheck()) pendingReview?.close();
    for (const change of accessListeners) change();
  }
  const checks: FlowChecks = {
    canShareCheck() {
      return !!(
        me.user &&
        active &&
        joined &&
        channel &&
        room &&
        !offline &&
        (room.role === "owner" || room.role === "editor") &&
        room.role === active.project.role &&
        room.revision === active.project.revision
      );
    },
    onCheckAccess(change) {
      accessListeners.add(change);
      return () => accessListeners.delete(change);
    },
    prepareCheck(point, location, signal) {
      return reviewMark("pin", location, signal, () => {
        const anchor = bridge.checkPoint(point);
        return anchor && [anchor];
      });
    },
    prepareOutline(path, label, signal) {
      return reviewMark("outline", label, signal, () => bridge.outlinePoints(path));
    },
  };
  async function reviewMark(
    kind: "pin" | "outline",
    description: string,
    signal: AbortSignal,
    sample: () => Point[] | undefined,
  ) {
    if (signal.aborted || pendingReview || busy || !checks.canShareCheck() || !active || !me.user) return "";
    const pin = kind === "pin";
    const anchors = sample();
    if (!anchors)
      return pin
        ? "This point needs covered ground in the open project."
        : "Keep all four edges of the rectangle on covered ground in the open project.";
    if (!pin && !annotationSchema.shape.label.safeParse(description).success)
      return "Enter a short outline label without angle brackets.";
    const current = generation,
      joined = channel,
      user = me.user;
    const { id, revision, name, role } = active.project;
    const prompt = (pendingReview = document.createElement("dialog"));
    prompt.className = "wp wp-confirm";
    prompt.setAttribute("aria-labelledby", "wp-check-title");
    prompt.innerHTML = `<div class="wp-body wp-stack">
      <h3 id="wp-check-title">${pin ? "Prepare a field check" : "Review proposed outline"}</h3>
      <p data-location></p>
      ${
        pin
          ? '<label>Field check note<textarea rows="3" maxlength="160" required placeholder="What should someone check here?"></textarea></label>'
          : "<p>Share a closed line on existing ground. The 3D preview stays on this device.</p>"
      }
      <p data-recipient></p>
      <div class="wp-row"><button type="button" data-wp="cancel">Cancel</button>
        <button type="button" class="wp-primary" data-wp="confirm">Share ${kind}</button></div>
    </div>`;
    prompt.querySelector("[data-location]")!.textContent = pin
      ? "On the modeled route · " + description + " from the grid origin."
      : description;
    prompt.querySelector("[data-recipient]")!.textContent =
      "Everyone with access to " +
      name +
      (pin
        ? " will see this location, your name and note."
        : " will see this outline, your name and the label above.") +
      " Verify conditions on site.";
    const note = prompt.querySelector("textarea");
    const confirm = prompt.querySelector<HTMLButtonElement>('[data-wp="confirm"]')!;
    const cancel = prompt.querySelector<HTMLButtonElement>('[data-wp="cancel"]')!;
    const close = () => prompt.close();
    if (note) {
      confirm.disabled = true;
      note.oninput = () => {
        note.setCustomValidity(/[<>]/.test(note.value) ? "Remove angle brackets from the note." : "");
        confirm.disabled = !note.value.trim();
      };
    }
    cancel.onclick = close;
    confirm.onclick = () => {
      if (!note || (note.value.trim() && note.reportValidity())) prompt.close("share");
    };
    document.body.append(prompt);
    signal.addEventListener("abort", close, { once: true });
    try {
      const closed = new Promise<void>((resolve) => (prompt.onclose = () => resolve()));
      prompt.showModal();
      (note ?? cancel).focus();
      await closed;
      if (signal.aborted || current !== generation || channel !== joined) return "";
      if (
        !checks.canShareCheck() ||
        active?.project.id !== id ||
        active.project.revision !== revision ||
        active.project.role !== role ||
        me.user?.id !== user.id
      )
        return "Access or project version changed. Reopen the latest project before sharing.";
      if (prompt.returnValue !== "share") return "";
      // Sharing uses the exact study geometry reviewed by this account. Recheck
      // coverage and coordinates just before submitting an ordinary v1 mark.
      const now = sample();
      if (
        !now ||
        now.length !== anchors.length ||
        !now.every((point, i) => point.every((n, j) => n === anchors[i][j]))
      )
        return "Ground coverage changed. Review the position again before sharing.";
      const payload = annotationSchema.safeParse({
        id: crypto.randomUUID(),
        revision,
        points: anchors,
        color: user.color,
        label: note?.value.trim() ?? description,
      });
      if (!payload.success) return "Check the location and enter a short label.";
      await api(current, projectPath(id) + "/annotations", "POST", payload.data);
      if (channel === joined) void joined?.poll();
      return pin ? "Check pin shared with the project." : "Proposed outline shared with the project.";
    } catch (error) {
      if (current !== generation) return "";
      if (error instanceof WorkspaceError && error.status === 401) expired(error);
      else if (channel === joined) void joined?.poll();
      return message(error);
    } finally {
      signal.removeEventListener("abort", close);
      pendingReview = undefined;
      prompt.remove();
    }
  }

  async function action(current: number, key: string, id: string) {
    if (changed && ["close", "home", "pair"].includes(key)) {
      if (
        !(await confirmAction(
          "Discard changes?",
          "Edits in this form have not been saved.",
          "Discard changes",
          true,
        ))
      )
        return;
      check(current);
    }
    const project = active?.project;
    switch (key) {
      case "close":
        return panel.close();
      case "refresh":
        return refresh(current);
      case "home":
        return home();
      case "profile":
        return profile();
      case "pair":
        return pair();
      case "logout": {
        if (
          !(await confirmAction(
            "Sign out?",
            "This clears the open project and unsaved edits on this device. Paired headsets stay signed in. On shared devices, also sign out of the account you used.",
            "Sign out",
            true,
          ))
        )
          return;
        leave();
        try {
          await api(current, "/logout", "POST", {});
        } catch (error) {
          // A lost reply must not leave previous files mounted without access
          // checks. Resume read-only polling, never the live position feed.
          if (current === generation && active) observe(false);
          throw error;
        }
        auth?.postMessage("logout");
        if (!identify({ ...me, user: null })) return;
        home();
        notice("Signed out.");
        return;
      }
      case "unlink": {
        if (!isLinkProvider(id) || !me.linkedProviders?.includes(id)) return;
        const name = ui.providerNames[id];
        if (
          !(await confirmAction(
            `Disconnect ${name}?`,
            "This signs out your other browsers and headsets. You can still use a matching invitation email to sign in.",
            "Disconnect",
            true,
          ))
        )
          return;
        await api(current, "/unlink/" + id, "POST", {});
        updateConnections({ ...me, linkedProviders: me.linkedProviders?.filter((key) => key !== id) });
        notice(`${name} disconnected. Other browsers and headsets signed out.`);
        auth?.postMessage("account-changed");
        return;
      }
      case "unpair": {
        if (
          !(await confirmAction(
            "Sign out all headsets?",
            "You’ll need to pair each Quest again to access your projects.",
            "Sign out headsets",
            true,
          ))
        )
          return;
        await api(current, "/unpair", "POST", {});
        notice("All headsets signed out.");
        return;
      }
      case "open":
        return openProject(current, id);
      case "create": {
        if (project?.role === "viewer") return;
        const name = project ? project.name.slice(0, 93) + " (copy)" : bridge.name().slice(0, 100);
        show(
          "create",
          "New project",
          ui.editor(name, active?.notes || "", undefined, bridge.finerImage?.(), !!editor.drafts()),
        );
        return;
      }
      case "layers":
        panel.close();
        document.getElementById("atlas-edit-tab")?.click();
        return;
      case "session":
        return session();
      case "leave": {
        leave();
        observe(false);
        if (panel.open) home();
        return;
      }
      case "join": {
        if (
          !(await confirmAction(
            "Join live session?",
            "People in this project can see your name and map pointer while connected. You choose when to present your tabletop or preview a sketch. Place my location shares that point.",
            "Join session",
          ))
        )
          return;
        check(current);
        observe(true);
        return;
      }
      case "tabletop":
        if (joined && liveTable.connected()) {
          panel.close();
          bridge.tabletop();
        }
        return;
      case "participant":
      case "mark": {
        const point =
          key === "participant"
            ? (liveTable.connected() ? liveTable.peers() : room?.participants)?.find((p) => p.id === id)
                ?.point
            : room?.annotations.find((a) => a.id === id)?.points[0];
        if (point) {
          panel.close();
          if (key === "mark" && liveTable.detail(id)) liveTable.inspect(id);
          else bridge.focus(point);
        }
        return;
      }
    }
    if (!active || !project) return;
    const path = projectPath(project.id);
    switch (key) {
      case "edit":
        return show(
          "edit",
          project.role === "viewer" ? "Project notes" : "Save changes",
          ui.editor(project.name, active.notes, project.role, bridge.finerImage?.()),
        );
      case "copyDraft":
        return save(current, body.querySelector("form")!, true);
      case "reload":
        return openProject(current, project.id);
      case "delete": {
        if (
          project.role !== "owner" ||
          !(await confirmAction(
            "Delete project?",
            `Permanently delete ${project.name}, including all shared marks, notes and member access?`,
            "Delete project",
            true,
          ))
        )
          return;
        await api(current, path, "DELETE", { revision: project.revision });
        projects = projects.filter((p) => p.id !== project.id);
        clearProject();
        home();
        notice("Saved project deleted. Your map is still open.");
        return;
      }
      case "share":
        return sharing(current);
      case "copyLink": {
        const input = body.querySelector<HTMLInputElement>("[data-link]")!;
        try {
          await navigator.clipboard.writeText(input.value);
          notice("Project link copied.");
        } catch {
          input.hidden = false;
          input.select();
          notice("Copy the selected project link.");
        }
        return;
      }
      case "remove": {
        const member = members.find((m) => m.id === id);
        if (
          !member ||
          member.role === "owner" ||
          !(await confirmAction(
            "Remove access?",
            `@${member.handle} will lose access to this project, its notes and shared session.`,
            "Remove access",
            true,
          ))
        )
          return;
        await api(current, path + "/members/" + encodeURIComponent(id), "DELETE", {});
        await sharing(current);
        notice(`Removed @${member.handle}.`);
        return;
      }
      case "erase": {
        const mark = room?.annotations.find((a) => a.id === id);
        if (
          !mark ||
          !(await confirmAction(
            "Remove mark?",
            `Remove “${mark.label}” for everyone in this project?`,
            "Remove mark",
            true,
          ))
        )
          return;
        await api(current, path + "/annotations/" + encodeURIComponent(id), "DELETE", {
          revision: project.revision,
          version: mark.version ?? 1,
        });
        void channel?.poll();
        notice("Mark removed.");
        return;
      }
    }
  }

  async function submit(current: number, form: HTMLFormElement, button: HTMLElement | null) {
    switch (form.dataset.form) {
      case "save":
        return save(current, form, screen === "create");
      case "invite":
        return grant(current, field(form, "handle"), field(form, "role"));
      case "mark": {
        const kind = button?.getAttribute("value");
        return draw(current, form, kind === "line" || kind === "paint" ? kind : "pin");
      }
      case "profile": {
        const name = field(form, "name");
        if (!name) throw new Error("Enter a display name.");
        if (/[<>]/.test(name)) throw new Error("Remove angle brackets from your display name.");
        const data = { name, color: field(form, "color"), units: field(form, "units") };
        const { user } = await api<{ user: Profile }>(current, "/me", "PATCH", data);
        identify({ ...me, user });
        profile();
        notice("Profile saved.");
        return;
      }
      case "pair": {
        const userCode = codeValue(field(form, "code"));
        if (!/^[A-Z0-9]{8}$/.test(userCode))
          throw new Error("Enter the eight letters or numbers shown in your headset.");
        await api(current, "/pair/approve", "POST", { userCode });
        profile();
        notice("Headset approved. Return to your Quest.");
        return;
      }
    }
  }

  function closePanel() {
    if (staging) {
      staging.abort();
      return;
    }
    // Only the initial library read can be cancelled. Saves keep their normal confirmation flow.
    if (screen === "loading" && loading) {
      generation++;
      loading.abort();
      syncEditor();
      panel.close();
      return;
    }
    void run((current) => action(current, "close", ""));
  }

  function onClick(event: MouseEvent) {
    const node = event.target as Element;
    if (node.closest("[data-login]")) {
      waiting = true;
      return;
    }
    const element = node.closest<HTMLElement>("[data-wp]");
    if (!element) return;
    const key = element.dataset.wp!;
    if (key === "close") return closePanel();
    if (key === "leave" && drawing) {
      leave();
      observe(false);
      return;
    }
    void run((current) => action(current, key, element.dataset.id || ""));
  }
  panel.onclick = onClick;
  bar.onclick = onClick;
  panel.oninput = (event) => {
    if ((event.target as Element).closest('[data-form="save"],[data-form="profile"]')) changed = true;
  };
  panel.oncancel = (event) => {
    event.preventDefault();
    closePanel();
  };
  panel.onsubmit = (event) => {
    const form = event.target as HTMLFormElement;
    const provider = form.dataset.linkProvider;
    // Native form navigation sends a same-origin POST and keeps this tab's edits intact.
    if (!busy && provider && isLinkProvider(provider)) {
      linking = provider;
      return;
    }
    event.preventDefault();
    void run((current) => submit(current, form, event.submitter));
  };
  panel.onchange = (event) => {
    const input = event.target as HTMLSelectElement;
    const member = members.find((m) => m.id === input.dataset.member);
    if (!member) return;
    const role = input.value;
    input.value = member.role;
    void run((current) => grant(current, member.handle, role));
  };
  button.onclick = () => void run(refresh);

  // OAuth runs in another tab. Updating just the connections preserves unsaved profile edits.
  let accountRead = 0;
  async function checkAccount() {
    const current = ++accountRead;
    const previous = me;
    const response = await request<Me>("/me").catch(() => null);
    if (!response || current !== accountRead || me !== previous) return;
    if (response.user?.id !== me.user?.id || (me.user && response.access === "demo")) {
      generation++;
      if (identify(response) && panel.open) home();
    } else if (response.user) {
      if (response.access === "full") bridge.enablePlanner?.(response.user.id);
      updateConnections(response);
    }
  }
  function updateConnections(response: Me) {
    const provider = linking;
    const connected = provider && response.linkedProviders?.includes(provider);
    if (connected) {
      linking = undefined;
      auth?.postMessage("resumed");
    }
    const previous = me;
    me = response;
    updateTrigger();
    const slot = body.querySelector<HTMLElement>("[data-connections]");
    if (!slot || !panel.open) return;
    const markup = ui.connections(me);
    if (markup === ui.connections(previous)) return;
    const focused = document.activeElement?.closest<HTMLElement>("[data-provider]")?.dataset.provider;
    slot.innerHTML = markup;
    if (focused && isLinkProvider(focused)) {
      const next = slot.querySelector<HTMLButtonElement>(`[data-provider="${focused}"] button`);
      (next ?? head.querySelector("h2"))?.focus({ preventScroll: true });
    }
    notice(connected ? `${ui.providerNames[provider]} connected.` : "Sign-in methods updated.");
  }
  if (auth)
    auth.onmessage = (event) => {
      if (["account-changed", "signed-in", "logout"].includes(event.data)) feedback.reset();
      if (event.data === "logout" && me.user) {
        generation++;
        if (identify({ ...me, user: null }) && panel.open) home();
      }
      if (event.data === "account-changed") void checkAccount();
      if (event.data === "signed-in") {
        if (waiting) void run(refresh);
        else void checkAccount();
      }
      if (
        event.data === "resumed" &&
        Date.now() < callbackDeadline &&
        !navigator.userActivation?.hasBeenActive
      )
        window.close();
    };
  window.addEventListener("focus", () => {
    if (waiting && panel.open) void run(refresh);
    else if (me.user && !busy) void checkAccount();
  });
  window.addEventListener("hashchange", () => {
    const next = readIntent();
    if (!next.open) return;
    intent = next;
    void run(refresh);
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) void checkAccount();
  });
  updateTrigger();
  if (intent.open) {
    if (intent.done) auth?.postMessage("signed-in");
    void run(refresh);
  } else {
    void request<Me>("/me")
      .then((response) => {
        if (eager) identify(response);
      })
      .catch(() => {
        // A local static preview has no account service. Hosted failures
        // must never unlock restore, geocoders or live data controls.
        if (eager && loopback) identify(me);
      });
  }
  // A live image can be withdrawn while a save is in progress. Preserve
  // the name, notes and explicit drawing choice for a reviewed second try.
  function withdrawImagery() {
    if (submittedImagery) submittedImagery.withdrawn = true;
    if (!panel.open) return;
    const form = body.querySelector<HTMLFormElement>('[data-form="save"]');
    const note = form?.querySelector<HTMLElement>("[data-save-imagery]");
    if (!form || !note) return;
    const option = form.querySelector<HTMLInputElement>('[name="finer"]');
    const focused = option === document.activeElement;
    option?.closest("label")?.remove();
    note.className = "wp-warning";
    note.setAttribute("role", "status");
    note.textContent = submittedImagery
      ? "Imagery changed. The request already included the " + submittedImagery.label + ". Save confirmation is pending."
      : "Imagery changed. This project will save without the image, dates or coverage.";
    if (focused) form.querySelector<HTMLElement>('[type="submit"]')?.focus();
  }

  return { siteChanged, discardSession, withdrawImagery, ...mapControls, ...checks };
}
