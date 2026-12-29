import type { DurableObjectState, WebSocket as Socket } from "@cloudflare/workers-types";
import {
  liveInputSchema,
  maxLivePeers,
  type LiveFrame,
  type LivePeer,
  type LiveRoster,
} from "../../shared/live.ts";
import type { Role } from "../../shared/project.ts";
import { isInvited } from "./access.ts";
import { reply, type Bindings } from "./http.ts";
import { inFrame } from "./project-edits.ts";
import { credential } from "./sessions.ts";

declare const WebSocketPair: typeof import("@cloudflare/workers-types").WebSocketPair;

type Join = { project: string; revision: number; digest: string };
type Visit = Join & {
  authority: string;
  peer: LivePeer;
  role: Role;
  epoch: string | null;
  seen: number;
};
type Access = {
  digest: string;
  user: string;
  device: "quest" | "web";
  expires: number;
  github_id: string;
  name: string;
  color: string;
  role: Role | null;
  revision: number;
  width: number;
  height: number;
};
const leaseMs = 3000;
const idleMs = 45000;

// One hibernatable object per property. Socket attachments hold the visit and
// presenter cycle only. No durable tables, alarms or recorded movements.
export class LiveTabletop {
  private ctx: DurableObjectState;
  private env: Bindings;
  private visits = new Map<Socket, Visit>();
  private rates = new WeakMap<Socket, { since: number; tokens: number; control: number; refresh: number }>();
  private frame = { width: 0, height: 0 };
  private layers = new Set<string>();
  private until = 0;
  private queue = Promise.resolve();
  private changes = 0;
  constructor(ctx: DurableObjectState, env: Bindings) {
    this.ctx = ctx;
    this.env = env;
    for (const ws of ctx.getWebSockets()) {
      const visit = ws.deserializeAttachment() as Visit | null;
      if (visit && ws.readyState === 1) this.visits.set(ws, visit);
    }
  }

  // Preserve WebSocket order across async lease checks. No external data
  // lookup for individual samples on the authorized hot path.
  private turn<T>(work: () => Promise<T>) {
    const task = this.queue.then(work);
    this.queue = task.then(
      () => {},
      () => {
        this.until = 0;
        for (const ws of this.visits.keys()) this.drop(ws, 4503);
      },
    );
    return task;
  }

  private drop(ws: Socket, code: number) {
    if (!this.visits.delete(ws)) return;
    ws.serializeAttachment(null);
    if (ws.readyState === 1) ws.close(code);
  }
  private send(ws: Socket, frame: LiveFrame) {
    if (ws.readyState === 1) ws.send(JSON.stringify(frame));
  }
  private roster(only?: Socket) {
    const visits = [...this.visits.values()];
    const leader = visits.find((v) => v.epoch);
    const common: Omit<LiveRoster, "self"> = {
      type: "roster",
      peers: visits.map((v) => v.peer),
      presenter: leader?.peer.id ?? null,
      epoch: leader?.epoch ?? null,
    };
    for (const [ws, v] of this.visits)
      if (!only || ws === only) this.send(ws, { ...common, self: v.peer.id });
  }
  private refresh() {
    for (const ws of this.visits.keys()) this.send(ws, { type: "refresh" });
  }

  // One indexed batch covers the whole room, including the prospective
  // visitor. A closed or downgraded socket never receives the next roster.
  private async checkAccess(
    join?: Join,
    retry = true,
  ): Promise<{ authority: string; grant: Access | undefined } | undefined> {
    const before = this.changes;
    const active: Visit | undefined = this.visits.values().next().value;
    const project = join?.project ?? active?.project;
    if (!project) return;
    const digests = [
      ...new Set([...this.visits.values()].map((v) => v.digest).concat(join ? [join.digest] : [])),
    ];
    const db = this.env.DB;
    const started = Date.now();
    const authority = await credential(this.env, "live-authority");
    const [accounts, layers] = await db.batch<Record<string, unknown>>([
      db
        .prepare(
          `SELECT s.digest, s.kind device, s.expires, s.person user, u.github_id, u.name, u.color,
          p.revision,p.width,p.height,a.role
        FROM sessions s JOIN profiles u ON u.id=s.person
        LEFT JOIN access a ON a.project=? AND a.person=s.person
        LEFT JOIN projects p ON p.id=a.project
        WHERE s.digest IN (${digests.map(() => "?").join(",")})`,
        )
        .bind(project, ...digests),
      db.prepare("SELECT id FROM project_layers WHERE project=?").bind(project),
    ]);
    const now = Date.now();
    if (now >= started + leaseMs) throw Error("Live room check timed out.");
    // A concurrent HTTP mutation invalidates even an in-flight authorization.
    if (before !== this.changes) {
      if (retry) return this.checkAccess(join, false);
      throw Error("Live access changed during validation.");
    }
    const grants = new Map<string, Access>();
    for (const record of accounts.results) {
      const grant = record as unknown as Access;
      if (grant.expires > now && isInvited(this.env, grant.github_id)) grants.set(grant.digest, grant);
    }
    this.until = started + leaseMs;
    this.layers = new Set(["", ...layers.results.map((row) => String(row.id))]);
    let changed = false;
    for (const [ws, v] of this.visits) {
      const row = grants.get(v.digest);
      const code =
        !row || row.user !== v.peer.user || v.authority !== authority
          ? 4401
          : !row.role || v.project !== project
            ? 4403
            : row.revision !== v.revision
              ? 4409
              : row.role !== v.role
                ? 4410
                : now - v.seen > idleMs
                  ? 4408
                  : 0;
      if (!row || code) {
        this.drop(ws, code);
        changed = true;
        continue;
      }
      this.until = Math.min(this.until, row.expires, v.seen + idleMs);
      this.frame = { width: row.width, height: row.height };
      if (v.peer.name !== row.name || v.peer.color !== row.color) {
        v.peer.name = row.name;
        v.peer.color = row.color;
        ws.serializeAttachment(v);
        changed = true;
      }
    }
    if (changed) this.roster();
    if (join) return { authority, grant: grants.get(join.digest) };
    return undefined;
  }

