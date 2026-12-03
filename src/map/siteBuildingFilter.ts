import {
  computeConvexHull,
  ensureCCW,
  pointInRing,
  polygonArea,
  polygonCentroid,
} from '../engine/polygon';
import { localToLngLat, ringLngLatToLocal } from '../engine/projection';
import type { LngLat, Ring2D, Vec2 } from '../engine/types';

export interface RawBuildingFeature {
  geometry: GeoJSON.Polygon | GeoJSON.MultiPolygon;
  properties?: Record<string, unknown> | null;
}

interface BBox {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

function ringBBox(ring: Ring2D): BBox {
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
  return { minX, maxX, minY, maxY };
}

function expandBBox(box: BBox, meters: number): BBox {
  return {
    minX: box.minX - meters,
    maxX: box.maxX + meters,
    minY: box.minY - meters,
    maxY: box.maxY + meters,
  };
}

function bboxOverlaps(a: BBox, b: BBox): boolean {
  return (
    a.minX <= b.maxX &&
    a.maxX >= b.minX &&
    a.minY <= b.maxY &&
    a.maxY >= b.minY
  );
}

/** Drop the duplicated closing vertex that GeoJSON rings carry. */
function stripClosingPoint(ring: LngLat[]): LngLat[] {
  if (ring.length < 2) return ring;
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first[0] === last[0] && first[1] === last[1]) {
    return ring.slice(0, -1);
  }
  return ring;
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

function distanceToRing(pt: Vec2, ring: Ring2D): number {
  let minSq = Infinity;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const dSq = pointToSegmentDistSq(pt, ring[i], ring[(i + 1) % n]);
    if (dSq < minSq) minSq = dSq;
  }
  return Math.sqrt(minSq);
}

/** Inside test that ignores points sitting exactly on the boundary (party walls). */
function pointStrictlyInsideRing(pt: Vec2, ring: Ring2D): boolean {
  return pointInRing(pt, ring) && distanceToRing(pt, ring) > 0.05;
}

function orient(a: Vec2, b: Vec2, c: Vec2): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function segmentsIntersect(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  const o1 = orient(a, b, c);
  const o2 = orient(a, b, d);
  const o3 = orient(c, d, a);
  const o4 = orient(c, d, b);
  return (
    ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) &&
    ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))
  );
}

function ringsIntersect(a: Ring2D, b: Ring2D): boolean {
  const na = a.length;
  const nb = b.length;
  for (let i = 0; i < na; i++) {
    const a0 = a[i];
    const a1 = a[(i + 1) % na];
    for (let j = 0; j < nb; j++) {
      const b0 = b[j];
      const b1 = b[(j + 1) % nb];
      if (segmentsIntersect(a0, a1, b0, b1)) return true;
    }
  }
  return false;
}

function isOnSiteLocal(
  bRing: Ring2D,
  plotCCW: Ring2D,
  plotBBox: BBox
): boolean {
  if (bRing.length < 3) return false;
  const bBox = ringBBox(bRing);
  // Fast AABB reject: 98% of tile buildings never touch the plot.
  if (!bboxOverlaps(bBox, plotBBox)) return false;

  const centroid = polygonCentroid(bRing);
  if (pointInRing(centroid, bRing) && pointInRing(centroid, plotCCW)) {
    return true;
  }

  const n = bRing.length;
  let insideSamples = 0;
  let sampleCount = 0;

  for (let i = 0; i < n; i++) {
    const p = bRing[i];
    const q = bRing[(i + 1) % n];
    sampleCount++;
    if (pointStrictlyInsideRing(p, plotCCW)) insideSamples++;

    const mid: Vec2 = [(p[0] + q[0]) * 0.5, (p[1] + q[1]) * 0.5];
    sampleCount++;
    if (pointStrictlyInsideRing(mid, plotCCW)) insideSamples++;

    // 50% inward-shifted sample toward the building centroid
    const shifted: Vec2 = [
      p[0] + (centroid[0] - p[0]) * 0.5,
      p[1] + (centroid[1] - p[1]) * 0.5,
    ];
    sampleCount++;
    if (pointStrictlyInsideRing(shifted, plotCCW)) insideSamples++;
  }

  if (sampleCount > 0 && insideSamples / sampleCount >= 0.25) return true;

  // Large building footprint covering a smaller sub-plot: any plot corner inside it.
  for (const plotPt of plotCCW) {
    if (pointStrictlyInsideRing(plotPt, bRing)) return true;
  }

  return false;
}

