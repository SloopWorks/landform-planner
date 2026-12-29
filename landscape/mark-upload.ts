import type { ProjectSummary } from "../shared/project.ts";
import { fileSize } from "./mark-attachments.ts";
import { WorkspaceError } from "./workspace-client.ts";

// Avoid resending acknowledged bytes on retries. Scope this short-lived
// optimization to the account, immutable Blob and destination. The final
// write still has to pass the Worker's independent authorization checks.
const staged = new WeakMap<Blob, { key: string; until: number }>();

// Files are staged only after explicit submit. A successful mark/property
// write associates them atomically. Retry with the same IDs after an outage.
export async function uploadFiles(
  files: Record<string, Blob>,
  signal: AbortSignal,
  progress: (message: string) => void,
  account: string,
  project?: ProjectSummary,
) {
  const entries = Object.entries(files);
  for (const [index, [id, blob]] of entries.entries()) {
    signal.throwIfAborted();
    const key = JSON.stringify([account, project?.id, project?.revision, id]);
    const known = staged.get(blob);
    if (known?.key === key && known.until > Date.now()) continue;
    progress(`Uploading file ${index + 1} of ${entries.length} · ${fileSize(blob.size)}…`);
    const headers = new Headers({ "content-type": blob.type, "X-Landform-Profile": account });
    if (project) {
      headers.set("X-Project-Id", project.id);
      headers.set("X-Project-Revision", String(project.revision));
    }
    try {
      const response = await fetch("/api/v1/media/" + encodeURIComponent(id), {
        method: "POST",
        headers,
        body: blob instanceof File ? blob.slice(0, blob.size, blob.type) : blob,
        redirect: "error",
        mode: "same-origin",
        cache: "no-store",
        credentials: "same-origin",
        signal: AbortSignal.any ? AbortSignal.any([signal, AbortSignal.timeout(300000)]) : signal,
      });
      const reply = await response.json().catch(() => undefined);
      if (!response.ok || reply?.ok !== true) {
        const reason = typeof reply?.message === "string" ? reply.message : "The file could not be uploaded.";
        throw new WorkspaceError(
          response.status,
          reason + (response.status === 409 ? " Remove and reselect the file if needed." : ""),
        );
      }
      staged.set(blob, { key, until: Date.now() + 60 * 60 * 1000 });
    } catch (error) {
      if (signal.aborted) throw Error("Upload canceled. Your draft is still here.");
      if (error instanceof WorkspaceError) throw error;
      throw Error("Upload interrupted. Your draft is still here. Try saving again.");
    }
  }
  signal.throwIfAborted();
}
