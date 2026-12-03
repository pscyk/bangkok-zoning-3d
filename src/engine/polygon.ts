import {
  Clipper,
  FillRule,
  Path64,
  Paths64,
  Point64,
} from 'clipper2-js';
import type { Ring2D, Vec2 } from './types';

const CLIPPER_SCALE = 1000; // 1 mm precision

export function signedArea(ring: Ring2D): number {
  if (ring.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % ring.length];
    sum += x1 * y2 - x2 * y1;
  }
  return sum * 0.5;
}

export function polygonArea(ring: Ring2D): number {
  return Math.abs(signedArea(ring));
}

export function polygonsArea(rings: Ring2D[]): number {
  let total = 0;
  for (const r of rings) total += polygonArea(r);
  return total;
}

export function ensureCCW(ring: Ring2D): Ring2D {
  if (signedArea(ring) < 0) {
    return [...ring].reverse();
  }
  return [...ring];
}

export function polygonPerimeter(ring: Ring2D): number {
  if (ring.length < 2) return 0;
  let perim = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    perim += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return perim;
}

export function edgeLength(ring: Ring2D, edgeIndex: number): number {
  const n = ring.length;
  if (n < 2) return 0;
  const a = ring[((edgeIndex % n) + n) % n];
  const b = ring[(((edgeIndex + 1) % n) + n) % n];
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

/** Area-weighted centroid of a simple polygon */
export function polygonCentroid(ring: Ring2D): Vec2 {
  const n = ring.length;
  if (n === 0) return [0, 0];
  let cx = 0;
  let cy = 0;
  let a = 0;
  for (let i = 0; i < n; i++) {
    const [x0, y0] = ring[i];
    const [x1, y1] = ring[(i + 1) % n];
    const cross = x0 * y1 - x1 * y0;
    a += cross;
    cx += (x0 + x1) * cross;
    cy += (y0 + y1) * cross;
  }
  if (Math.abs(a) < 1e-9) {
    const sx = ring.reduce((acc, p) => acc + p[0], 0);
    const sy = ring.reduce((acc, p) => acc + p[1], 0);
    return [sx / n, sy / n];
  }
  return [cx / (3 * a), cy / (3 * a)];
}

/**
 * Inward unit normal for edge i -> (i+1) of a CCW polygon.
 * For CCW winding, left-hand normal (-dy, dx) points into the interior.
 */
export function edgeInwardNormalCCW(ring: Ring2D, edgeIndex: number): Vec2 {
  const n = ring.length;
  const a = ring[((edgeIndex % n) + n) % n];
  const b = ring[(((edgeIndex + 1) % n) + n) % n];
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) return [0, 1];
  return [-dy / len, dx / len];
}

function ringToPath64(ring: Ring2D): Path64 {
  const p = new Path64();
  for (const [x, y] of ring) {
    p.push(
      new Point64(Math.round(x * CLIPPER_SCALE), Math.round(y * CLIPPER_SCALE))
    );
  }
  // Clipper2 treats positive Clipper.area(p) as outer solid ring (shrinks on negative delta).
  // Ensure positive orientation in Clipper2's convention so inward offsets ALWAYS shrink!
  if (!Clipper.isPositive(p)) {
    return Clipper.reversePath(p);
  }
  return p;
}

function paths64ToRings(paths: Paths64): Ring2D[] {
  const result: Ring2D[] = [];
  for (const path of paths) {
    if (path.length < 3) continue;
    // Keep only positive-area outer rings (skip interior holes) above 1 m²
    if (!Clipper.isPositive(path)) continue;
    const ring: Ring2D = [];
    for (const pt of path) {
      const x = pt.x / CLIPPER_SCALE;
      const y = pt.y / CLIPPER_SCALE;
      const prev = ring[ring.length - 1];
      if (!prev || Math.hypot(x - prev[0], y - prev[1]) >= 0.01) {
        ring.push([x, y]);
      }
    }
    while (
      ring.length >= 3 &&
      Math.hypot(
        ring[0][0] - ring[ring.length - 1][0],
        ring[0][1] - ring[ring.length - 1][1]
      ) < 0.01
    ) {
      ring.pop();
    }
    if (ring.length < 3) continue;
    const ccw = ensureCCW(ring);
    if (polygonArea(ccw) >= 1.0) {
      result.push(ccw);
    }
  }
  return result;
}

