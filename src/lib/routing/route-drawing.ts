// Lays planned routes out in a box for drawing with plain Views (no SVG in this app):
// each route becomes straight segments (left, top, length, angle) and each obstacle a point.
// North is up; one scale for both axes so turns keep their real angles.

import type { LatLng } from '../obstacle-map/types';

export type Segment = { left: number; top: number; length: number; angleDeg: number };
export type Point = { x: number; y: number };

/** Long routes are thinned to about this many segments: enough for the shape, few Views. */
const MAX_SEGMENTS = 60;

export type Layout = {
  project: (p: LatLng) => Point;
  segments: (points: readonly LatLng[]) => Segment[];
};

export function layoutRoutes(routes: readonly (readonly LatLng[])[], width: number, height: number, pad: number): Layout {
  const all = routes.flat();
  const lat0 = all.length ? all.reduce((s, p) => s + p.lat, 0) / all.length : 0;
  const kx = Math.cos((lat0 * Math.PI) / 180);
  const xs = all.map((p) => p.lng * kx);
  const ys = all.map((p) => -p.lat);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const spanX = Math.max(1e-9, Math.max(...xs) - minX);
  const spanY = Math.max(1e-9, Math.max(...ys) - minY);
  const scale = Math.min((width - 2 * pad) / spanX, (height - 2 * pad) / spanY);
  const offX = (width - spanX * scale) / 2;
  const offY = (height - spanY * scale) / 2;
  const project = (p: LatLng): Point => ({ x: offX + (p.lng * kx - minX) * scale, y: offY + (-p.lat - minY) * scale });

  const segments = (points: readonly LatLng[]): Segment[] => {
    const step = Math.max(1, Math.ceil((points.length - 1) / MAX_SEGMENTS));
    const kept = points.filter((_, i) => i % step === 0 || i === points.length - 1);
    const out: Segment[] = [];
    for (let i = 0; i < kept.length - 1; i++) {
      const a = project(kept[i]);
      const b = project(kept[i + 1]);
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      if (length < 0.5) continue;
      // A View rotates about its centre: place the centre at the segment's midpoint.
      out.push({
        left: (a.x + b.x) / 2 - length / 2,
        top: (a.y + b.y) / 2,
        length,
        angleDeg: (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI,
      });
    }
    return out;
  };
  return { project, segments };
}
