import { ensureCCW, signedArea } from './polygon';
import { lngLatToLocal } from './projection';
import { THONGLOR_ROADS, type OsmRoadSegment } from './thonglorRoads';
import type { LngLat, RoadFrontageEdge, Vec2 } from './types';

export interface AutoRoadDetection {
  roadName: string;
  roadWidthM: number;
  roadEdgeIndices: number[];
  /** Per-edge road metadata (supports corner plots facing 2+ roads of different widths!) */
  frontages: RoadFrontageEdge[];
  distanceToRoadCenterM: number;
  overlapsRoad: boolean;
  overlappingRoadName: string | null;
  outOfZoneBounds: boolean;
  hasPrivateOrNarrowRoad: boolean;
}

const THONGLOR_BOUNDS = {
  minLng: 100.568,
  maxLng: 100.592,
  minLat: 13.714,
  maxLat: 13.742,
};

const PUBLIC_HIGHWAYS = new Set([
  'trunk',
  'primary',
  'secondary',
  'tertiary',
  'unclassified',
  'residential',
]);

interface IndexedRoadSegment {
  road: OsmRoadSegment;
  minLng: number;
  maxLng: number;
  minLat: number;
  maxLat: number;
  isPublic: boolean;
}

const THONGLOR_ROADS_INDEXED: IndexedRoadSegment[] = THONGLOR_ROADS.map(
  (road) => {
    let minLng = Infinity;
    let maxLng = -Infinity;
    let minLat = Infinity;
    let maxLat = -Infinity;
    for (let i = 0; i < road.coords.length; i++) {
      const [lng, lat] = road.coords[i];
      if (lng < minLng) minLng = lng;
      if (lng > maxLng) maxLng = lng;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    }
    return {
      road,
      minLng,
      maxLng,
      minLat,
      maxLat,
      isPublic: PUBLIC_HIGHWAYS.has(road.highway),
    };
  }
);

function closestPointOnSegmentSq(
  px: number,
  py: number,
  a: Vec2,
  b: Vec2
): { cx: number; cy: number; distSq: number } {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  if (l2 < 1e-9) {
    const ex = px - a[0];
    const ey = py - a[1];
    return { cx: a[0], cy: a[1], distSq: ex * ex + ey * ey };
  }
  let t = ((px - a[0]) * dx + (py - a[1]) * dy) / l2;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const cx = a[0] + t * dx;
  const cy = a[1] + t * dy;
  const ex = px - cx;
  const ey = py - cy;
  return { cx, cy, distSq: ex * ex + ey * ey };
}