/**
 * Build an exact circumscribed Minkowski capsule (stadium polygon) of radius `radiusM`
 * around segment A->B. Circumscribed arc facets guarantee >= radiusM clearance
 * everywhere around concave/reflex vertices without undercutting.
 */
function buildEdgeCapsulePath64(
  a: Vec2,
  b: Vec2,
  radiusM: number,
  steps = 6
): Path64 {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  // +1.5mm buffer overcomes 1mm integer grid rounding so strict >= radiusM clearance always holds
  const effectiveR = radiusM + 0.0015;
  const rCirc = effectiveR / Math.cos(Math.PI / (2 * steps));
  const pts: Vec2[] = [];

  if (len < 1e-6) {
    for (let i = 0; i < steps * 2; i++) {
      const ang = (Math.PI * 2 * i) / (steps * 2);
      pts.push([a[0] + rCirc * Math.cos(ang), a[1] + rCirc * Math.sin(ang)]);
    }
    return ringToPath64(pts);
  }

  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;
  const startA = Math.atan2(ny, nx);
  const startB = Math.atan2(-ny, -nx);
  const dTheta = Math.PI / steps;

  // Circumscribed tangent vertices: straight sides lie at exact effectiveR, chords >= effectiveR
  for (let i = 0; i < steps; i++) {
    const ang = startA + (i + 0.5) * dTheta;
    pts.push([a[0] + rCirc * Math.cos(ang), a[1] + rCirc * Math.sin(ang)]);
  }
  for (let i = 0; i < steps; i++) {
    const ang = startB + (i + 0.5) * dTheta;
    pts.push([b[0] + rCirc * Math.cos(ang), b[1] + rCirc * Math.sin(ang)]);
  }

  return ringToPath64(pts);
}

/**
 * Exact inward offset of polygons by `deltaM` (negative delta = shrink inward).
 * Uses exact circumscribed Minkowski edge-capsule boolean subtraction via Clipper.Difference.
 */
export function offsetPolygons(rings: Ring2D[], deltaM: number): Ring2D[] {
  if (rings.length === 0) return [];
  if (Math.abs(deltaM) < 1e-4) return rings.map((r) => ensureCCW(r));

  const insetM = Math.abs(deltaM);
  const result: Ring2D[] = [];

  for (const ring of rings) {
    const ccw = ensureCCW(ring);
    const n = ccw.length;
    if (n < 3) continue;

    const subject = new Paths64();
    subject.push(ringToPath64(ccw));

    const clips = new Paths64();
    for (let i = 0; i < n; i++) {
      clips.push(buildEdgeCapsulePath64(ccw[i], ccw[(i + 1) % n], insetM, 4));
    }

    const diff = Clipper.Difference(subject, clips, FillRule.NonZero);
    result.push(...paths64ToRings(diff));
  }

  return result;
}

/**
 * Exact variable-edge inward setback for ANY arbitrary polygon (convex or concave).
 * - Non-road edges get `sideRearSetbackM`
 * - Road edges (`roadEdgeIndices`) get either their per-edge setback from `perEdgeFrontSetbackM`
 *   or the default `frontSetbackM` (supporting corner plots facing roads of different widths!).
 *
 * Computes `Plot \ union_i Capsule(edge_i, s_i)` via exact Clipper.Difference.
 */
export function computeSetbackPolygons(
  plotCCW: Ring2D,
  roadEdgeIndices: number[],
  frontSetbackM: number,
  sideRearSetbackM: number,
  perEdgeFrontSetbackM?: Map<number, number>
): Ring2D[] {
  const n = plotCCW.length;
  if (n < 3) return [];

  const roadSet = new Set(
    roadEdgeIndices.map((idx) => ((idx % n) + n) % n)
  );

  const subject = new Paths64();
  subject.push(ringToPath64(plotCCW));

  const clips = new Paths64();
  for (let i = 0; i < n; i++) {
    const req = roadSet.has(i)
      ? (perEdgeFrontSetbackM?.get(i) ?? frontSetbackM)
      : sideRearSetbackM;
    if (req > 1e-4) {
      clips.push(buildEdgeCapsulePath64(plotCCW[i], plotCCW[(i + 1) % n], req));
    }
  }

  if (clips.length === 0) return [ensureCCW(plotCCW)];

  const diff = Clipper.Difference(subject, clips, FillRule.NonZero);
  return paths64ToRings(diff);
}

/**
 * Exact Clipper2 half-plane intersection of polygon rings.
 * Keeps all points P where dot(P - linePoint, inwardNormal) >= minDistance,
 * splitting concave U/C plots cleanly into disjoint CCW polygons without bridge edges.
 */
