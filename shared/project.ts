import type { ARLayer, ARPoint } from "../landscape/ar-contract.ts";

/** Wire contract v1. Distances in survey feet, x east, y south, absolute z. */
export type Point = ARPoint;
export type Role = "owner" | "editor" | "viewer";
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
export interface Annotation {
  id: string;
  label: string;
  color: string;
  points: Point[];
  author: string;
  authorId: string;
}
export interface Participant {
  id: string;
  name: string;
  color: string;
  point?: Point;
}
export interface Room {
  revision: number;
  role: Role;
  annotations: Annotation[];
  participants: Participant[];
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
  terrainNote?: string;
  flags?: [Point, Point];
  defaultLayers: string[];
  image?: string;
}
