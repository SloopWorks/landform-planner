import type { ARLayer, ARPoint } from "./ar-contract.ts";
import type { MediaFile } from "./mark-media.ts";

/** Wire contract v1. Planner feet, x east, y south, absolute z. The packaged survey uses US survey feet. Live and imported grids use international feet. */
export type Point = ARPoint;
export type Role = "owner" | "editor" | "viewer";
export const MAX_PROJECT_LAYERS = 24;
export const MAX_PROJECT_MARKS = 100;
export interface Profile {
  id: string;
  handle: string;
  name: string;
  color: string;
  units: "imperial" | "metric";
}
export interface ProjectSummary {
  id: string;
  name: string;
  role: Role;
  revision: number;
  updatedAt: number;
}
export interface ProjectLayer {
  id: string;
  name: string;
  version: number;
  author: string;
  authorId: string;
}
export interface MediaLink {
  kind: "image" | "video" | "link";
  url: string;
}
export type MarkMedia = MediaLink | MediaFile;
export interface Annotation {
  id: string;
  label: string;
  color: string;
  points: Point[];
  author: string;
  authorId: string;
  /** Absence means the property's built-in General layer. */
  layerId?: string;
  note?: string;
  media?: MarkMedia[];
  version?: number;
}
export interface Participant {
  id: string;
  name: string;
  color: string;
  point?: Point;
  /** Local transient geometry supplied only by a live connection. */
  sketch?: Point[];
}
export interface Room {
  revision: number;
  role: Role;
  /** Version of the named layers and marks only, scoped to one property. */
  roomVersion?: string;
  /** Named layers only. Every property also has General. */
  layers?: ProjectLayer[];
  annotations: Annotation[];
  participants: Participant[];
}
export type RoomResponse =
  | (Room & { unchanged?: never })
  | (Pick<Room, "revision" | "role" | "participants"> & { unchanged: true; roomVersion: string });
/** Display geometry in local feet. Ground is resolved on the exact headset DEM.
 * Crowns represent supported raster clusters, never individual surveyed trees.
 * Ends are exclusive ring offsets. Roof triangles index the clipped footprint. */
export interface SceneCover {
  source: "lidar" | "mapped" | "none";
  crowns: [east: number, south: number, height: number, radius: number, angle: number, aspect: number][];
  buildings: {
    points: [number, number][];
    ends: number[];
    faces: number[];
    height: number;
    estimated: boolean;
  }[];
}
export interface Scene {
  schemaVersion: 1;
  name: string;
  width: number;
  height: number;
  cols: number;
  rows: number;
  elevations: (number | null)[];
  boundary: [number, number][];
  layers: ARLayer[];
  fieldEligible?: boolean;
  proposedGrade?: boolean;
  terrainNote?: string;
  flags?: [Point, Point];
  defaultLayers: string[];
  image?: string;
  cover?: SceneCover;
}