function touchesExclusionLocal(
  bRing: Ring2D,
  plotCCW: Ring2D,
  plotBBox: BBox
): boolean {
  if (bRing.length < 3) return false;
  const bBox = ringBBox(bRing);
  if (!bboxOverlaps(bBox, expandBBox(plotBBox, 0.5))) return false;

  if (isOnSiteLocal(bRing, plotCCW, plotBBox)) return true;

  for (const p of bRing) {
    if (distanceToRing(p, plotCCW) <= 0.28) return true;
  }
  for (const p of plotCCW) {
    if (distanceToRing(p, bRing) <= 0.28) return true;
  }

  return ringsIntersect(bRing, plotCCW);
}

/**
 * Planetiler/OpenFreeMap merges many separate buildings sharing identical attributes
 * into one MultiPolygon per z14 tile. MapLibre's `['distance', exclusionPoly]` filter
 * hides the WHOLE feature when any sub-building intersects the plot, so this helper
 * restores every off-site sibling sub-building from those hidden features.
 */
export function extractSurvivingNeighborBuildings(
  sourceFeatures: RawBuildingFeature[],
  plotCoords: LngLat[],
  origin: LngLat,
  selfIntersecting: boolean
): GeoJSON.FeatureCollection<GeoJSON.Polygon> {
  const empty: GeoJSON.FeatureCollection<GeoJSON.Polygon> = {
    type: 'FeatureCollection',
    features: [],
  };
  if (plotCoords.length < 3) return empty;

  const local = ringLngLatToLocal(plotCoords, origin);
  const plotCCW = selfIntersecting ? computeConvexHull(local) : ensureCCW(local);
  if (plotCCW.length < 3) return empty;

  const plotBBox = expandBBox(ringBBox(plotCCW), 1.5);
  const features: GeoJSON.Feature<GeoJSON.Polygon>[] = [];
  const seen = new Set<string>();

  for (const source of sourceFeatures) {
    const geom = source.geometry;
    if (!geom) continue;

    const subPolygons: LngLat[][][] =
      geom.type === 'Polygon'
        ? [geom.coordinates as LngLat[][]]
        : (geom.coordinates as LngLat[][][]);
    if (subPolygons.length === 0) continue;

    let anyTouched = false;
    for (const sub of subPolygons) {
      if (!sub || sub.length === 0) continue;
      const outer = stripClosingPoint(sub[0]);
      if (outer.length < 3) continue;
      const bRing = ringLngLatToLocal(outer, origin);
      if (touchesExclusionLocal(bRing, plotCCW, plotBBox)) {
        anyTouched = true;
        break;
      }
    }

    // MapLibre is already rendering this feature natively — leave it alone.
    if (!anyTouched) continue;

    for (const sub of subPolygons) {
      if (!sub || sub.length === 0) continue;
      const outer = stripClosingPoint(sub[0]);
      if (outer.length < 3) continue;
      const bRing = ringLngLatToLocal(outer, origin);
      if (isOnSiteLocal(bRing, plotCCW, plotBBox)) continue;

      const centroid = polygonCentroid(bRing);
      const centroidLL = localToLngLat(centroid, origin);
      const area = polygonArea(bRing);
      const props = source.properties ?? {};
      const height =
        typeof props.render_height === 'number' ? props.render_height : -1;
      const key = `${Math.round(centroidLL[0] * 2e5)}|${Math.round(
        centroidLL[1] * 2e5
      )}|${Math.round(area * 2)}|${height}`;
      if (seen.has(key)) continue;
      seen.add(key);

      features.push({
        type: 'Feature',
        properties: { ...props },
        geometry: {
          type: 'Polygon',
          coordinates: sub as unknown as GeoJSON.Position[][],
        },
      });
    }
  }

  return { type: 'FeatureCollection', features };
}
