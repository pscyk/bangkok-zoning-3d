import { describe, expect, it } from 'vitest';
import { generateConceptDesigns } from '../src/engine/concepts';
import { computeLegalEnvelope } from '../src/engine/envelope';
import { evaluatePlotPipeline } from '../src/engine/evaluatePlot';
import initialSnapshot from '../src/engine/initialSnapshot.json';
import { unionPolygonsNetArea } from '../src/engine/polygon';
import { PRESET_PLOTS } from '../src/engine/presets';
import { BTS_STATIONS, localToLngLat } from '../src/engine/projection';
import { evaluateBangkokZoneY9Rules } from '../src/engine/regulations';
import { autoDetectRoadContext } from '../src/engine/roadDetector';
import type { BuildingTypeId, LngLat, PlotInput, Ring2D } from '../src/engine/types';

function makeRectPlot(
  widthM: number,
  depthM: number,
  origin: LngLat,
  roadWidthM: number,
  buildingType: BuildingTypeId = 'condo'
): PlotInput {
  const coords: LngLat[] = [
    localToLngLat([0, 0], origin),
    localToLngLat([widthM, 0], origin),
    localToLngLat([widthM, depthM], origin),
    localToLngLat([0, depthM], origin),
  ];
  return {
    id: `rect-${widthM}x${depthM}-${roadWidthM}`,
    name: `${widthM}×${depthM}m Synthetic`,
    subtitle: `${roadWidthM}m road`,
    coordinates: coords,
    roadEdgeIndices: [0],
    roadFrontages: [{ edgeIndex: 0, roadName: 'Test Road', roadWidthM }],
    roadWidthM,
    roadName: 'Test Road',
    roadAutoDetected: false,
    buildingType,
    farBonus: { publicPlaza: false, detentionPond: false },
    hasSideOpenings: true,
  };
}

