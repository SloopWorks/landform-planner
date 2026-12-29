import {
  liveFrameSchema,
  type LiveRoster,
  type LiveView,
  type LivePeer,
  type LiveInput,
  maxLiveSketch,
} from "../shared/live.ts";
import type { Point, Room } from "../shared/project.ts";
import { filesIn, mediaKind, MEDIA_MAX_FILE } from "../shared/mark-media.ts";
import { layers as projectLayers } from "./edit-view.ts";
import { mediaUrl, projectPath, request, WorkspaceError } from "./workspace-client.ts";
import { escape as e } from "./markup.ts";

export interface VisualPeer {
  id: string;
  name: string;
  color: string;
  point?: Point;
  sketch?: Point[];
}
interface Study {
  slot: HTMLElement;
  read(): Omit<LiveView, "hidden">;
  apply(view: LiveView | null): void;
  paint(peers: VisualPeer[]): void;
}
interface Host {
  room(): Room | null;
  mediaScope(): { project: string; profile: string } | undefined;
  inspect(id: string): void;
  hidden(): string[];
  setHidden(ids: string[]): void;
  cursor(): Point | undefined;
  update(rosterChanged: boolean): void;
  refresh(): void;
  denied(code: number): void;
}
let host: Host | undefined;
let session: ReturnType<typeof connect> | undefined;
let study: Study | undefined;
const disconnectListeners = new Set<() => void>();

// A single mounted workspace owns the selected project. A Study renderer may
// subscribe for its visible lifetime, never a private camera view or field rig.
export const liveTable = {
  mount(value: Host) {
    host = value;
  },
  active: () => !!session,
  connected: () => !!session?.roster(),
  roster: () => session?.roster(),
  peers: () => session?.peers() ?? [],
  status: () => session?.status() ?? "",
  join(project: string, revision: number, profile: string) {
    if (!host) return;
    const key = profile + "/" + project + "/" + revision;
    if (session?.key === key) {
      session.syncLayers();
      return;
    }
    liveTable.leave();
    session = connect(host, key, project, revision, profile);
    session.start();
  },
  leave() {
    const previous = session;
    session = undefined;
    previous?.dispose();
  },
  onDisconnect(callback: () => void) {
    disconnectListeners.add(callback);
    return () => disconnectListeners.delete(callback);
  },
  attach(next: Study) {
    study = next;
    session?.render();
    session?.repaint();
    return () => {
      if (study !== next) return;
      study = undefined;
      session?.detach();
      if (session) host?.update(false);
      next.slot.replaceChildren();
      delete next.slot.dataset.rendered;
      next.slot.onclick = next.slot.onchange = null;
    };
  },
  explore: () => session?.explore(),
  point: (point: Point | null) => session?.point(point),
  sketch: (points: Point[] | null) => session?.sketch(points),
  inspect: (id: string) => host?.inspect(id.replace(/^team-/, "")),
  detail(id: string) {
    const room = host?.room();
    const mark = room?.annotations.find((m) => m.id === id.replace(/^team-/, ""));
    if (!room || !mark || host?.hidden().includes(mark.layerId ?? "")) return;
    const layer = mark.layerId ? room.layers?.find((l) => l.id === mark.layerId)?.name : "General";
    const files = filesIn([mark]);
    const scope = host?.mediaScope();
    // Check the current workspace again before and after an explicit read.
    // A polling refresh can replace the entire room during a slow transfer.
    const matches = (next?: Room | null) => {
      const active = host?.mediaScope();
      const item = next?.annotations.find((m) => m.id === mark.id);
      return !!(
        scope &&
        scope.project === active?.project &&
        scope.profile === active.profile &&
        next &&
        next.revision === room.revision &&
        next.role === room.role &&
        item &&
        item.version === mark.version &&
        sameFiles(filesIn([item]), files) &&
        !host?.hidden().includes(item.layerId ?? "")
      );
    };
    const current = () => matches(host?.room());
    const resources = ["image", "video", "link"]
      .map((kind, i) => {
        const n = mark.media?.filter((m) => m.kind === kind).length;
        return n ? n + " " + ["photo", "video", "link"][i] + (n === 1 ? "" : "s") : "";
      })
      .filter(Boolean)
      .join(" · ");
    return {
      author: mark.author,
      layer: layer ?? "Project",
      note: mark.note ?? "",
      resources,
      files: files.map(({ kind, bytes }) => ({ kind, bytes })),
      current,
      async readFile(index: number, signal: AbortSignal) {
        const file = files[index];
        if (
          !scope ||
          !current() ||
          !file ||
          file.bytes < 1 ||
          file.bytes > MEDIA_MAX_FILE ||
          mediaKind(file.mime) !== file.kind
        )
          return;
        const response = await fetch(mediaUrl(scope.project, file.fileId), {
          mode: "same-origin",
          credentials: "same-origin",
          redirect: "error",
          cache: "no-store",
          headers: { "X-Landform-Profile": scope.profile },
          signal,
        });
        if (signal.aborted || !current()) return;
        if (response.status === 401 || response.status === 403) {
          host?.denied(response.status === 401 ? 4401 : 4403);
          return;
        }
        if (response.status === 404) host?.refresh();
        if (
          !response.ok ||
          response.headers.get("Content-Type") !== file.mime ||
          Number(response.headers.get("Content-Length")) !== file.bytes
        )
          return;
        const blob = await response.blob();
        if (signal.aborted || !current() || blob.size !== file.bytes) return;
        // Room events may have been missed or delayed, especially during
        // passive reading. A GET does not join presence or move a pointer.
        try {
          const next = await request<Room>(
            projectPath(scope.project) + "/room",
            "GET",
            undefined,
            signal,
            scope.profile,
          );
          if (signal.aborted || !current()) return;
          if (matches(next)) return blob;
          host?.refresh();
        } catch (error) {
          if (signal.aborted || !current()) return;
          // A missing room also means the membership may have been removed.
          if (error instanceof WorkspaceError && [401, 403, 404].includes(error.status))
            host?.denied(error.status === 401 ? 4401 : 4403);
        }
        return undefined;
      },
    };
  },
};

