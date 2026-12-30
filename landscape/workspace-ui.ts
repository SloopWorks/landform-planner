import { avatar } from "./profile-badge.ts";
import type { Profile, ProjectSummary, Room } from "../shared/project.ts";
import { linkProviders, type LinkProvider } from "../shared/account.ts";
import type { Me, Member, Project } from "./workspace-client.ts";
import { escape as e } from "./markup.ts";

const icons: Record<string, string> = {
  brush: "M9 14 19 3a2 2 0 0 1 2 3L11 16M4 16a4 4 0 1 1 7 3Q9 22 2 21q2-2 2-5Z",
  folder: "M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z M3 10h18",
  people:
    "M15 20v-2a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v2M13 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M17 4q6 3 0 7m1 3q4 1 3 6",
  lock: "M5 10h14v11H5ZM8 10V7a4 4 0 0 1 8 0v3M12 15v2",
  headset:
    "M6 6h12q3 0 3.5 5l.5 4q0 3-3 3h-2q-1 0-3-2-2-2-4 0-2 2-3 2H5q-3 0-3-3l.5-4Q3 6 6 6ZM7 10v3m10-3v3",
  link: "M10 13a5 5 0 0 0 7 .5l3-3A5 5 0 0 0 13 3.5L11 5M14 11a5 5 0 0 0-7-.5l-3 3a5 5 0 0 0 7 7l2-1.5",
};
export function icon(key: string) {
  const d = icons[key];
  return `<svg aria-hidden="true" class="od-icon" viewBox="0 0 24 24">${d ? `<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="${d}"/>` : `<use href="#i-${e(key)}"/>`}</svg>`;
}

export const launch = (profile?: Profile | null) =>
  `${profile ? avatar(profile.name, profile.color) : icon("folder")}<span class="wp-caption">Projects</span>`;

export function heading(title: string, back: string, screen: string, user: Profile | null) {
  return `${back ? `<button type="button" class="wp-icon" data-wp="${e(back)}" aria-label="Back">${icon("left")}</button>` : ""}
  <h2 tabindex="-1" id="wp-title">${e(title)}</h2>
  ${screen === "home" && user ? `<button type="button" class="wp-link" data-wp="profile">${avatar(user.name, user.color)}Profile</button>` : ""}
  ${screen === "profile" ? action("logout", "Sign out", "wp-link") : ""}
  <button type="button" class="wp-icon" data-wp="close" aria-label="Close panel">${icon("close")}</button>`;
}

export function action(key: string, label: string, style = "", symbol = "", id = "") {
  return `<button type="button" class="${style}" data-wp="${key}" data-id="${e(id)}">${symbol ? icon(symbol) : ""}${e(label)}</button>`;
}
function section(title: string, control = "") {
  return `<div class="wp-section"><h3>${e(title)}</h3>${control}</div>`;
}
const roles = { owner: "Owner", editor: "Editor", viewer: "Viewer" };
const dateFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
const when = (project: ProjectSummary) =>
  `${roles[project.role]} · Saved ${e(dateFormat.format(new Date(project.updatedAt)))}`;

export function study(name: string, project?: ProjectSummary) {
  return `<div class="wp-study${(project?.name || name).length > 28 ? " wp-long" : ""}">
    <div><small>${project ? "Open project" : "Current study"}</small>
      <strong>${e(project?.name || name)}</strong>
      <span>${project ? when(project) : e(document.getElementById("area-label")?.textContent)}</span></div>
    <canvas width="252" height="176" aria-hidden="true"></canvas>
    </div>`;
}

