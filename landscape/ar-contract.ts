/** Landform survey frame in feet. East and south from the grid's NW corner, then absolute elevation. */
export type ARPoint = [number, number, number];
export interface ARPath {
  id: string;
  points: ARPoint[];
  label?: string;
  color?: string;
}
export interface ARPin {
  point: ARPoint;
  label: string;
  color?: string;
}
export interface ARLayer {
  id: string;
  title: string;
  color: string;
  paths: ARPath[];
  pins: ARPin[];
  note?: string;
  weight?: number;
}
