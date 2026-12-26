import type { Profile, ProjectSummary, Room, Point } from "../shared/project.ts";

export interface WorkspaceBridge {
  enablePlanner?(userId?: string): void;
  name(): string;
  finerImage?(): boolean;
  capture(finer?: boolean): Promise<{ snapshot: unknown; scene: unknown; imageNote?: string }>;
  saved?(): void;
  restore(snapshot: unknown): Promise<void>;
  units(value: Profile["units"]): void;
  reset(): void;
  showRoom(value: Room | null): void;
  draw(kind: "pin" | "line"): Promise<Point[]>;
  focus(point: Point): void;
  cursor(): Point | undefined;
}

export type Member = Pick<Profile, "id" | "handle" | "name"> & Pick<ProjectSummary, "role">;
export type Project = { project: ProjectSummary; notes: string };
export type Me = {
  user: Profile | null;
  loginEnabled: boolean;
  access?: "demo" | "full";
  emailLoginEnabled?: boolean;
};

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
): Promise<T> {
  const timeout = AbortSignal.timeout(25000);
  const response = await fetch("/api/v1" + path, {
    method,
    mode: "same-origin",
    credentials: "same-origin",
    redirect: "error",
    cache: "no-store",
    signal: signal && AbortSignal.any ? AbortSignal.any([signal, timeout]) : signal ?? timeout,
    headers: body === undefined ? {} : { "content-type": "application/json" },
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

/** One bounded request at a time. Leave invalidates in-flight reads and scheduled heartbeats. */
export function roomLink(
  id: string,
  bridge: WorkspaceBridge,
  update: (room: Room) => void,
  failed: (error: unknown) => void,
) {
  const path = projectPath(id) + "/room";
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
    const send = Date.now() - heartbeat >= 12000;
    const timeout = setTimeout(() => job.abort(), 15000);
    try {
      const next = await request<Room>(
        path,
        send ? "POST" : "GET",
        send ? { point: bridge.cursor() } : undefined,
        controller.signal,
      );
      if (current !== generation) return;
      if (send) heartbeat = Date.now();
      update(next);
    } catch (error) {
      if (current === generation) failed(error);
    } finally {
      clearTimeout(timeout);
      if (current === generation) timer = window.setTimeout(poll, 4200);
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
      document.removeEventListener("visibilitychange", visibility);
      if (notify)
        void request(path, "DELETE", {}).catch(() => {
          /* Presence expires server-side. */
        });
    },
  };
}