describe('Bangkok Zone ย.9 Zoning & 3D Envelope Engine', () => {
  it('evaluates all 4 non-rectangular Thonglor preset plots with 100% passing concepts and exact floor sums', () => {
    for (const plot of PRESET_PLOTS) {
      const rules = evaluateBangkokZoneY9Rules(plot);
      const envelope = computeLegalEnvelope(plot, rules);
      const concepts = generateConceptDesigns(plot, rules, envelope);

      expect(rules.plotAreaSqm).toBeGreaterThan(500);
      expect(envelope.slices.length).toBeGreaterThanOrEqual(2);
      expect(concepts.length).toBe(3);

      for (const concept of concepts) {
        expect(concept.floors.length).toBeGreaterThan(0);
        const sumFloors = Number(
          concept.floors.reduce((acc, f) => acc + f.areaSqm, 0).toFixed(1)
        );
        expect(Math.abs(sumFloors - concept.totalGfaSqm)).toBeLessThan(0.11);
        expect(concept.achievedFar).toBeLessThanOrEqual(rules.effectiveFar + 0.01);
        expect(concept.osrPctOfGfa).toBeGreaterThanOrEqual(4.45);
        expect(concept.openSpacePctOfPlot).toBeGreaterThanOrEqual(
          rules.minOpenSpacePctOfPlot - 0.1
        );
        expect(concept.checks.filter((x) => !x.passed)).toEqual([]);
        expect(concept.allPassed).toBe(true);
      }
    }
  });

  it('blocks High-Rise (>=23m) when road width drops below 10m (MR No. 33 Cl. 2)', () => {
    const narrowPlot = {
      ...PRESET_PLOTS[0],
      roadWidthM: 8,
      roadFrontages: undefined,
    };
    const rules = evaluateBangkokZoneY9Rules(narrowPlot);
    const envelope = computeLegalEnvelope(narrowPlot, rules);
    const concepts = generateConceptDesigns(narrowPlot, rules, envelope);

    expect(rules.highRiseAllowed).toBe(false);
    expect(rules.statutoryHeightCapM).toBe(22.9);
    expect(envelope.maxEnvelopeHeightM).toBeLessThanOrEqual(22.9);
    for (const c of concepts) {
      expect(c.totalHeightM).toBeLessThan(23.0);
      expect(c.isHighRise).toBe(false);
      expect(c.allPassed).toBe(true);
    }
  });

  it('enforces verified Zone ย.9 Cl. 16 caps (Commercial >5k/10k, Office >10k, Hotel >80 keys; no false condo 10k ban)', () => {
    // Location >900m from all 3 Sukhumvit BTS stations (mid-Thonglor Soi 10)
    const farOrigin: LngLat = [100.5821, 13.7322];

    const largeCondoOn12m = makeRectPlot(50, 50, farOrigin, 12, 'condo');
    const condoRules = evaluateBangkokZoneY9Rules(largeCondoOn12m);
    expect(condoRules.withinBts500m).toBe(false);
    // 2,500 m² × FAR 7 = 17,500 m² — legally allowed in ย.9 on 12m road under MR 33 Cl. 2 (up to 30k m²)
    expect(condoRules.effectiveMaxGfaSqm).toBeGreaterThan(15000);

    const commOn8m = makeRectPlot(50, 50, farOrigin, 8, 'commercial');
    expect(evaluateBangkokZoneY9Rules(commOn8m).effectiveMaxGfaSqm).toBeLessThanOrEqual(5000);

    const commOn12m = makeRectPlot(50, 50, farOrigin, 12, 'commercial');
    expect(evaluateBangkokZoneY9Rules(commOn12m).effectiveMaxGfaSqm).toBeLessThanOrEqual(10000);

    const officeOn12m = makeRectPlot(50, 50, farOrigin, 12, 'office');
    expect(evaluateBangkokZoneY9Rules(officeOn12m).effectiveMaxGfaSqm).toBeLessThanOrEqual(10000);

    const hotelOn8m = makeRectPlot(50, 50, farOrigin, 8, 'hotel');
    expect(evaluateBangkokZoneY9Rules(hotelOn8m).effectiveMaxGfaSqm).toBeLessThanOrEqual(3840);
  });

  it('applies BMA 2556 FAR bonuses (+10% / +20%) accurately', () => {
    const base = evaluateBangkokZoneY9Rules({
      ...PRESET_PLOTS[0],
      farBonus: { publicPlaza: false, detentionPond: false },
    });
    const plus10 = evaluateBangkokZoneY9Rules({
      ...PRESET_PLOTS[0],
      farBonus: { publicPlaza: true, detentionPond: false },
    });
    const plus20 = evaluateBangkokZoneY9Rules({
      ...PRESET_PLOTS[0],
      farBonus: { publicPlaza: true, detentionPond: true },
    });

    expect(base.effectiveFar).toBe(7.0);
    expect(plus10.effectiveFar).toBe(7.7);
    expect(plus20.effectiveFar).toBe(8.4);
  });

  it('supports all 5 building types with valid compliant concepts', () => {
    const types: BuildingTypeId[] = [
      'condo',
      'commercial',
      'office',
      'hotel',
      'townhouse',
    ];
    for (const buildingType of types) {
      const plot = { ...PRESET_PLOTS[0], buildingType };
      const rules = evaluateBangkokZoneY9Rules(plot);
      const envelope = computeLegalEnvelope(plot, rules);
      const concepts = generateConceptDesigns(plot, rules, envelope);
      for (const c of concepts) {
        expect(
          c.checks.filter((ch) => !ch.passed),
          `${buildingType}/${c.id}`
        ).toEqual([]);
      }
      expect(concepts.every((c) => c.allPassed)).toBe(true);
    }
  });

  it('guarantees all 4 real preset plots sit strictly off public roads and auto-detect real streets', () => {
    for (const plot of PRESET_PLOTS) {
      const detected = autoDetectRoadContext(plot.coordinates);
      expect(detected.overlapsRoad).toBe(false);
      expect(detected.roadWidthM).toBeGreaterThanOrEqual(6);
      expect(detected.roadEdgeIndices.length).toBeGreaterThanOrEqual(1);
    }
  });

  it('produces visibly distinct heights/floor counts across Designs 1, 2, 3 and prevents upper-floor open-space overhang', () => {
    for (const plot of PRESET_PLOTS) {
      const rules = evaluateBangkokZoneY9Rules(plot);
      const envelope = computeLegalEnvelope(plot, rules);
      const concepts = generateConceptDesigns(plot, rules, envelope);

      const distinctFloorCounts = new Set(concepts.map((c) => c.floorCount));
      expect(distinctFloorCounts.size).toBe(3);

      for (const c of concepts) {
        const f1 = c.floors[0]?.areaSqm ?? 0;
        for (const f of c.floors) {
          expect(f.areaSqm).toBeLessThanOrEqual(f1 + 1.0);
        }
      }
    }
  });

  it('does not falsely pass MR No. 33 >=12m frontage by summing two short perpendicular corner edges', () => {
    const tinyCorner = {
      ...PRESET_PLOTS[0],
      coordinates: [
        [100.579, 13.725],
        [100.57908, 13.725],
        [100.57908, 13.72508],
        [100.579, 13.72508],
      ] as [number, number][],
      roadEdgeIndices: [0, 1],
      roadFrontages: [
        { edgeIndex: 0, roadName: 'Road A', roadWidthM: 18 },
        { edgeIndex: 1, roadName: 'Road B', roadWidthM: 18 },
      ],
      roadWidthM: 18,
    };
    const rules = evaluateBangkokZoneY9Rules(tinyCorner);
    expect(rules.highRiseAllowed).toBe(false);
  });

  it('Break-Test #1: 40×40m condo on 8m road strictly preserves >=30% open space on every concept', () => {
    const plot = makeRectPlot(40, 40, [100.579, 13.725], 8, 'condo');
    const rules = evaluateBangkokZoneY9Rules(plot);
    const envelope = computeLegalEnvelope(plot, rules);
    const concepts = generateConceptDesigns(plot, rules, envelope);

    for (const c of concepts) {
      expect(c.openSpacePctOfPlot).toBeGreaterThanOrEqual(29.9);
      expect(c.allPassed).toBe(true);
    }
  });

  it('Break-Test #2: narrow 12.5×80m condo on 18m road collapses high-rise and caps all concepts <=22.9m', () => {
    const plot = makeRectPlot(80, 12.5, [100.579, 13.725], 18, 'condo');
    const rules = evaluateBangkokZoneY9Rules(plot);
    const envelope = computeLegalEnvelope(plot, rules);
    const concepts = generateConceptDesigns(plot, rules, envelope);

    expect(envelope.highRiseFootprintCollapsed).toBe(true);
    expect(envelope.maxEnvelopeHeightM).toBeLessThanOrEqual(22.9);
    for (const c of concepts) {
      expect(c.totalHeightM).toBeLessThanOrEqual(22.9);
      expect(c.isHighRise).toBe(false);
      expect(c.allPassed).toBe(true);
    }
  });

  it('Break-Test #3: 20×20m condo on 10m road labels yield honestly (never labels smaller tower Max-Yield)', () => {
    const plot = makeRectPlot(20, 20, [100.579, 13.725], 10, 'condo');
    const rules = evaluateBangkokZoneY9Rules(plot);
    const envelope = computeLegalEnvelope(plot, rules);
    const concepts = generateConceptDesigns(plot, rules, envelope);

    const maxGfa = Math.max(...concepts.map((c) => c.totalGfaSqm));
    const highest = concepts.find((c) => c.isHighestYield);
    expect(highest).toBeDefined();
    expect(highest!.totalGfaSqm).toBeCloseTo(maxGfa, 0);

    for (const c of concepts) {
      if (c.name.includes('Max-Yield')) {
        expect(c.totalGfaSqm).toBeGreaterThanOrEqual(maxGfa - 5);
      }
      expect(c.allPassed).toBe(true);
    }
  });

  it('Break-Test #4: checks nearest of all 3 Sukhumvit BTS stations (Phrom Phong E5, Thong Lo E6, Ekkamai E7)', () => {
    const ekkamai = BTS_STATIONS.find((s) => s.code === 'E7')!;
    const nearEkkamaiOrigin = localToLngLat([250, 120], ekkamai.coords);
    const plot = makeRectPlot(30, 30, nearEkkamaiOrigin, 12, 'commercial');
    const rules = evaluateBangkokZoneY9Rules(plot);

    expect(rules.nearestBtsName).toBe('BTS Ekkamai (E7)');
    expect(rules.withinBts500m).toBe(true);
    expect(rules.minDistanceToBtsM).toBeLessThan(350);
  });

  it('reports real measured setback distances and honest VERIFY status for survey/layout-dependent checks', () => {
    const plot = PRESET_PLOTS[0];
    const rules = evaluateBangkokZoneY9Rules(plot);
    const envelope = computeLegalEnvelope(plot, rules);
    const concepts = generateConceptDesigns(plot, rules, envelope);
    const tower = concepts[0];

    const frontCheck = tower.checks.find((c) => c.id === 'front-setback');
    const sideCheck = tower.checks.find((c) => c.id === 'side-setback');
    const parkingCheck = tower.checks.find((c) => c.id === 'parking');
    const mr33RoadCheck = tower.checks.find((c) => c.id === 'mr33-road');

    expect(frontCheck?.actual).toMatch(/^Measured min /);
    expect(sideCheck?.actual).toMatch(/^Measured min /);
    expect(frontCheck?.status).toBe('pass');
    expect(sideCheck?.status).toBe('pass');
    expect(parkingCheck?.status).toBe('verify');
    expect(mr33RoadCheck?.status).toBe('verify');
  });

  it('computes hole-aware net area in unionPolygonsNetArea (preserves inner courtyards)', () => {
    // 20×20m perimeter square built from 4 bars of width 5m -> 10×10m central courtyard hole
    const bars: Ring2D[] = [
      [[0, 0], [20, 0], [20, 5], [0, 5]],
      [[0, 15], [20, 15], [20, 20], [0, 20]],
      [[0, 0], [5, 0], [5, 20], [0, 20]],
      [[15, 0], [20, 0], [20, 20], [15, 20]],
    ];
    const netArea = unionPolygonsNetArea(bars);
    expect(netArea).toBeCloseTo(300, 0);
  });

  it('strictly reconciles Area Waterfall (parking, habitable, NSA) against discrete floor schedule across all presets and building types', () => {
    const types: BuildingTypeId[] = [
      'condo',
      'commercial',
      'office',
      'hotel',
      'townhouse',
    ];
    for (const basePlot of PRESET_PLOTS) {
      for (const buildingType of types) {
        const plot = { ...basePlot, buildingType };
        const rules = evaluateBangkokZoneY9Rules(plot);
        const envelope = computeLegalEnvelope(plot, rules);
        const concepts = generateConceptDesigns(plot, rules, envelope);

        for (const c of concepts) {
          const sumParking = Number(
            c.floors
              .filter((f) => f.use === 'parking')
              .reduce((s, f) => s + f.areaSqm, 0)
              .toFixed(1)
          );
          const sumCommon = Number(
            c.floors
              .filter((f) => f.use === 'podium' || f.use === 'amenity')
              .reduce((s, f) => s + f.areaSqm, 0)
              .toFixed(1)
          );
          const sumProgram = Number(
            c.floors
              .filter(
                (f) =>
                  f.use !== 'parking' &&
                  f.use !== 'podium' &&
                  f.use !== 'amenity'
              )
              .reduce((s, f) => s + f.areaSqm, 0)
              .toFixed(1)
          );

          expect(c.parkingAreaSqm).toBeCloseTo(sumParking, 1);
          expect(c.commonPodiumSqm).toBeCloseTo(sumCommon, 1);
          expect(c.programGrossSqm).toBeCloseTo(sumProgram, 1);
          expect(c.habitableGfaSqm).toBeCloseTo(
            c.totalGfaSqm - sumParking,
            1
          );
          expect(c.habitableGfaSqm).toBeCloseTo(sumProgram + sumCommon, 1);
          // Critical underwriting invariant: Net Saleable Area can NEVER exceed gross saleable program floors
          expect(c.netSaleableSqm).toBeLessThanOrEqual(sumProgram + 0.01);
          expect(c.netSaleableSqm).toBeGreaterThanOrEqual(0);
        }
      }
    }
  });

  it('does not falsely fail 2:1 sky-plane check when a concave recessed edge is toggled as a facing road', () => {
    const plot: PlotInput = {
      ...PRESET_PLOTS[0],
      roadEdgeIndices: [0, 7],
      roadFrontages: [
        { edgeIndex: 7, roadName: 'Soi Sukhumvit 55', roadWidthM: 18 },
        { edgeIndex: 0, roadName: 'Soi Sukhumvit 55', roadWidthM: 18 },
      ],
      roadAutoDetected: false,
    };
    const rules = evaluateBangkokZoneY9Rules(plot);
    const envelope = computeLegalEnvelope(plot, rules);
    const concepts = generateConceptDesigns(plot, rules, envelope);

    for (const c of concepts) {
      const skyCheck = c.checks.find((ch) => ch.id === 'sky-plane');
      expect(skyCheck?.passed).toBe(true);
      expect(c.allPassed).toBe(true);
    }
  });

  it('matches every first-paint value to the live zoning engine', () => {
    const live = evaluatePlotPipeline(PRESET_PLOTS[0]);
    const rounded = JSON.parse(JSON.stringify(live, (_, value) =>
      typeof value === 'number' ? Number(value.toFixed(4)) : value
    ));
    expect(initialSnapshot).toEqual(rounded);
  });
});
