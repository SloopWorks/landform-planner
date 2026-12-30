import type { Profile, ProjectSummary, Room, RoomResponse, Point } from "../shared/project.ts";
import type { coveredStroke } from "./workspace-paint.ts";

import type { EditTool } from "./edit-tools.ts";
import type { GradeInfo, GradeStroke } from "./grade.ts";
import type { XY } from "./types.ts";

export type MarkTool = EditTool;

export interface WorkspaceBridge {
  enablePlanner?(userId?: string): void;
  hosted: boolean;
  localDrawings?: import("../shared/schema.ts").ProjectDraft;
  localDrawingFiles?: Record<string,string>;
  name(): string;
  gradeInfo(): GradeInfo;
  grade(action: GradeStroke | "undo" | "clear"): GradeInfo;
  spacing(): number;
  positionFix(fix: import("./ar-phone.ts").PhoneFix): { point: Point; correction: number } | undefined;
  gridBearing(point: Point, degrees: number): number | undefined;
  presence(enabled: boolean): void;
  measure: {
    format(n: number, unit: string, precision?: number): string;
    factor(unit: string): number;
    symbol(unit: string): string;
    subscribe(change: () => void): void;
  };
  finerImage?(): boolean;
  capture(finer?: boolean, checkWorkspace?: () => void): Promise<{
    snapshot: import("../shared/schema.ts").Snapshot;
    scene: unknown;
    imageNote?: string;
    assertCurrent(): void;
    onSaved(): void;
  }>;
  restore(snapshot: unknown): Promise<void>;
  units(value: Profile["units"]): void;
  reset(): void;
  clearProjectOutputs?(): void;
  showRoom(value: Room | null, local?: boolean): void;
  checkPoint(point: [number, number]): Point | undefined;
  reviewPath(points: Point[]): Point[] | undefined;
  outlinePoints(path: [number, number][]): Point[] | undefined;
  draw(
    kind: MarkTool,
    options: {
      color: string;
      signal: AbortSignal;
      coveredStroke: typeof coveredStroke;
      start?: XY;
      review?: boolean;
      manualOnly?: boolean;
      radius?: number;
      progress?: (points: Point[]) => void;
    },
  ): Promise<Point[]>;
  focus(point: Point, mapOnly?: boolean): void;
  cursor(): Point | undefined;
  tabletop():void;
}

export type Member = Pick<Profile, "id" | "handle" | "name"> & Pick<ProjectSummary, "role">;
export type Project = { project: ProjectSummary; notes: string };
export type { Me } from "../shared/account.ts";

export class WorkspaceError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function request<T>(
  path: string,
  method = "GET",
  body?: unknown,
  signal?: AbortSignal,
  profile?: string,
): Promise<T> {
  const timeout = AbortSignal.timeout(25000);
  const response = await fetch("/api/v1" + path, {
    method,
    mode: "same-origin",
    credentials: "same-origin",
    redirect: "error",
    cache: "no-store",
    signal: signal && AbortSignal.any ? AbortSignal.any([signal, timeout]) : (signal ?? timeout),
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(profile ? { "X-Landform-Profile": profile } : {}),
      ...(method === "GET" && /^\/projects\/[a-f0-9-]{36}$/.test(path) ? { "X-Landform-Evidence": "1" } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.status === 204) return undefined as T;
  const payload = await response.json().catch(() => undefined);
  if (!response.ok)
    throw new WorkspaceError(
      response.status,
      typeof payload?.message === "string"
        ? payload.message
        : "The project service is unavailable. Try again.",
    );
  if (!payload)
    throw new WorkspaceError(502, "The project service returned an incomplete response. Try again.");
  return payload as T;
}

export const projectPath = (id: string) => "/projects/" + encodeURIComponent(id);
export const mediaUrl = (project: string, fileId: string) =>
  "/api/v1" + projectPath(project) + "/media/" + encodeURIComponent(fileId);

/** Only the two collections can come from the last successful poll. */
function completeRoom(id: string, next: RoomResponse, previous?: Room): Room {
  const { roomVersion, revision, role, participants } = next;
  const invalid = new WorkspaceError(502, "The project service returned an incomplete room. Try again.");
  if (
    !Number.isSafeInteger(revision) ||
    !["owner", "editor", "viewer"].includes(role) ||
    !Array.isArray(participants) ||
    (roomVersion !== undefined &&
      (typeof roomVersion !== "string" ||
        !roomVersion.startsWith(id + ":") ||
        !/^\d{1,19}$/.test(roomVersion.slice(id.length + 1))))
  )
    throw invalid;
  if (next.unchanged === true) {
    if (
      !previous ||
      !roomVersion ||
      previous.roomVersion !== roomVersion ||
      "annotations" in next ||
      "layers" in next
    )
      throw invalid;
    return { ...previous, revision, role, participants };
  }
  if (
    !Array.isArray(next.annotations) ||
    ((roomVersion || next.layers !== undefined) && !Array.isArray(next.layers))
  )
    throw invalid;
  return next;
}

/** One bounded request at a time. Leave invalidates in-flight reads and scheduled heartbeats. */
export function roomLink(
  id: string,
  bridge: WorkspaceBridge,
  update: (room: Room) => void,
  failed: (error: unknown) => void,
  presence: boolean,
  profile: string,
) {
  const path = projectPath(id) + "/room";
  let cached: Room | undefined;
  let generation = 0,
    heartbeat = 0,
    timer = 0,
    controller: AbortController | undefined;
  function pause() {
    ++generation;
    controller?.abort();
    clearTimeout(timer);
  }
  async function poll() {
    pause();
    if (document.hidden) return;
    const current = generation;
    const job = (controller = new AbortController());
    const send = presence && Date.now() - heartbeat >= 12000;
    const timeout = setTimeout(() => job.abort(), 15000);
    try {
      const next = await request<RoomResponse>(
        cached?.roomVersion ? path + "?since=" + encodeURIComponent(cached.roomVersion) : path,
        send ? "POST" : "GET",
        send ? { point: bridge.cursor() } : undefined,
        controller.signal,
        profile,
      );
      if (current !== generation) return;
      cached = completeRoom(id, next, cached);
      if (send) heartbeat = Date.now();
      update(cached);
    } catch (error) {
      if (current === generation) {
        cached = undefined;
        failed(error);
      }
    } finally {
      clearTimeout(timeout);
      if (current === generation) timer = window.setTimeout(poll, presence ? 4200 : 25000);
    }
  }
  function visibility() {
    heartbeat = 0;
    void poll();
  }
  document.addEventListener("visibilitychange", visibility);
  return {
    poll,
    leave(notify = true) {
      pause();
      cached = undefined;
      document.removeEventListener("visibilitychange", visibility);
      if (notify && presence)
        void request(path, "DELETE", {}, undefined, profile).catch(() => {
          /* Presence expires server-side. */
        });
    },
  };
}