  fetch(req: Request) {
    if (req.method === "POST") this.changes++;
    this.until = 0;
    return this.turn(async () => {
      // Only this Worker's private binding can invoke the object.
      if (req.method === "POST") {
        await this.checkAccess();
        this.refresh();
        return new Response(null, { status: 204 });
      }
      const project = req.headers.get("project"),
        digest = req.headers.get("session");
      if (!project || !digest || req.headers.get("upgrade") !== "websocket") return reply({}, 400);
      const join = { project, digest, revision: Number(req.headers.get("revision")) };
      const access = await this.checkAccess(join);
      const row = access?.grant;
      if (!row || !access) return reply({}, 401);
      const protocol = req.headers.get("Sec-WebSocket-Protocol");
      if (protocol !== null && protocol !== "landform-live." + row.user) return reply({}, 401);
      if (!row.role) return reply({}, 404);
      if (row.revision !== join.revision) return reply({}, 409);
      if (this.visits.size >= maxLivePeers) return reply({}, 429);
      const { 0: client, 1: ws } = new WebSocketPair();
      const visit: Visit = {
        ...join,
        authority: access.authority,
        role: row.role,
        epoch: null,
        seen: Date.now(),
        peer: {
          id: crypto.randomUUID(),
          user: row.user,
          name: row.name,
          color: row.color,
          device: row.device,
        },
      };
      this.frame = { width: row.width, height: row.height };
      this.until = Math.min(this.until, row.expires);
      this.ctx.acceptWebSocket(ws);
      this.visits.set(ws, visit);
      ws.serializeAttachment(visit);
      this.roster();
      const headers = protocol ? { "Sec-WebSocket-Protocol": protocol } : undefined;
      return new Response(null, { status: 101, webSocket: client, headers } as ResponseInit);
    });
  }

  webSocketMessage(ws: Socket, data: string | ArrayBuffer) {
    // Do not retain large frames behind a pending session check.
    if (typeof data !== "string" || data.length > 4096) data = "";
    return this.turn(async () => {
      const visit = this.visits.get(ws);
      if (!visit) return;
      if (Date.now() >= this.until) await this.checkAccess();
      if (!this.visits.has(ws)) return;
      const now = Date.now();
      const reject = (code = 4400) => {
        this.drop(ws, code);
        this.roster();
      };
      if (!data || typeof data !== "string") return reject();
      let value: unknown;
      try {
        value = JSON.parse(data);
      } catch {
        return reject();
      }
      const parsed = liveInputSchema.safeParse(value);
      if (!parsed.success) return reject();
      const m = parsed.data;
      // Allow short bursts caused by packet batching, bound sustained motion
      // at 20 Hz plus occasional control frames. Close a flooding connection.
      const rate = this.rates.get(ws) ?? { since: now, tokens: 15, control: 6, refresh: 0 };
      const seconds = (now - rate.since) / 1000;
      rate.tokens = Math.min(15, rate.tokens + 20 * seconds);
      rate.control = Math.min(6, rate.control + 2 * seconds);
      rate.since = now;
      this.rates.set(ws, rate);
      if ((m.type === "motion" ? --rate.tokens : --rate.control) < 0) return reject(4429);
      if (now - visit.seen > 5000) {
        visit.seen = now;
        ws.serializeAttachment(visit);
      }
      switch (m.type) {
        case "ping":
          return this.send(ws, { type: "pong" });
        case "refresh":
          if (now >= rate.refresh && visit.role !== "viewer") {
            rate.refresh = now + 3000;
            this.refresh();
          }
          return;
        case "present":
          if ([...this.visits.values()].some((v) => v.epoch)) return this.roster(ws);
          visit.epoch = crypto.randomUUID();
          ws.serializeAttachment(visit);
          return this.roster();
        case "stop":
          if (!visit.epoch) return;
          visit.epoch = null;
          ws.serializeAttachment(visit);
          return this.roster();
        case "motion": {
          const { point, sketch, view } = m;
          if (point && !inFrame(this.frame, point)) return reject();
          if (sketch && (visit.role === "viewer" || sketch.some((p) => !inFrame(this.frame, p))))
            return reject();
          if (view && (!visit.epoch || !inFrame(this.frame, [view.x, view.y, 0]))) return reject();
          // A deleted layer may still appear until the next HTTP refresh.
          if (view) view.hidden = view.hidden.filter((id) => this.layers.has(id));
          for (const peer of this.visits.keys())
            if (peer !== ws) this.send(peer, { ...m, id: visit.peer.id });
        }
      }
    });
  }

  webSocketClose(ws: Socket) {
    return this.turn(async () => {
      if (!this.visits.delete(ws)) return;
      if (Date.now() >= this.until) await this.checkAccess();
      this.roster();
    });
  }
  webSocketError(ws: Socket) {
    return this.webSocketClose(ws);
  }
}