export function clipPolygonsHalfPlane(
  rings: Ring2D[],
  linePoint: Vec2,
  inwardNormal: Vec2,
  minDistance: number
): Ring2D[] {
  if (rings.length === 0) return [];
  const nLen = Math.hypot(inwardNormal[0], inwardNormal[1]);
  if (nLen < 1e-9) return [];
  const nx = inwardNormal[0] / nLen;
  const ny = inwardNormal[1] / nLen;
  const tx = -ny;
  const ty = nx;

  const baseX = linePoint[0] + minDistance * nx;
  const baseY = linePoint[1] + minDistance * ny;

  let tMin = Infinity;
  let tMax = -Infinity;
  let nMax = -Infinity;

  const subject = new Paths64();
  for (const r of rings) {
    if (r.length < 3) continue;
    const ccw = ensureCCW(r);
    subject.push(ringToPath64(ccw));
    for (const pt of ccw) {
      const dx = pt[0] - baseX;
      const dy = pt[1] - baseY;
      const tVal = dx * tx + dy * ty;
      const nVal = dx * nx + dy * ny;
      if (tVal < tMin) tMin = tVal;
      if (tVal > tMax) tMax = tVal;
      if (nVal > nMax) nMax = nVal;
    }
  }

  if (subject.length === 0 || nMax <= 1e-6) return [];

  const pad = Math.max(100, (tMax - tMin) + Math.max(0, nMax));
  const tLo = tMin - pad;
  const tHi = tMax + pad;
  const nHi = nMax + pad;

  const halfPlaneRing: Ring2D = [
    [baseX + tLo * tx, baseY + tLo * ty],
    [baseX + tHi * tx, baseY + tHi * ty],
    [baseX + tHi * tx + nHi * nx, baseY + tHi * ty + nHi * ny],
    [baseX + tLo * tx + nHi * nx, baseY + tLo * ty + nHi * ny],
  ];

  const clip = new Paths64();
  clip.push(ringToPath64(halfPlaneRing));

  const intersected = Clipper.Intersect(subject, clip, FillRule.NonZero);
  return paths64ToRings(intersected);
}

/**
 * Half-plane clip returning the largest resulting CCW ring (for single-ring callers).
 */
export function clipRingHalfPlane(
  ring: Ring2D,
  linePoint: Vec2,
  inwardNormal: Vec2,
  minDistance: number
): Ring2D {
  const res = clipPolygonsHalfPlane([ring], linePoint, inwardNormal, minDistance);
  if (res.length === 0) return [];
  let best = res[0];
  let bestArea = polygonArea(best);
  for (let i = 1; i < res.length; i++) {
    const a = polygonArea(res[i]);
    if (a > bestArea) {
      bestArea = a;
      best = res[i];
    }
  }
  return best;
}

/**
 * Exact boolean intersection of two polygon ring sets via Clipper2 (returns disjoint CCW outer rings).
 */
export function intersectPolygons(a: Ring2D[], b: Ring2D[]): Ring2D[] {
  if (a.length === 0 || b.length === 0) return [];
  const subject = new Paths64();
  for (const r of a) {
    if (r.length < 3) continue;
    subject.push(ringToPath64(ensureCCW(r)));
  }
  const clip = new Paths64();
  for (const r of b) {
    if (r.length < 3) continue;
    clip.push(ringToPath64(ensureCCW(r)));
  }
  if (subject.length === 0 || clip.length === 0) return [];
  const intersected = Clipper.Intersect(subject, clip, FillRule.NonZero);
  return paths64ToRings(intersected);
}

/**
 * Exact boolean union of polygon rings via Clipper2 (returns disjoint CCW outer rings).
 */
export function unionPolygons(rings: Ring2D[]): Ring2D[] {
  if (rings.length === 0) return [];
  const subject = new Paths64();
  for (const r of rings) {
    if (r.length < 3) continue;
    subject.push(ringToPath64(ensureCCW(r)));
  }
  if (subject.length === 0) return [];
  const unioned = Clipper.Union(subject, undefined, FillRule.NonZero);
  return paths64ToRings(unioned);
}

/**
 * Hole-aware net area (m²) of the exact Clipper2 union of `rings`.
 *
 * `unionPolygons` deliberately returns only positive-area OUTER rings, which silently
 * discards interior courtyards (O-shaped / donut floor plates). This helper sums the
 * SIGNED Clipper area across ALL union output paths, so outer rings add and interior
 * courtyard holes subtract — giving the true net built footprint.
 */