function sameFiles(next: ReturnType<typeof filesIn>, before: ReturnType<typeof filesIn>) {
  return (
    next.length === before.length &&
    next.every(
      (file, i) =>
        file.fileId === before[i].fileId &&
        file.kind === before[i].kind &&
        file.mime === before[i].mime &&
        file.bytes === before[i].bytes,
    )
  );
}

function sameProfile(roster: LiveRoster, peer: LivePeer) {
  return roster.peers.find((p) => p.id === roster.self)?.user === peer.user;
}

function deviceLabel(roster: LiveRoster, peer: LivePeer, web = "Web") {
  const device = peer.device === "quest" ? "Quest" : web;
  const same = roster.peers.filter((p) => p.user === peer.user && p.device === peer.device);
  return device + (same.length > 1 ? " " + (same.findIndex((p) => p.id === peer.id) + 1) : "");
}

export function peerName(roster: LiveRoster, peer: LivePeer) {
  return (sameProfile(roster, peer) ? "You" : peer.name) + " · " + deviceLabel(roster, peer);
}

function speaker(roster: LiveRoster, peer: LivePeer) {
  return sameProfile(roster, peer) ? "your " + deviceLabel(roster, peer, "browser") : peer.name;
}

function connect(host: Host, key: string, project: string, revision: number, profile: string) {
  let ws: WebSocket | undefined, roster: LiveRoster | undefined;
  let timer = 0,
    retry = 0,
    attempts = 0,
    deadline = 0,
    pingAt = 0,
    refreshTimer = 0;
  let closed = false,
    stopping = false,
    following = false,
    match: string[] | undefined;
  let target: LiveView | undefined,
    latestPoint: Point | null = null,
    sketch: Point[] | null = null;
  let sentPoint = "",
    sentSketch = "",
    sentView = "",
    lastSketch = 0;
  const peers = new Map<string, VisualPeer>();
  const previews = new Map<string, number>();
  const presenter = () => roster?.peers.find((p) => p.id === roster?.presenter);
  const presenting = () => !!roster && roster.self === roster.presenter;
  function status() {
    const p = presenter();
    if (!roster) return attempts ? "Periodic updates · accounts only" : "Connecting…";
    if (!p) return roster.peers.length === 1 ? "Only you here" : "Independent";
    if (presenting()) return "Presenting";
    const name = speaker(roster, p);
    return following ? "Following " + name : name[0].toUpperCase() + name.slice(1) + " is presenting";
  }
  function setLayers(ids: string[]) {
    if (JSON.stringify(ids.slice().sort()) !== JSON.stringify(host.hidden().sort())) {
      host.setHidden(ids);
      render();
    }
  }
  function recover() {
    const original = match;
    match = undefined;
    if (original) setLayers(original);
  }
  function release() {
    if (following) study?.apply(null);
    following = false;
    recover();
  }
  function stop() {
    if (!stopping && presenting()) stopping = send({ type: "stop" });
  }
  function render() {
    const slot = study?.slot;
    if (!slot) return;
    const name = presenter();
    const action = presenting() ? "stop" : !name ? "present" : following ? "explore" : "follow";
    const label =
      action === "stop"
        ? "Stop presenting"
        : action === "present"
          ? "Present"
          : action === "explore"
            ? "Explore freely"
            : "Follow " + speaker(roster!, name!);
    const room = host.room();
    const layers = room ? projectLayers(room) : [];
    const hidden = host.hidden();
    const html = `<div class="lt-head"><span role="status">${e(status())}</span>
      ${roster ? `<button type="button" data-live="${action}">${e(label)}</button>` : ""}</div>
    ${following ? `<label><input type="checkbox" data-live-match ${match ? "checked" : ""}>Match project layers</label>` : ""}
    ${layers.length > 1 || room?.annotations.length ? `<details><summary>Project layers · ${layers.length}</summary>${layers.map((l) => `<label><input type="checkbox" data-live-layer="${e(l.id)}" ${hidden.includes(l.id) ? "" : "checked"} ${match ? "disabled" : ""}>${e(l.name)}</label>`).join("")}</details>` : ""}`;
    if (slot.dataset.rendered === html) return;
    const opened = !!slot.querySelector("details[open]");
    const old = slot.contains(document.activeElement)
      ? (document.activeElement as HTMLElement).dataset
      : null;
    slot.classList.add("lt-controls");
    slot.dataset.rendered = html;
    slot.innerHTML = html;
    if (opened) slot.querySelector("details")?.setAttribute("open", "");
    if (old)
      Array.from(slot.querySelectorAll<HTMLElement>("button,input"))
        .find((b) =>
          old.live
            ? b.dataset.live
            : old.liveMatch != null
              ? b.dataset.liveMatch != null
              : b.dataset.liveLayer === old.liveLayer,
        )
        ?.focus({ preventScroll: true });
    slot.onclick = (event) => {
      const action = (event.target as Element).closest<HTMLElement>("[data-live]")?.dataset.live;
      if (!action || slot !== study?.slot || closed || !roster) return;
      if (action === "present") send({ type: action });
      if (action === "stop") stop();
      if (action === "follow" && presenter() && !presenting()) {
        following = true;
        if (target) study.apply(target);
      }
      if (action === "explore") release();
      render();
    };
    slot.onchange = (event) => {
      if (closed || slot !== study?.slot) return;
      const input = event.target as HTMLInputElement;
      if (input.dataset.liveMatch != null && following) {
        if (input.checked) {
          match = host.hidden();
          if (target) setLayers(target.hidden);
        } else recover();
      } else if (input.dataset.liveLayer != null && !match) {
        const ids = new Set(host.hidden());
        if (input.checked) ids.delete(input.dataset.liveLayer);
        else ids.add(input.dataset.liveLayer);
        setLayers([...ids]);
      }
      render();
    };
  }
  function repaint() {
    study?.paint([...peers.values()]);
  }
  function changed(rosterChanged: boolean) {
    repaint();
    if (rosterChanged) render();
    // A modal Study hides the plan. Avoid rebuilding its SVG for every
    // pointer sample, then bring it up to date as the table detaches.
    if (rosterChanged || !study) host.update(rosterChanged);
  }
  function reset() {
    roster = undefined;
    stopping = false;
    peers.clear();
    previews.clear();
    target = undefined;
    release();
    sentSketch = sentView = sentPoint = "";
    latestPoint = sketch = null;
  }
  function send(data: LiveInput) {
    if (!roster || ws?.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(data));
    return true;
  }
  function tick() {
    const now = performance.now();
    if (now >= deadline) {
      lost();
      return;
    }
    if (!roster || !ws) return;
    if (now >= pingAt) {
      send({ type: "ping" });
      pingAt = now + 10000;
    }
    for (const [id, expiry] of previews)
      if (now >= expiry) {
        previews.delete(id);
        const p = peers.get(id);
        if (p) {
          delete p.sketch;
          changed(false);
        }
      }
    // Keep a single most recent sample while the connection is backlogged.
    if (ws.bufferedAmount > 4096 || !peers.size) return;
    const frame: Extract<LiveInput, { type: "motion" }> = { type: "motion" };
    const point = study ? latestPoint : (host.cursor() ?? null);
    if (JSON.stringify(point) !== sentPoint) {
      frame.point = point;
      sentPoint = JSON.stringify(point);
    }
    if (JSON.stringify(sketch) !== sentSketch || (sketch && now - lastSketch > 2000)) {
      frame.sketch = sketch;
      sentSketch = JSON.stringify(sketch);
      lastSketch = now;
    }
    if (!stopping && presenting() && study) {
      const view = { ...study.read(), hidden: host.hidden() };
      if (JSON.stringify(view) !== sentView) {
        frame.view = view;
        sentView = JSON.stringify(view);
      }
    }
    if (Object.keys(frame).length > 1) send(frame);
  }
  function receive(raw: string) {
    if (typeof raw !== "string" || raw.length > 32768) return;
    let data;
    try {
      data = liveFrameSchema.safeParse(JSON.parse(raw));
    } catch {
      return;
    }
    if (!data.success) return;
    const f = data.data;
    deadline = performance.now() + 27000;
    if (f.type === "roster") {
      if (f.peers.find((peer) => peer.id === f.self)?.user !== profile) {
        lost(4401);
        return;
      }
      if (!roster || roster.epoch !== f.epoch || roster.presenter !== f.presenter) {
        stopping = false;
        target = undefined;
        release();
      }
      const joinedNow = !roster;
      roster = f;
      if (joinedNow) send({ type: "ping" });
      attempts = 0;
      sentView = sentPoint = sentSketch = "";
      for (const id of peers.keys())
        if (!f.peers.some((p) => p.id === id)) {
          peers.delete(id);
          previews.delete(id);
        }
      for (const p of f.peers)
        if (p.id !== f.self)
          peers.set(p.id, {
            ...peers.get(p.id),
            id: p.id,
            color: p.color,
            name: peerName(f, p),
          });
      if (!study) stop();
      changed(true);
    } else if (f.type === "refresh") {
      if (!refreshTimer)
        refreshTimer = window.setTimeout(() => {
          refreshTimer = 0;
          host.refresh();
        }, 140);
    } else if (f.type === "motion" && roster) {
      const p = peers.get(f.id);
      if (!p) return;
      if (f.view && f.id === roster.presenter) {
        target = f.view;
        if (following && study) {
          study.apply(target);
          if (match) setLayers(target.hidden);
        }
      }
      if (f.point !== undefined || f.sketch !== undefined) {
        const had = !!p.point;
        if (f.point !== undefined) p.point = f.point ?? undefined;
        if (f.sketch !== undefined) {
          p.sketch = f.sketch ?? undefined;
          if (p.sketch) previews.set(f.id, performance.now() + 5500);
          else previews.delete(f.id);
        }
        changed(had !== !!p.point);
      }
    }
  }
  function disconnect() {
    for (const clear of disconnectListeners) clear();
    const old = ws;
    ws = undefined;
    clearInterval(timer);
    clearTimeout(retry);
    clearTimeout(refreshTimer);
    refreshTimer = 0;
    old?.close();
    reset();
  }
  function lost(code = 1006) {
    if (closed) return;
    disconnect();
    if (code === 4401 || code === 4403) {
      host.denied(code);
      return;
    }
    attempts++;
    changed(true);
    if (code === 4409 || code === 4410) host.refresh();
    if (!document.hidden)
      retry = window.setTimeout(start, Math.min(30000, 1500 * 2 ** Math.min(attempts, 5)));
  }
  function start() {
    if (closed || document.hidden) return;
    deadline = performance.now() + 8000;
    pingAt = performance.now() + 10000;
    const url = new URL("/api/v1/projects/" + encodeURIComponent(project) + "/live", location.origin);
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("revision", String(revision));
    try {
      const socket = (ws = new WebSocket(url, "landform-live." + profile));
      socket.onmessage = (e) => {
        if (socket === ws) receive(e.data);
      };
      socket.onclose = (e) => {
        if (socket === ws) lost(e.code);
      };
      timer = window.setInterval(tick, 50);
    } catch {
      lost();
    }
  }
  function visibility() {
    // Only a fresh, profile-checked room read may start the next visit.
    if (document.hidden) {
      liveTable.leave();
      host.update(true);
    }
  }
  document.addEventListener("visibilitychange", visibility);
  return {
    key,
    start,
    render,
    syncLayers() {
      // The presenter can hide a newly created layer before our HTTP
      // catalog contains it. Keep the follower's original choices in match.
      if (following && match && target) setLayers(target.hidden);
      render();
    },
    repaint,
    status,
    roster: () => roster,
    peers: () => [...peers.values()],
    point(p: Point | null) {
      latestPoint = p;
    },
    sketch(points: Point[] | null) {
      sketch = points && points.length > 1 ? points.slice(-maxLiveSketch) : null;
    },
    explore() {
      if (following) {
        release();
        render();
      }
    },
    detach() {
      stop();
      latestPoint = null;
      release();
    },
    dispose() {
      closed = true;
      document.removeEventListener("visibilitychange", visibility);
      disconnect();
      if (study) {
        study.paint([]);
        study.slot.replaceChildren();
        study.slot.removeAttribute("data-rendered");
        study.slot.onchange = study.slot.onclick = null;
      }
    },
  };
}
