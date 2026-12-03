import type { LngLat, Ring2D, Vec2 } from './types';

const EARTH_RADIUS_M = 6378137;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export interface BtsStationInfo {
  id: string;
  name: string;
  code: string;
  coords: LngLat;
}

/** BTS Thong Lo Station (E6), Sukhumvit Line */
export const BTS_THONG_LO: LngLat = [100.578558, 13.724244];

/** All 3 Sukhumvit Line BTS stations whose 500m TOD zones intersect or border Zone ย.9 (Thonglor/Watthana) */
export const BTS_STATIONS: BtsStationInfo[] = [
  {
    id: 'bts-e5',
    name: 'BTS Phrom Phong (E5)',
    code: 'E5',
    coords: [100.569826, 13.730464],
  },
  {
    id: 'bts-e6',
    name: 'BTS Thong Lo (E6)',
    code: 'E6',
    coords: BTS_THONG_LO,
  },
  {
    id: 'bts-e7',
    name: 'BTS Ekkamai (E7)',
    code: 'E7',
    coords: [100.585252, 13.719548],
  },
];

/**
 * Exact local Equirectangular / Tangent-Plane projection (ENU meters) around an origin [lng, lat].
 * At Bangkok latitude (~13.73°N) over <1km spans, distortion is < 0.001%.
 */
export function lngLatToLocal(point: LngLat, origin: LngLat): Vec2 {
  const cosLat = Math.cos(origin[1] * DEG_TO_RAD);
  const x = (point[0] - origin[0]) * DEG_TO_RAD * EARTH_RADIUS_M * cosLat;
  const y = (point[1] - origin[1]) * DEG_TO_RAD * EARTH_RADIUS_M;
  return [x, y];
}

export function localToLngLat(pt: Vec2, origin: LngLat): LngLat {
  const cosLat = Math.cos(origin[1] * DEG_TO_RAD);
  const lng = origin[0] + (pt[0] / (EARTH_RADIUS_M * cosLat)) * RAD_TO_DEG;
  const lat = origin[1] + (pt[1] / EARTH_RADIUS_M) * RAD_TO_DEG;
  return [lng, lat];
}

export function ringLngLatToLocal(coords: LngLat[], origin: LngLat): Ring2D {
  return coords.map((c) => lngLatToLocal(c, origin));
}

export function ringLocalToLngLat(ring: Ring2D, origin: LngLat): LngLat[] {
  return ring.map((p) => localToLngLat(p, origin));
}

/** Haversine distance in meters between two WGS84 points */
export function haversineDistanceM(a: LngLat, b: LngLat): number {
  const dLat = (b[1] - a[1]) * DEG_TO_RAD;
  const dLng = (b[0] - a[0]) * DEG_TO_RAD;
  const lat1 = a[1] * DEG_TO_RAD;
  const lat2 = b[1] * DEG_TO_RAD;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Generate a GeoJSON circle ring (for 500m BTS TOD radius visualization) */
export function createGeoCircle(
  center: LngLat,
  radiusM: number,
  segments = 72
): LngLat[] {
  const pts: LngLat[] = [];
  for (let i = 0; i <= segments; i++) {
    const theta = (i / segments) * Math.PI * 2;
    pts.push(
      localToLngLat(
        [Math.cos(theta) * radiusM, Math.sin(theta) * radiusM],
        center
      )
    );
  }
  return pts;
}
