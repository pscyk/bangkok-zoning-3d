import { describe, expect, it } from 'vitest';
import { lngLatToLocal, localToLngLat } from '../src/engine/projection';
import type { LngLat } from '../src/engine/types';
import {
  extractSurvivingNeighborBuildings,
  type RawBuildingFeature,
} from '../src/map/siteBuildingFilter';

const ORIGIN: LngLat = [100.5788, 13.7252];

function ringFromLocal(points: [number, number][]): LngLat[] {
  const ring = points.map((p) => localToLngLat(p, ORIGIN));
  ring.push(ring[0]);
  return ring;
}

function rect(
  x0: number,
  y0: number,
  x1: number,
  y1: number
): LngLat[] {
  return ringFromLocal([
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ]);
}

function polygon(rings: LngLat[][]): GeoJSON.Polygon {
  return { type: 'Polygon', coordinates: rings };
}

function multiPolygon(polygons: LngLat[][][]): GeoJSON.MultiPolygon {
  return { type: 'MultiPolygon', coordinates: polygons };
}

function feature(
  geometry: GeoJSON.Polygon | GeoJSON.MultiPolygon,
  properties: Record<string, unknown> = { render_height: 12 }
): RawBuildingFeature {
  return { geometry, properties };
}

// Soi Renu-style U plot: 40×40 outer with a 16×24 notch cut from the north side.
const U_PLOT: LngLat[] = [
  [0, 0],
  [40, 0],
  [40, 40],
  [28, 40],
  [28, 16],
  [12, 16],
  [12, 40],
  [0, 40],
].map((p) => localToLngLat(p as [number, number], ORIGIN));

describe('extractSurvivingNeighborBuildings', () => {
  it('splits a Planetiler-merged MultiPolygon: removes the on-site building and restores all 25 neighbors (including the concave notch)', () => {
    const onSite = rect(2, 2, 10, 10);

    const neighbors: LngLat[][] = [
      // South row
      rect(-8, -8, -2, -2),
      rect(0, -8, 6, -2),
      rect(8, -8, 14, -2),
      rect(16, -8, 22, -2),
      rect(24, -8, 30, -2),
      // West row
      rect(-10, 0, -4, 6),
      rect(-10, 8, -4, 14),
      rect(-10, 16, -4, 22),
      rect(-10, 24, -4, 30),
      rect(-10, 32, -4, 38),
      // East row
      rect(44, 0, 50, 6),
      rect(44, 8, 50, 14),
      rect(44, 16, 50, 22),
      rect(44, 24, 50, 30),
      rect(44, 32, 50, 38),
      // North row
      rect(0, 44, 6, 50),
      rect(8, 44, 14, 50),
      rect(16, 44, 22, 50),
      rect(24, 44, 30, 50),
      rect(32, 44, 38, 50),
      // Buildings tucked inside the concave U-notch (outside the plot!)
      rect(14, 20, 18, 24),
      rect(20, 20, 24, 24),
      rect(14, 28, 18, 32),
      rect(20, 28, 24, 32),
      rect(24, 34, 27, 38),
    ];

    const merged = multiPolygon([onSite, ...neighbors].map((ring) => [ring]));
    const result = extractSurvivingNeighborBuildings(
      [feature(merged)],
      U_PLOT,
      ORIGIN,
      false
    );

    expect(result.features).toHaveLength(25);

    // The on-site building must be gone.
    const onSiteCentroid = lngLatToLocal(
      localToLngLat([6, 6], ORIGIN),
      ORIGIN
    );
    for (const f of result.features) {
      const first = f.geometry.coordinates[0][0] as LngLat;
      const local = lngLatToLocal(first, ORIGIN);
      expect(
        Math.hypot(local[0] - onSiteCentroid[0], local[1] - onSiteCentroid[1])
      ).toBeGreaterThan(1);
    }

    // The building inside the concave notch is restored.
    const notchCorner = lngLatToLocal(localToLngLat([14, 20], ORIGIN), ORIGIN);
    const notchFeature = result.features.find((f) => {
      const first = f.geometry.coordinates[0][0] as LngLat;
      const local = lngLatToLocal(first, ORIGIN);
      return (
        Math.hypot(local[0] - notchCorner[0], local[1] - notchCorner[1]) < 0.5
      );
    });
    expect(notchFeature).toBeDefined();

    for (const f of result.features) {
      expect(f.properties?.render_height).toBe(12);
    }
  });

  it('preserves a wall-sharing neighbor whose centroid is outside the plot', () => {
    const plot: LngLat[] = [
      [0, 0],
      [20, 0],
      [20, 20],
      [0, 20],
    ].map((p) => localToLngLat(p as [number, number], ORIGIN));

    const wallSharingNeighbor = rect(20, 5, 30, 15);
    const result = extractSurvivingNeighborBuildings(
      [feature(polygon([wallSharingNeighbor]))],
      plot,
      ORIGIN,
      false
    );

    expect(result.features).toHaveLength(1);
    expect(result.features[0].properties?.render_height).toBe(12);
  });

  it('preserves interior courtyard holes on restored neighbor polygons', () => {
    const plot: LngLat[] = [
      [0, 0],
      [20, 0],
      [20, 20],
      [0, 20],
    ].map((p) => localToLngLat(p as [number, number], ORIGIN));

    const outer = rect(20, 5, 30, 15);
    const hole = ringFromLocal([
      [23, 8],
      [23, 12],
      [27, 12],
      [27, 8],
    ]);
    const result = extractSurvivingNeighborBuildings(
      [feature(polygon([outer, hole]))],
      plot,
      ORIGIN,
      false
    );

    expect(result.features).toHaveLength(1);
    expect(result.features[0].geometry.coordinates).toHaveLength(2);
    expect(result.features[0].geometry.coordinates[1]).toHaveLength(5);
  });

  it('deduplicates the same neighbor polygon arriving from adjacent tile buffers', () => {
    const plot: LngLat[] = [
      [0, 0],
      [20, 0],
      [20, 20],
      [0, 20],
    ].map((p) => localToLngLat(p as [number, number], ORIGIN));

    const neighbor = polygon([rect(20, 5, 30, 15)]);
    const result = extractSurvivingNeighborBuildings(
      [feature(neighbor), feature(neighbor)],
      plot,
      ORIGIN,
      false
    );

    expect(result.features).toHaveLength(1);
  });
});