export function unionPolygonsNetArea(rings: Ring2D[]): number {
  if (rings.length === 0) return 0;
  const subject = new Paths64();
  for (const r of rings) {
    if (r.length < 3) continue;
    subject.push(ringToPath64(ensureCCW(r)));
  }
  if (subject.length === 0) return 0;
  const unioned = Clipper.Union(subject, undefined, FillRule.NonZero);
  let total = 0;
  for (const path of unioned) {
    if (path.length < 3) continue;
    total += Clipper.area(path) / (CLIPPER_SCALE * CLIPPER_SCALE);
  }
  return Math.max(0, total);
}

/**
 * Independent geometry verifier: exact minimum Euclidean distance (m) from any vertex or
 * edge midpoint of `slabRings` to the segment `edgeA -> edgeB`.
 *
 * Used to MEASURE real front / side / rear setbacks from generated floor slabs instead of
 * trusting the boolean that produced them. Returns `Infinity` when there are no rings.
 */
export function minDistanceToPlotEdge(
  slabRings: Ring2D[],
  edgeA: Vec2,
  edgeB: Vec2
): number {
  let minSq = Infinity;
  for (const ring of slabRings) {
    const n = ring.length;
    if (n === 0) continue;
    for (let i = 0; i < n; i++) {
      const p = ring[i];
      const dSq = pointToSegmentDistSq(p, edgeA, edgeB);
      if (dSq < minSq) minSq = dSq;
      if (n >= 2) {
        const q = ring[(i + 1) % n];
        const mid: Vec2 = [(p[0] + q[0]) * 0.5, (p[1] + q[1]) * 0.5];
        const mSq = pointToSegmentDistSq(mid, edgeA, edgeB);
        if (mSq < minSq) minSq = mSq;
      }
    }
  }
  return minSq === Infinity ? Infinity : Math.sqrt(minSq);
}

/**
 * Uniform outward Minkowski buffer of a single polygon ring by `deltaM` meters
 * using Clipper2 Union of the polygon and its edge capsules (avoids concave distortion).
 */
export function outwardBufferPolygon(ring: Ring2D, deltaM: number): Ring2D {
  if (ring.length < 3) return [...ring];
  const ccw = ensureCCW(ring);
  if (deltaM <= 1e-4) return ccw;

  const subject = new Paths64();
  subject.push(ringToPath64(ccw));
  const n = ccw.length;
  for (let i = 0; i < n; i++) {
    subject.push(buildEdgeCapsulePath64(ccw[i], ccw[(i + 1) % n], deltaM));
  }

  const unioned = Clipper.Union(subject, undefined, FillRule.NonZero);
  const outRings = paths64ToRings(unioned);
  if (outRings.length === 0) return ccw;
  let best = outRings[0];
  let bestArea = polygonArea(best);
  for (let i = 1; i < outRings.length; i++) {
    const a = polygonArea(outRings[i]);
    if (a > bestArea) {
      bestArea = a;
      best = outRings[i];
    }
  }
  return best;
}

/**
 * Compute CCW convex hull of a point ring using Andrew's monotone chain.
 */
export function computeConvexHull(ring: Ring2D): Ring2D {
  if (ring.length < 3) return [...ring];
  const pts = [...ring].sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));
  const cross = (o: Vec2, a: Vec2, b: Vec2) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

  const lower: Vec2[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 1e-9) {
      lower.pop();
    }
    lower.push(p);
  }

  const upper: Vec2[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 1e-9) {
      upper.pop();
    }
    upper.push(p);
  }

  lower.pop();
  upper.pop();
  const hull = lower.concat(upper);
  return hull.length >= 3 ? ensureCCW(hull) : [...ring];
}

function pointToSegmentDistSq(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  if (l2 < 1e-12) {
    const px = p[0] - a[0];
    const py = p[1] - a[1];
    return px * px + py * py;
  }
  const t = Math.max(
    0,
    Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)
  );
  const cx = a[0] + t * dx;
  const cy = a[1] + t * dy;
  const rx = p[0] - cx;
  const ry = p[1] - cy;
  return rx * rx + ry * ry;
}

function signedDistanceToRing(pt: Vec2, ring: Ring2D): number {
  let minSq = Infinity;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const dSq = pointToSegmentDistSq(pt, ring[i], ring[(i + 1) % n]);
    if (dSq < minSq) minSq = dSq;
  }
  const dist = Math.sqrt(minSq);
  return pointInRing(pt, ring) ? dist : -dist;
}