function pointInPolygon(pt: Vec2, ring: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const intersect =
      yi > pt[1] !== yj > pt[1] &&
      pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function segmentsIntersect(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  const ccw = (p1: Vec2, p2: Vec2, p3: Vec2) =>
    (p3[1] - p1[1]) * (p2[0] - p1[0]) > (p2[1] - p1[1]) * (p3[0] - p1[0]);
  return ccw(a, c, d) !== ccw(b, c, d) && ccw(a, b, c) !== ccw(a, b, d);
}

/**
 * Automatically detect ALL real Bangkok streets a plot faces (including corner plots with 2+
 * intersecting roads of different widths!), their Bangkok ROW widths, and road-overlap warnings.
 */
export function autoDetectRoadContext(coordinates: LngLat[]): AutoRoadDetection {
  const n = coordinates.length;
  const outOfZoneBounds =
    n === 0 ||
    coordinates.some(
      ([lng, lat]) =>
        lng < THONGLOR_BOUNDS.minLng ||
        lng > THONGLOR_BOUNDS.maxLng ||
        lat < THONGLOR_BOUNDS.minLat ||
        lat > THONGLOR_BOUNDS.maxLat
    );

  if (n < 3) {
    return {
      roadName: 'Unknown Street',
      roadWidthM: 12,
      roadEdgeIndices: [0],
      frontages: [{ edgeIndex: 0, roadName: 'Unknown Street', roadWidthM: 12 }],
      distanceToRoadCenterM: 0,
      overlapsRoad: false,
      overlappingRoadName: null,
      outOfZoneBounds,
      hasPrivateOrNarrowRoad: true,
    };
  }

  const origin: LngLat = [
    coordinates.reduce((s, p) => s + p[0], 0) / n,
    coordinates.reduce((s, p) => s + p[1], 0) / n,
  ];
  const rawLocal = coordinates.map((c) => lngLatToLocal(c, origin));
  const isCCW = signedArea(rawLocal) >= 0;
  const ccwLocal = ensureCCW(rawLocal);

  let minLng = Infinity;
  let maxLng = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const [lng, lat] of coordinates) {
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }

  // Filter nearby roads using precomputed bounding boxes expanded by 0.0025° (~275m)
  const bufferDeg = 0.0025;
  const qMinLng = minLng - bufferDeg;
  const qMaxLng = maxLng + bufferDeg;
  const qMinLat = minLat - bufferDeg;
  const qMaxLat = maxLat + bufferDeg;

  const nearbyPublic: OsmRoadSegment[] = [];
  const nearbyAll: OsmRoadSegment[] = [];
  for (let i = 0; i < THONGLOR_ROADS_INDEXED.length; i++) {
    const item = THONGLOR_ROADS_INDEXED[i];
    if (
      item.maxLng >= qMinLng &&
      item.minLng <= qMaxLng &&
      item.maxLat >= qMinLat &&
      item.minLat <= qMaxLat
    ) {
      nearbyAll.push(item.road);
      if (item.isPublic) {
        nearbyPublic.push(item.road);
      }
    }
  }

  const candidateRoads = nearbyPublic.length > 0 ? nearbyPublic : nearbyAll;

  // Project each relevant road to local ENU coordinates ONCE
  const roadLocalCache = new Map<OsmRoadSegment, Vec2[]>();
  const getRoadLocal = (road: OsmRoadSegment): Vec2[] => {
    let local = roadLocalCache.get(road);
    if (!local) {
      local = road.coords.map((c) => lngLatToLocal(c, origin));
      roadLocalCache.set(road, local);
    }
    return local;
  };

  // 1. Check if any public road centerline intersects/enters the plot OR if any plot vertex/midpoint
  // intrudes inside the road carriageway (closer than widthM * 0.5 - 1.8m to centerline).
  let overlapsRoad = false;
  let overlappingRoadName: string | null = null;
  const checkPoints: Vec2[] = [];
  for (let e = 0; e < ccwLocal.length; e++) {
    const p0 = ccwLocal[e];
    const p1 = ccwLocal[(e + 1) % ccwLocal.length];
    checkPoints.push(p0, [(p0[0] + p1[0]) * 0.5, (p0[1] + p1[1]) * 0.5]);
  }

  for (const road of nearbyPublic) {
    const roadLocal = getRoadLocal(road);
    const minAllowDist = road.widthM * 0.5 - 1.8;
    const minAllowDistSq = minAllowDist > 0 ? minAllowDist * minAllowDist : -1;
    for (let k = 0; k < roadLocal.length - 1; k++) {
      const a = roadLocal[k];
      const b = roadLocal[k + 1];
      const mid: Vec2 = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
      if (
        pointInPolygon(a, ccwLocal) ||
        pointInPolygon(b, ccwLocal) ||
        pointInPolygon(mid, ccwLocal)
      ) {
        overlapsRoad = true;
        overlappingRoadName = road.name;
        break;
      }
      for (let e = 0; e < ccwLocal.length; e++) {
        if (
          segmentsIntersect(a, b, ccwLocal[e], ccwLocal[(e + 1) % ccwLocal.length])
        ) {
          overlapsRoad = true;
          overlappingRoadName = road.name;
          break;
        }
      }
      if (overlapsRoad) break;
      if (minAllowDistSq > 0) {
        for (let pIdx = 0; pIdx < checkPoints.length; pIdx++) {
          const pt = checkPoints[pIdx];
          if (closestPointOnSegmentSq(pt[0], pt[1], a, b).distSq < minAllowDistSq) {
            overlapsRoad = true;
            overlappingRoadName = road.name;
            break;
          }
        }
      }
      if (overlapsRoad) break;
    }
    if (overlapsRoad) break;
  }

  // 2. Score every plot edge against nearby public roads
  interface EdgeRoadMatch {
    edgeIdx: number;
    edgeLenM: number;
    road: OsmRoadSegment;
    centerDist: number;
    clearanceDist: number;
    alignment: number;
  }

  const edgeMatches: EdgeRoadMatch[] = [];
  const maxMatchDistSq = 65 * 65;

  for (let i = 0; i < n; i++) {
    const p0 = rawLocal[i];
    const p1 = rawLocal[(i + 1) % n];
    const dx = p1[0] - p0[0];
    const dy = p1[1] - p0[1];
    const len = Math.hypot(dx, dy);
    if (len < 1.5) continue;

    // Outward unit normal of edge i
    const outNx = isCCW ? dy / len : -dy / len;
    const outNy = isCCW ? -dx / len : dx / len;
    const midX = (p0[0] + p1[0]) * 0.5;
    const midY = (p0[1] + p1[1]) * 0.5;

    let edgeBest: EdgeRoadMatch | null = null;
    for (const road of candidateRoads) {
      const roadLocal = getRoadLocal(road);
      for (let k = 0; k < roadLocal.length - 1; k++) {
        const a = roadLocal[k];
        const b = roadLocal[k + 1];
        const { cx, cy, distSq } = closestPointOnSegmentSq(midX, midY, a, b);
        if (distSq > maxMatchDistSq) continue;
        const dist = Math.sqrt(distSq);

        const vx = cx - midX;
        const vy = cy - midY;
        const vLen = dist || 1;
        const outwardDot = (vx * outNx + vy * outNy) / vLen;
        if (outwardDot < 0.35) continue; // road must be in front of this edge

        const rdx = b[0] - a[0];
        const rdy = b[1] - a[1];
        const rLen = Math.hypot(rdx, rdy) || 1;
        const parallel = Math.abs((dx * rdx + dy * rdy) / (len * rLen));
        if (parallel < 0.55) continue; // edge should roughly face the road

        const clearance = dist - road.widthM * 0.5;
        const effectiveScore = clearance - parallel * 2.5;
        const prevScore = edgeBest
          ? edgeBest.clearanceDist - edgeBest.alignment * 2.5
          : Infinity;

        if (effectiveScore < prevScore) {
          edgeBest = {
            edgeIdx: i,
            edgeLenM: len,
            road,
            centerDist: dist,
            clearanceDist: clearance,
            alignment: parallel,
          };
        }
      }
    }

    if (edgeBest) {
      edgeMatches.push(edgeBest);
    }
  }

  if (edgeMatches.length === 0) {
    return {
      roadName: 'Thonglor Local Soi',
      roadWidthM: 10,
      roadEdgeIndices: [0],
      frontages: [{ edgeIndex: 0, roadName: 'Thonglor Local Soi', roadWidthM: 10 }],
      distanceToRoadCenterM: 25,
      overlapsRoad,
      overlappingRoadName,
      outOfZoneBounds,
      hasPrivateOrNarrowRoad: true,
    };
  }

  // Sort matches by closeness to street ROW edge
  const sortedByCloseness = [...edgeMatches].sort(
    (a, b) => a.clearanceDist - b.clearanceDist
  );
  const closestClearance = sortedByCloseness[0].clearanceDist;

  // Select ALL edges that genuinely front an adjacent road (including corner plots facing 2+ distinct streets!)
  // An edge counts as fronting a road only if it is within +10m of the closest road clearance AND
  // clearance <= 14m — deep backland plots 15–22m behind a street are NOT direct legal frontage.
  const qualifyingMatches = sortedByCloseness.filter(
    (m) =>
      m.clearanceDist <= Math.min(14, closestClearance + 10) &&
      m.alignment >= 0.6
  );

  // Backland fallback: no edge is close enough to claim legal public frontage. Still return the
  // closest road so the UI has something to show, but flag it for BMA ROW / ทางสาธารณะ verification.
  if (qualifyingMatches.length === 0) {
    const fallback = sortedByCloseness[0];
    return {
      roadName: fallback.road.name,
      roadWidthM: fallback.road.widthM,
      roadEdgeIndices: [fallback.edgeIdx],
      frontages: [
        {
          edgeIndex: fallback.edgeIdx,
          roadName: fallback.road.name,
          roadWidthM: fallback.road.widthM,
        },
      ],
      distanceToRoadCenterM: Number(fallback.centerDist.toFixed(1)),
      overlapsRoad,
      overlappingRoadName,
      outOfZoneBounds,
      hasPrivateOrNarrowRoad: true,
    };
  }

  // Pick up to 2–3 distinct street names (closest edges per distinct street)
  const chosenByRoad = new Map<string, EdgeRoadMatch[]>();
  for (const m of qualifyingMatches) {
    const key = m.road.name;
    const list = chosenByRoad.get(key) ?? [];
    if (list.length === 0) {
      if (chosenByRoad.size < 2 || m.clearanceDist <= closestClearance + 5) {
        chosenByRoad.set(key, [m]);
      }
    } else if (m.clearanceDist <= list[0].clearanceDist + 6) {
      list.push(m);
    }
  }

  const frontages: RoadFrontageEdge[] = [];
  let primaryRoad: EdgeRoadMatch = sortedByCloseness[0];

  // Primary road = widest adjacent road (preferring wider street for Bangkok MR 33 / ย.9 qualification!)
  for (const matches of chosenByRoad.values()) {
    for (const m of matches) {
      frontages.push({
        edgeIndex: m.edgeIdx,
        roadName: m.road.name,
        roadWidthM: m.road.widthM,
      });
      if (
        m.road.widthM > primaryRoad.road.widthM ||
        (m.road.widthM === primaryRoad.road.widthM &&
          m.clearanceDist < primaryRoad.clearanceDist)
      ) {
        primaryRoad = m;
      }
    }
  }

  frontages.sort((a, b) => a.edgeIndex - b.edgeIndex);
  const roadEdgeIndices = frontages.map((f) => f.edgeIndex);

  const selectedMatches = Array.from(chosenByRoad.values()).flat();
  const hasPrivateOrNarrowRoad =
    primaryRoad.road.widthM < 10 ||
    selectedMatches.some(
      (m) =>
        !PUBLIC_HIGHWAYS.has(m.road.highway) ||
        m.road.highway === 'service' ||
        m.road.name === 'service soi' ||
        m.road.name === 'residential soi'
    );

  return {
    roadName: primaryRoad.road.name,
    roadWidthM: primaryRoad.road.widthM,
    roadEdgeIndices,
    frontages,
    distanceToRoadCenterM: Number(primaryRoad.centerDist.toFixed(1)),
    overlapsRoad,
    overlappingRoadName,
    outOfZoneBounds,
    hasPrivateOrNarrowRoad,
  };
}
