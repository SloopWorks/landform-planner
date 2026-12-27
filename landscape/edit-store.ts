import type { Annotation, Profile, ProjectLayer, Room } from "../shared/project.ts";
import { MAX_PROJECT_LAYERS, MAX_PROJECT_MARKS } from "../shared/project.ts";
import { annotationSchema, projectDraftSchema, projectLayerSchema } from "../shared/schema.ts";

export type Mark = Omit<Annotation, "author" | "authorId" | "version">;
export type EditCommand =
  | { kind: "layer"; name: string; previous?: ProjectLayer }
  | { kind: "mark"; mark: Mark; previous?: Annotation }
  | { kind: "removeLayer"; previous: ProjectLayer }
  | { kind: "removeMark"; previous: Annotation };

export const localRoom = (): Room => ({
  layers: [],
  annotations: [],
  participants: [],
  role: "owner",
  revision: 1,
});
export const canEdit = (room: Room, user: Pick<Profile, "id">, mark: Annotation) =>
  room.role === "owner" || (room.role === "editor" && user.id === mark.authorId);

export function drafts(room: Room) {
  return projectDraftSchema.parse({
    layers: room.layers?.map(({ id, name }) => ({ id, name })) ?? [],
    annotations: room.annotations.map(({ author, authorId, version, ...mark }) => mark),
  });
}

// Map a reviewed edit to a single versioned write. Reuse the same admission
// rules for a tab-local draft. The Worker independently authorizes every write.
export function commandRequest(room: Room, user: Pick<Profile, "id">, command: EditCommand) {
  const { previous, kind } = command;
  const layer = kind === "layer" || kind === "removeLayer";
  const removing = kind === "removeMark" || kind === "removeLayer";
  const { revision, role, layers = [], annotations } = room;
  if (
    role === "viewer" ||
    (layer && role !== "owner") ||
    (!layer && previous && !canEdit(room, user, previous))
  )
    throw Error("You no longer have permission to make this edit.");
  const current = (layer ? layers : annotations).find((a) => a.id === previous?.id);
  if (previous && (!current || current.version !== previous.version))
    throw Error("This item changed. Open it again before editing.");
  const version = previous ? (previous.version ?? 1) : undefined;
  let data: object = {};
  if (kind === "mark") {
    const { mark } = command;
    if (previous && previous.id !== mark.id) throw Error("Choose the original mark.");
    if (!previous && annotations.length >= MAX_PROJECT_MARKS)
      throw Error("This property has reached its mark limit.");
    if (mark.layerId && !layers.some((l) => l.id === mark.layerId)) throw Error("Choose an available layer.");
    const parsed = annotationSchema.safeParse({ ...mark, revision });
    if (!parsed.success)
      throw Error("Check the title, note and media. Use public HTTPS links and omit angle brackets.");
    data = parsed.data;
  } else if (kind === "layer") {
    const parsed = projectLayerSchema.safeParse({ name: command.name, revision });
    if (!parsed.success) throw Error("Choose a name other than General, without angle brackets.");
    if (!previous && layers.length >= MAX_PROJECT_LAYERS)
      throw Error("This property has reached its layer limit.");
    if (layers.some((l) => l.id !== previous?.id && l.name.toLowerCase() === parsed.data.name.toLowerCase()))
      throw Error("That layer name is taken.");
    data = parsed.data;
  } else if (kind === "removeLayer" && annotations.some((a) => a.layerId === previous.id))
    throw Error("Move or remove the marks on this layer first.");
  return {
    path: (layer ? "/layers" : "/annotations") + (previous ? "/" + encodeURIComponent(previous.id) : ""),
    method: removing ? "DELETE" : previous ? "PUT" : "POST",
    body: { ...data, revision, ...(version && { version }) },
  };
}

export function applyDraft(room: Room, user: Pick<Profile, "id" | "name">, command: EditCommand) {
  commandRequest(room, user, command);
  const { previous, kind } = command;
  const by = { author: user.name, authorId: user.id, version: (previous?.version ?? 0) + 1 };
  const next = { ...room, layers: [...(room.layers ?? [])], annotations: [...room.annotations] };
  if (kind === "removeLayer") next.layers = next.layers.filter((l) => l.id !== previous.id);
  if (kind === "removeMark") next.annotations = next.annotations.filter((a) => a.id !== previous.id);
  if (kind === "layer") {
    const layer = { ...by, id: previous?.id ?? crypto.randomUUID(), name: command.name.trim() };
    if (previous) next.layers[next.layers.findIndex((l) => l.id === previous.id)] = layer;
    else next.layers.push(layer);
  }
  if (kind === "mark") {
    const mark = { ...by, ...command.mark };
    if (previous) next.annotations[next.annotations.findIndex((a) => a.id === previous.id)] = mark;
    else next.annotations.push(mark);
  }
  return next;
}