function maxInscribedRadiusOfRing(ring: Ring2D, precision = 0.08): number {
  if (ring.length < 3 || polygonArea(ring) < 1.0) return 0;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of ring) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }

  const width = maxX - minX;
  const height = maxY - minY;
  const cellSize = Math.min(width, height);
  if (cellSize <= 1e-4) return 0;

  const SQRT2 = Math.SQRT2;
  interface Cell {
    x: number;
    y: number;
    h: number;
    d: number;
    max: number;
  }
  const makeCell = (x: number, y: number, h: number): Cell => {
    const d = signedDistanceToRing([x, y], ring);
    return { x, y, h, d, max: d + h * SQRT2 };
  };

  const queue: Cell[] = [];
  const initStep = Math.max(cellSize / 4, precision);
  const half = initStep / 2;
  for (let x = minX; x < maxX; x += initStep) {
    for (let y = minY; y < maxY; y += initStep) {
      queue.push(makeCell(x + half, y + half, half));
    }
  }

  const centroid = polygonCentroid(ring);
  let best = makeCell(centroid[0], centroid[1], 0);
  const bboxCell = makeCell(minX + width / 2, minY + height / 2, 0);
  if (bboxCell.d > best.d) best = bboxCell;

  let iters = 0;
  while (queue.length > 0 && iters < 250) {
    iters++;
    let bestIdx = 0;
    for (let i = 1; i < queue.length; i++) {
      if (queue[i].max > queue[bestIdx].max) bestIdx = i;
    }
    const cell = queue[bestIdx];
    queue[bestIdx] = queue[queue.length - 1];
    queue.pop();

    if (cell.d > best.d) best = cell;
    if (cell.max - best.d <= precision) continue;

    const h = cell.h / 2;
    queue.push(makeCell(cell.x - h, cell.y - h, h));
    queue.push(makeCell(cell.x + h, cell.y - h, h));
    queue.push(makeCell(cell.x - h, cell.y + h, h));
    queue.push(makeCell(cell.x + h, cell.y + h, h));
  }

  return Math.max(0, best.d);
}

/**
 * Estimate maximum inscribed structural width (2 × Polylabel inscribed circle radius)
 * across a polygon set in <0.1ms without running expensive boolean offset loops.
 */
export function estimateMinInscribedWidthM(rings: Ring2D[]): number {
  if (rings.length === 0) return 0;
  let maxRadius = 0;
  for (const ring of rings) {
    const r = maxInscribedRadiusOfRing(ring);
    if (r > maxRadius) maxRadius = r;
  }
  return Number((2 * maxRadius).toFixed(2));
}

/**
 * Ray-casting point-in-polygon test.
 */
export function pointInRing(pt: Vec2, ring: Ring2D): boolean {
  const n = ring.length;
  if (n < 3) return false;
  const [px, py] = pt;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if ((yi > py) !== (yj > py)) {
      const xIntersect = ((xj - xi) * (py - yi)) / (yj - yi) + xi;
      if (px < xIntersect) inside = !inside;
    }
  }
  return inside;
}

/**
 * Find a point guaranteed to lie strictly inside a simple (possibly concave) polygon.
 * Returns the area-weighted centroid if strictly inside; otherwise returns the midpoint
 * of the longest horizontal or vertical interior chord.
 */