/** Render only vector geometry already in the map. No raster capture or remote preview. */
export function preview(canvas: HTMLCanvasElement | null) {
  const ctx = canvas?.getContext("2d");
  const map = document.querySelector<SVGSVGElement>("#map");
  const boundary = map?.querySelector<SVGPolygonElement>(".map-boundary");
  if (!ctx || !canvas || !map || !boundary?.points.length) return;
  const box = boundary.getBBox();
  if (!box.width || !box.height) return;
  const scale = Math.min((canvas.width - 18) / box.width, (canvas.height - 18) / box.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.scale(scale, scale);
  ctx.translate(-box.x - box.width / 2, -box.y - box.height / 2);
  const outline = new Path2D();
  for (const pt of boundary.points) outline.lineTo(pt.x, pt.y);
  outline.closePath();
  ctx.strokeStyle = "#8be4c2";
  ctx.lineWidth = 4 / scale;
  ctx.stroke(outline);
  ctx.clip(outline);
  ctx.fillStyle = "#23564b";
  ctx.fill(outline);
  ctx.strokeStyle = "#a4ddc19c";
  ctx.lineWidth = 1.4 / scale;
  for (const path of map.querySelectorAll('[data-layer="contours"] path')) {
    ctx.stroke(new Path2D(path.getAttribute("d") || ""));
  }
}

export const providerNames = { google: "Google", apple: "Apple", github: "GitHub" } as const;
const enabled = (me: Me, key: LinkProvider) => me[`${key}LoginEnabled`];

// Serve official marks locally. Opening the drawer must never load an identity SDK or contact a provider.
// developers.google.com/identity/branding-guidelines, appleid.cdn-apple.com/appleid/button/logo
// (white, 44pt, scale 3), brand.github.com/foundations/logo (black Invertocat).
function loginLink(key: keyof typeof providerNames) {
  const path = key === "github" ? "login" : "login/" + key;
  const asset = `assets/signin-${key}.${key === "github" ? "svg" : "png"}`;
  return `<a class="wp-provider" data-login="${key}" href="/api/v1/${path}?returnTo=%2F%3Fsignin%3Ddone"
      rel="noopener noreferrer" target="_blank" aria-describedby="wp-tab-hint">
    <img alt="" src="${asset}">Sign in with ${providerNames[key]}</a>`;
}

export function signIn(me: Me, goal: string) {
  const demo = me.access === "demo";
  const providers = linkProviders.filter((key) => enabled(me, key));
  const links = providers.map(loginLink);
  if (me.loginEnabled) links.push(loginLink("github"));
  const title = goal === "pair" ? "Pair a headset" : goal === "open" ? "Shared property" : "";
  const detail =
    goal === "pair"
      ? "Sign in to connect a Quest headset."
      : goal === "open"
        ? "Sign in with the account that has access to this property."
        : demo
          ? "Use your invitation to map a property, load live layers and save private projects."
          : "Sign in to save this map and share field notes with your team.";
  const alternate = me.appleLoginEnabled ? "Using Hide My Email or another address?" : "Using another address?";
  return `<div class="wp-stack wp-signin">
    ${title ? `<h3>${title}</h3>` : ""}
    <p>${detail}</p>
    ${links.length ? `<div class="wp-logins">${links.join("")}</div>
    <span class="visually-hidden" id="wp-tab-hint">Opens in a new tab</span>` : ""}
    ${me.emailLoginEnabled && links.length ? '<div class="wp-or">or</div>' : ""}
    ${me.emailLoginEnabled ? '<div data-email-login></div>' : ""}
    ${!links.length && !me.emailLoginEnabled ? `<p>Account sign-in is unavailable on this site. You can still work with the map.</p>${action("refresh", "Check again")}` : ""}
    ${providers.length ? `<p class="wp-fine">${alternate} Sign in with your invitation first, then add the new account in <b>Profile</b>.</p>` : ""}
    ${demo ? '<p>No invitation yet? <a href="https://sloopworks.com/landform/#waitlist" target="_blank" rel="noopener noreferrer">Join the beta waitlist</a></p>' : ""}
    <p class="wp-fine">${me.loginEnabled ? "GitHub shares your ID and username. Landform requests no repository access. " : ""}<a target="_blank" rel="noopener noreferrer" href="https://github.com/SloopWorks/landform-planner/blob/main/docs/project-service.md">Data and privacy</a></p>
    ${action("close", "Keep planning", "wp-link")}</div>`;
}

export function connections(me: Me) {
  const rows = linkProviders.map((key) => {
    const linked = me.linkedProviders?.includes(key);
    const available = enabled(me, key);
    if (!available && !linked) return "";
    const name = providerNames[key];
    const control = linked
      ? `<button type="button" class="wp-link" data-wp="unlink" data-id="${key}" aria-label="Disconnect ${name}">Disconnect</button>`
      : `<form data-link-provider="${key}" action="/api/v1/link/${key}" method="post" target="_blank" rel="noopener">
          <button type="submit" aria-label="Connect ${name}" aria-describedby="wp-tab-hint">Connect</button>
        </form>`;
    return `<div class="wp-connection" data-provider="${key}"><span>${name}
      ${linked ? `<small>${available ? "Connected" : "Connected · Sign-in unavailable"}</small>` : ""}</span>
      ${control}</div>`;
  }).join("");
  return rows ? `${section("Sign-in methods")}
    <span class="visually-hidden" id="wp-tab-hint">Opens in a new tab</span>
    <p class="wp-fine">Connect only your own accounts. You can use them to sign in even if the email addresses differ.</p>
    ${rows}` : "";
}

export function library(projects: ProjectSummary[], active?: Project, live = false) {
  const current = active?.project;
  const others = projects.filter((p) => p.id !== current?.id);
  const stale = current && projects.some((p) => p.id === current.id && p.revision > current.revision);
  const buttons = current
    ? `${action("edit", current.role === "viewer" ? "View notes" : "Save changes", "wp-primary")}
    ${action("layers", "Edit & inspect layers", "", "layers")}
    <div class="wp-row">${action("share", current.role === "owner" ? "Share" : "Link", "", "link")}
    ${action(live ? "session" : "join", live ? "View session" : "Join session", "", "people")}</div>
    ${stale ? `<p class="wp-warning">A newer version is available.</p>${action("open", "Review and reload", "wp-link", "", current.id)}` : ""}
    ${current.role === "viewer" ? "" : action("create", "Save as a new project", "wp-link", "plus")}`
    : `${action("create", "Save current property", "wp-primary", "plus")}
    <p class="wp-hint">${icon("lock")}Only you can see a new project until you share it.</p>`;
  const list = others
    .map(
      (p) => `<button type="button" class="wp-entry" data-wp="open" data-id="${e(p.id)}">
    ${icon(p.role === "owner" ? "folder" : "people")}
    <span><b>${e(p.name)}</b><small>${when(p)}</small></span>${icon("right")}</button>`,
    )
    .join("");
  return `<div class="wp-stack">${buttons}</div>
  ${section(current ? "Other projects" : "Saved & shared", action("refresh", "Refresh", "wp-link"))}
  ${list || `<p>${current ? "No other properties saved." : "Your saved properties and projects shared with you will appear here."}</p>`}`;
}

export function editor(
  name: string,
  notes: string,
  role?: ProjectSummary["role"],
  finer = false,
  drawings = false,
) {
  if (role === "viewer")
    return `<div class="wp-stack"><h3>${e(name)}</h3><p class="wp-notes">${e(notes || "No notes yet.")}</p><p>You have view access. Ask the owner for edit access to make changes.</p></div>`;
  return `<form class="wp-stack" data-form="save">
    <label>Project name<input name="name" required maxlength="100" value="${e(name)}" autocomplete="off"></label>
    <label>Project notes<textarea name="notes" maxlength="8000" rows="6" placeholder="Observations, questions or next steps…">${e(notes)}</textarea></label>
    ${
      finer
        ? `<label class="wp-finer"><input type="checkbox" name="finer"><span>Save a sharper aerial if available
    <small>Request the full study bounds from the imagery provider for this project and Quest. If unavailable, keep a complete overview.</small></span></label>`
        : ""
    }
    <p>${role ? "Everyone with access gets your changes." : "Only you can access a new project."} Saves the outline, terrain, layers, plan, field designs and landscape edits. <span data-save-imagery>Only a complete original or approved sharper image can be saved. If the image has gaps, the project keeps verified dates and coverage without the image. Images with unverified or withdrawn coverage and their details are omitted.</span> Includes any loaded gridMET precipitation summary.</p>
    ${drawings ? '<label class="wp-finer"><input name="drafts" type="checkbox"><span>Include my project layers and marks<small>Uploads all local drawings, notes, links and original files with your name, including hidden layers. Files may contain location data. Unchecked drawings are discarded when the new project opens.</small></span></label>' : ""}
    <p class="wp-fine">Soil logs and private Site model captures stay on this device. Shared marks are saved separately and stay with the original project.</p>
    <button class="wp-primary" type="submit">${role ? "Save changes" : "Save project"}</button>
    <div data-conflict hidden class="wp-stack"><p class="wp-warning">Your draft is still here. Keep your edits in a private copy or reopen the saved version.</p>
      ${action("copyDraft", "Save a private copy")}${action("reload", "Reopen saved version")}</div>
    ${role === "owner" ? action("delete", "Delete project", "wp-danger wp-link") : ""}
  </form>`;
}

export function profile(me: Me) {
  const { user } = me;
  if (!user) return "";
  return `<form class="wp-stack" data-form="profile">
    <div class="wp-identity">${avatar(user.name, user.color)}<div><b>@${e(user.handle)}</b><small>Share this handle to receive invitations.</small></div></div>
    <label>Display name<input name="name" maxlength="48" autocomplete="nickname" value="${e(user.name)}" required></label>
    <div class="wp-row">
      <label>Units<select name="units"><option value="imperial" ${user.units === "imperial" ? "selected" : ""}>Feet</option><option value="metric" ${user.units === "metric" ? "selected" : ""}>Meters</option></select></label>
      <label>Avatar color<input name="color" type="color" value="${e(user.color)}"></label>
    </div>
    <button class="wp-primary" type="submit">Save profile</button>
  </form>
  <button type="button" class="button" data-feedback aria-haspopup="dialog" hidden>Feedback &amp; updates<span class="feedback-new" hidden>New</span></button><span class="feedback-status" role="status"></span>
  <div data-connections>${connections(me)}</div>
  ${section("Quest access")}
  <div class="wp-stack">${action("pair", "Pair headset", "", "headset")}
  ${action("unpair", "Sign out all headsets", "wp-link")}</div>`;
}

export function pairing(user: Profile) {
  return `<form data-form="pair" class="wp-stack">
    <p>Enter the code shown in Landform on your Quest. The headset can view all projects available to <b>@${e(user.handle)}</b> and add marks where you can edit. Access lasts 12 hours or until you sign out all headsets.</p>
    <label>Headset code<input class="wp-code" required name="code" autocapitalize="characters" autocomplete="off" spellcheck="false" maxlength="12" placeholder="XXXX-XXXX"></label>
    <p class="wp-warning">Only approve a code shown on a headset you’re using.</p>
    <button class="wp-primary" type="submit">Approve headset</button>
  </form>`;
}

const roleOptions = (selected = "viewer") =>
  `<option value="viewer">Viewer</option><option value="editor" ${selected === "editor" ? "selected" : ""}>Editor</option>`;

export function sharing(project: ProjectSummary, members: Member[], url: string) {
  const owner = project.role === "owner";
  const rows = members
    .map(
      (m) => `<div class="wp-entry">
    <span><b>${e(m.name)}</b><small>@${e(m.handle)}</small></span>
    ${
      m.role === "owner"
        ? `<small>Owner</small>`
        : `<select data-member="${e(m.id)}" aria-label="Role for ${e(m.handle)}">${roleOptions(m.role)}</select>
    <button type="button" class="wp-icon wp-danger" data-wp="remove" data-id="${e(m.id)}" aria-label="Remove ${e(m.handle)}">${icon("close")}</button>`
    }</div>`,
    )
    .join("");
  return `<div class="wp-stack"><h3>${e(project.name)}</h3>
    <p>Only people with access can open this link.</p>
    ${action("copyLink", "Copy project link", "", "link")}
    <input readonly hidden aria-label="Project link" value="${e(url)}" data-link>
    </div>
    ${
      owner
        ? `${section("Give access")}
    <form class="wp-stack" data-form="invite">
      <div class="wp-invite">
      <label>Landform handle<input name="handle" maxlength="40" autocapitalize="none" spellcheck="false" required placeholder="@username" autocomplete="off"></label>
      <label>Role<select name="role">${roleOptions()}</select></label></div>
      <p>Viewers can explore and join sessions. Editors can also save changes and add marks. Share the link after granting access.</p>
      <button type="submit" class="wp-primary">Grant access</button>
    </form>
    ${section("People with access")}${rows}`
        : ""
    }`;
}

export function liveBar(room: Room | null, offline: boolean) {
  const faces =
    room?.participants
      .slice(0, 3)
      .map((p) => avatar(p.name, p.color))
      .join("") || "";
  return `<span class="wp-faces">${faces}</span> ${offline ? "Reconnecting…" : room ? `Live session · ${room.participants.length}` : "Connecting…"} ${icon("right")}`;
}

export function session(project: ProjectSummary, role: ProjectSummary["role"]) {
  return `<div class="wp-stack">
    <h3>${e(project.name)}</h3>
    <p>People here can see your name and map pointer. On the tabletop, choose Present or follow someone else. Drag to explore freely. Shared marks stay with the project.</p>
    <div class="wp-row">${action("close", "View map", "wp-primary")}${action("leave", "Leave session")}</div>
    <div data-room-status role="status"></div>
    <div data-room-live></div>
  </div>
  ${section("Participants", action("share", "Share link", "wp-link", "link"))}
  <div data-room-people></div>
  ${section("Shared marks")}
  ${
    role === "viewer"
      ? `<p>Only editors and the owner can add marks.</p>`
      : `<form class="wp-stack" data-form="mark">
    <label>Label or note<input required name="label" maxlength="160" placeholder="e.g. Check drainage" autocomplete="off"></label>
    <label class="lt-consent" hidden><input type="checkbox" name="preview"> Show sketch live to people here</label>
    <div class="wp-row"><button type="submit" value="pin">${icon("pin")}Place pin</button><button type="submit" value="line">${icon("draw")}Draw line</button></div>
    <button type="submit" value="paint">${icon("brush")}Paint ground</button>
    <p>Pins share on placement. Drag to paint one stroke, or use Draw line with arrow keys and Enter. Choose Finish to share a line or stroke.</p>
  </form>`
  }
  <div data-room-marks></div>`;
}

export function people(room: Room, user: Profile) {
  return (
    room.participants
      .map(
        (p) => `<div class="wp-entry">
    ${avatar(p.name, p.color)}
    <span><b>${e(p.name)}${user.id === p.id ? " (you)" : ""}</b></span>
    ${p.point ? action("participant", "Locate", "wp-link", "target", p.id) : ""}
  </div>`,
      )
      .join("") || "<p>Waiting for participants…</p>"
  );
}

export function marks(room: Room, user: Profile) {
  return (
    room.annotations
      .map(
        (a) => `<div class="wp-entry">
    <button type="button" class="wp-link" data-wp="mark" data-id="${e(a.id)}">
      ${icon(a.points.length === 1 ? "pin" : "draw")}<span><b>${e(a.label)}</b><small>${e(a.author)} · ${e(room.layers?.find(l=>l.id===a.layerId)?.name??"General")}${a.note?" · Note":""}${a.media?.length?" · "+a.media.length+" attached":""}</small></span>
    </button>
    ${room.role === "owner" || (room.role === "editor" && a.authorId === user.id) ? `<button type="button" class="wp-icon wp-danger" data-wp="erase" data-id="${e(a.id)}" aria-label="Remove ${e(a.label)}">${icon("close")}</button>` : ""}
  </div>`,
      )
      .join("") || "<p>No marks yet.</p>"
  );
}

export function confirmAction(message: string, label: string, destructive: boolean) {
  return `<div class="wp-stack"><p>${e(message)}</p>
    ${action("confirm", label, destructive ? "wp-destructive" : "wp-primary")}
    ${action("cancel", "Cancel")}</div>`;
}