export function findInteriorPoint(ring: Ring2D): Vec2 {
  if (ring.length === 0) return [0, 0];
  if (ring.length < 3) return ring[0];

  const centroid = polygonCentroid(ring);
  if (pointInRing(centroid, ring)) {
    return centroid;
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const xsSet = new Set<number>();
  const ysSet = new Set<number>();

  for (const [x, y] of ring) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    xsSet.add(x);
    ysSet.add(y);
  }

  let bestLen = -1;
  let bestPt: Vec2 = centroid;

  const samples = 25;
  const ySamples: number[] = [];
  for (let i = 0; i < samples; i++) {
    ySamples.push(minY + ((i + 0.5) / samples) * (maxY - minY));
  }
  const sortedYs = Array.from(ysSet).sort((a, b) => a - b);
  for (let i = 0; i < sortedYs.length - 1; i++) {
    ySamples.push((sortedYs[i] + sortedYs[i + 1]) * 0.5);
  }

  const n = ring.length;
  for (const y of ySamples) {
    const xs: number[] = [];
    for (let i = 0; i < n; i++) {
      const [x1, y1] = ring[i];
      const [x2, y2] = ring[(i + 1) % n];
      if ((y1 <= y && y2 > y) || (y2 <= y && y1 > y)) {
        xs.push(x1 + ((y - y1) * (x2 - x1)) / (y2 - y1));
      }
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const len = xs[k + 1] - xs[k];
      if (len > bestLen) {
        const cand: Vec2 = [(xs[k] + xs[k + 1]) * 0.5, y];
        if (pointInRing(cand, ring)) {
          bestLen = len;
          bestPt = cand;
        }
      }
    }
  }

  const xSamples: number[] = [];
  for (let i = 0; i < samples; i++) {
    xSamples.push(minX + ((i + 0.5) / samples) * (maxX - minX));
  }
  const sortedXs = Array.from(xsSet).sort((a, b) => a - b);
  for (let i = 0; i < sortedXs.length - 1; i++) {
    xSamples.push((sortedXs[i] + sortedXs[i + 1]) * 0.5);
  }

  for (const x of xSamples) {
    const ys: number[] = [];
    for (let i = 0; i < n; i++) {
      const [x1, y1] = ring[i];
      const [x2, y2] = ring[(i + 1) % n];
      if ((x1 <= x && x2 > x) || (x2 <= x && x1 > x)) {
        ys.push(y1 + ((x - x1) * (y2 - y1)) / (x2 - x1));
      }
    }
    ys.sort((a, b) => a - b);
    for (let k = 0; k + 1 < ys.length; k += 2) {
      const len = ys[k + 1] - ys[k];
      if (len > bestLen) {
        const cand: Vec2 = [x, (ys[k] + ys[k + 1]) * 0.5];
        if (pointInRing(cand, ring)) {
          bestLen = len;
          bestPt = cand;
        }
      }
    }
  }

  return bestLen > 0 ? bestPt : ring[0];
}

/**
 * Shrinks a set of polygons strictly INWARD via binary search on Clipper2 offset
 * until total area <= targetAreaSqm (guaranteed to stay 100% inside the input polygon,
 * even for concave L/U-shaped plots!).
 */
export function shrinkPolygonsToArea(
  rings: Ring2D[],
  targetAreaSqm: number
): Ring2D[] {
  const currentArea = polygonsArea(rings);
  if (currentArea <= targetAreaSqm + 0.05 || rings.length === 0) {
    return rings;
  }
  if (targetAreaSqm <= 1) return [];

  let lo = 0;
  let hi = Math.sqrt(currentArea); // upper bound on inward inset
  let best: Ring2D[] = [];

  // Ensure hi actually shrinks below targetArea
  for (let i = 0; i < 8; i++) {
    const test = offsetPolygons(rings, -hi);
    if (polygonsArea(test) <= targetAreaSqm) {
      if (test.length > 0) best = test;
      break;
    }
    hi *= 1.6;
  }

  for (let iter = 0; iter < 13; iter++) {
    const mid = (lo + hi) * 0.5;
    const candidate = offsetPolygons(rings, -mid);
    const a = polygonsArea(candidate);
    if (a > targetAreaSqm) {
      lo = mid;
    } else {
      hi = mid;
      if (candidate.length > 0) best = candidate;
    }
  }
  return best;
}

/** Check if a simple polygon has self-intersecting edges */
export function hasSelfIntersection(ring: Ring2D): boolean {
  const n = ring.length;
  if (n < 4) return false;

  const ccw = (a: Vec2, b: Vec2, c: Vec2) =>
    (c[1] - a[1]) * (b[0] - a[0]) > (b[1] - a[1]) * (c[0] - a[0]);

  const intersects = (a: Vec2, b: Vec2, c: Vec2, d: Vec2) =>
    ccw(a, c, d) !== ccw(b, c, d) && ccw(a, b, c) !== ccw(a, b, d);

  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue; // adjacent
      const c = ring[j];
      const d = ring[(j + 1) % n];
      if (intersects(a, b, c, d)) return true;
    }
  }
  return false;
}

/** Max perpendicular depth of a polygon measured inward from a road edge */
export function maxDepthFromEdge(
  ring: Ring2D,
  edgePoint: Vec2,
  inwardNormal: Vec2
): number {
  let maxD = 0;
  for (const p of ring) {
    const d =
      (p[0] - edgePoint[0]) * inwardNormal[0] +
      (p[1] - edgePoint[1]) * inwardNormal[1];
    if (d > maxD) maxD = d;
  }
  return maxD;
}
