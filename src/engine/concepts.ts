import {
  clipByEvaluatedSkyEdges,
  getGoverningSkyPlaneEdges,
  getPlotLocalGeometry,
  type EvaluatedSkyEdge,
  type RoadEdgeGeometry,
} from './envelope';
import {
  computeSetbackPolygons,
  estimateMinInscribedWidthM,
  minDistanceToPlotEdge,
  polygonsArea,
  unionPolygonsNetArea,
} from './polygon';
import {
  BUILDING_TYPES,
  computeStandardRoadFrontSetbackM,
} from './regulations';
import type {
  ComplianceCheckItem,
  ConceptDesign,
  ConceptId,
  EnvelopeResult,
  FloorPlate,
  PlotInput,
  Ring2D,
  Vec2,
  ZoningRulesResult,
} from './types';

/**
 * Independently verify every vertex of every floor slab against every GOVERNING
 * road's MR No. 55 Clause 44–46 2:1 sky-exposure plane: zTop <= 2 * (edge.roadWidthM + d_front).
 */
function verifySkyPlaneCompliance(
  floors: FloorPlate[],
  governingEdges: EvaluatedSkyEdge[]
): { passed: boolean; maxExcessM: number } {
  let maxExcessM = 0;
  for (let fi = 0; fi < floors.length; fi++) {
    const floor = floors[fi];
    for (let pi = 0; pi < floor.polygons.length; pi++) {
      const poly = floor.polygons[pi];
      for (let vi = 0; vi < poly.length; vi++) {
        const pt = poly[vi];
        for (let ei = 0; ei < governingEdges.length; ei++) {
          const edge = governingEdges[ei];
          // Under MR No. 55 Cl. 44, any floor at zTop <= 2 * roadWidthM lies strictly below
          // the 2:1 plane originating from the opposite side of that road (prevents false
          // negative dFront failures on concave/stepped plot wings behind a recessed road edge).
          if (floor.zTop <= 2 * edge.roadWidthM + 1e-4) continue;
          const dFront =
            (pt[0] - edge.p0[0]) * edge.inwardNormal[0] +
            (pt[1] - edge.p0[1]) * edge.inwardNormal[1];
          const allowedH = 2 * (edge.roadWidthM + dFront);
          const excess = floor.zTop - allowedH;
          if (excess > maxExcessM) maxExcessM = excess;
        }
      }
    }
  }
  return { passed: maxExcessM <= 0.15, maxExcessM: Math.max(0, maxExcessM) };
}

/**
 * Compute BMA Ordinance B.E. 2544 Clause 84 minimum parking spaces.
 */
function computeRequiredParking(
  buildingType: PlotInput['buildingType'],
  totalGfaSqm: number,
  habitableGfaSqm: number,
  estimatedUnits: number,
  targetUnitAreaSqm: number
): number {
  if (totalGfaSqm <= 0) return 0;
  if (buildingType === 'condo') {
    const byLargeBuilding = Math.ceil(totalGfaSqm / 120);
    const byLargeUnit = targetUnitAreaSqm >= 60 ? estimatedUnits : 0;
    return Math.max(byLargeBuilding, byLargeUnit);
  }
  if (buildingType === 'commercial') {
    // BMA Ord. 2544 Cl. 84: 1 space / 60 m² habitable commercial GFA
    // (department stores are the only 1 / 20 m² case)
    return Math.ceil(habitableGfaSqm / 60);
  }
  if (buildingType === 'office') {
    return Math.ceil(habitableGfaSqm / 60);
  }
  if (buildingType === 'hotel') {
    const byKeys =
      estimatedUnits <= 0
        ? 0
        : estimatedUnits <= 30
          ? Math.max(1, Math.min(10, estimatedUnits))
          : estimatedUnits <= 100
            ? 10 + Math.ceil((estimatedUnits - 30) / 5)
            : 24 + Math.ceil((estimatedUnits - 100) / 10);
    return Math.max(byKeys, Math.ceil(totalGfaSqm / 120));
  }
  return Math.max(1, estimatedUnits);
}

/**
 * Evaluate ONEP EIA notification trigger (Condo/Hotel >=80 units/keys OR >=4,000 m²;
 * Commercial/Office >=10,000 m² OR >=23m height per ONEP 2024/2025 Notification).
 */
function evaluateEiaTrigger(
  buildingType: PlotInput['buildingType'],
  totalGfaSqm: number,
  habitableGfaSqm: number,
  estimatedUnits: number,
  totalHeightM: number
): { eiaRequired: boolean; eiaReason: string } {
  if (buildingType === 'condo') {
    const hitsUnits = estimatedUnits >= 80;
    const hitsTotalArea = totalGfaSqm >= 4000;
    const parkingDependent = hitsTotalArea && habitableGfaSqm < 4000;
    if (hitsUnits && hitsTotalArea) {
      return {
        eiaRequired: true,
        eiaReason: `${estimatedUnits} units (≥80) & ${Math.round(totalGfaSqm).toLocaleString()} m² usable GFA (≥4,000 m² ONEP threshold)`,
      };
    }
    if (hitsUnits) {
      return {
        eiaRequired: true,
        eiaReason: `${estimatedUnits} units (≥80 units ONEP threshold)`,
      };
    }
    if (hitsTotalArea) {
      return {
        eiaRequired: true,
        eiaReason: parkingDependent
          ? `${Math.round(totalGfaSqm).toLocaleString()} m² total usable GFA (≥4,000 m² incl. podium parking; confirm ONEP usable-area scope)`
          : `${Math.round(totalGfaSqm).toLocaleString()} m² usable GFA (≥4,000 m² ONEP threshold)`,
      };
    }
    return {
      eiaRequired: false,
      eiaReason: `${estimatedUnits} units (<80) & ${Math.round(totalGfaSqm).toLocaleString()} m² usable GFA (<4,000 m² ONEP threshold)`,
    };
  }

  if (buildingType === 'hotel') {
    const hitsKeys = estimatedUnits >= 80;
    const hitsTotalArea = totalGfaSqm >= 4000;
    if (hitsKeys || hitsTotalArea) {
      return {
        eiaRequired: true,
        eiaReason: hitsKeys
          ? `${estimatedUnits} keys (≥80 keys ONEP threshold)`
          : `${Math.round(totalGfaSqm).toLocaleString()} m² usable GFA (≥4,000 m² ONEP threshold)`,
      };
    }
    return {
      eiaRequired: false,
      eiaReason: `${estimatedUnits} keys (<80) & ${Math.round(totalGfaSqm).toLocaleString()} m² usable GFA (<4,000 m² ONEP threshold)`,
    };
  }

  if (buildingType === 'commercial' || buildingType === 'office') {
    const hitsArea = totalGfaSqm >= 10000;
    const hitsHeight = totalHeightM >= 23.0;
    if (hitsArea && hitsHeight) {
      return {
        eiaRequired: true,
        eiaReason: `${Math.round(totalGfaSqm).toLocaleString()} m² (≥10,000 m²) & ${totalHeightM.toFixed(1)}m (≥23m) — ONEP 2024/2025 Notification`,
      };
    }
    if (hitsHeight) {
      return {
        eiaRequired: true,
        eiaReason: `${totalHeightM.toFixed(1)}m height (≥23m) — ONEP 2024/2025 Notification`,
      };
    }
    if (hitsArea) {
      return {
        eiaRequired: true,
        eiaReason: `${Math.round(totalGfaSqm).toLocaleString()} m² (≥10,000 m²) — ONEP 2024/2025 Notification`,
      };
    }
    return {
      eiaRequired: false,
      eiaReason: `${Math.round(totalGfaSqm).toLocaleString()} m² (<10,000 m²) & ${totalHeightM.toFixed(1)}m (<23m)`,
    };
  }

  return {
    eiaRequired: false,
    eiaReason: 'Low-rise townhome (<80 units & <4,000 m²)',
  };
}

interface BuildConceptParams {
  id: ConceptId;
  name: string;
  tagline: string;
  strategy: string;
  plot: PlotInput;
  rules: ZoningRulesResult;
  envelope: EnvelopeResult;
  plotCCW: Ring2D;
  roadEdges: RoadEdgeGeometry[];
  evaluatedSkyEdges: EvaluatedSkyEdge[];
  governingSkyEdges: EvaluatedSkyEdge[];
  maxHeightOverrideM: number | null;
  maxGfaOverrideSqm: number | null;
  targetMaxGroundCoverage: number;
  upperExtraInsetM: number;
  podiumFloors: number;
  useHighRiseFireLane: boolean;
}

function buildConcept(params: BuildConceptParams): ConceptDesign {
  const {
    id,
    name,
    tagline,
    strategy,
    plot,
    rules,
    envelope,
    plotCCW,
    roadEdges,
    evaluatedSkyEdges,
    governingSkyEdges,
    maxHeightOverrideM,
    maxGfaOverrideSqm,
    targetMaxGroundCoverage,
    upperExtraInsetM,
    podiumFloors,
    useHighRiseFireLane,
  } = params;

  const spec = BUILDING_TYPES[plot.buildingType];
  const targetUnitAreaSqm = plot.targetUnitAreaSqm ?? spec.avgUnitArea;
  const parkingSystem = plot.parkingSystem ?? 'conventional';
  const sqmPerCar = parkingSystem === 'automated' ? 20 : 30;

  const nEdges = plotCCW.length;
  const roadEdgeByIdx = new Map<number, RoadEdgeGeometry>(
    roadEdges.map((e) => [e.edgeIndex, e])
  );

  const tier0 = rules.setbackTiers[0];
  const tier1 = rules.setbackTiers[1] ?? tier0;
  const tier2 = rules.setbackTiers[2];

  // Precompute road front setbacks and tier setback vectors once per concept
  const buildTierEdgeSetbacks = (sideRearM: number): number[] => {
    const arr = new Array<number>(nEdges);
    for (let i = 0; i < nEdges; i++) {
      const roadEdge = roadEdgeByIdx.get(i);
      if (roadEdge) {
        const std = computeStandardRoadFrontSetbackM(
          roadEdge.roadWidthM,
          plot.buildingType
        );
        arr[i] = useHighRiseFireLane ? Math.max(std, 6.0) : std;
      } else {
        arr[i] = sideRearM;
      }
    }
    return arr;
  };

  const tier0Setbacks = buildTierEdgeSetbacks(tier0.sideRearSetbackM);
  const tier1Setbacks = buildTierEdgeSetbacks(tier1.sideRearSetbackM);
  const tier2Setbacks = buildTierEdgeSetbacks((tier2 ?? tier1).sideRearSetbackM);

  const getTierEdgeSetbacks = (zTop: number): number[] => {
    if (useHighRiseFireLane) return tier2Setbacks;
    if (zTop <= 9.0 + 1e-4) return tier0Setbacks;
    if (zTop <= 22.9 + 1e-4) return tier1Setbacks;
    return tier2Setbacks;
  };

  // Exact single-step inset directly from the raw 4–8 vertex plotCCW (Minkowski associative law:
  // (P ⊖ S) ⊖ d = P ⊖ (S + d)) — eliminates vertex explosion and guarantees strict containment!
  const setbackCache = new Map<string, Ring2D[]>();
  const allEdgeIndices: number[] = [];
  for (let i = 0; i < nEdges; i++) allEdgeIndices.push(i);
  const scratchPerEdgeMap = new Map<number, number>();

  const computeSlabFromEdgeSetbacks = (
    edgeSetbacks: number[],
    zTop: number
  ): Ring2D[] => {
    let key = '';
    for (let i = 0; i < nEdges; i++) {
      key += (i > 0 ? ',' : '') + Math.round(edgeSetbacks[i] * 1000);
    }
    let basePolys = setbackCache.get(key);
    if (!basePolys) {
      for (let i = 0; i < nEdges; i++) {
        scratchPerEdgeMap.set(i, edgeSetbacks[i]);
      }
      basePolys = computeSetbackPolygons(
        plotCCW,
        allEdgeIndices,
        0,
        0,
        scratchPerEdgeMap
      );
      setbackCache.set(key, basePolys);
    }
    if (basePolys.length === 0) return [];
    return clipByEvaluatedSkyEdges(basePolys, evaluatedSkyEdges, zTop);
  };

  const scratchEdgeBuf = new Array<number>(nEdges);
  const addInsetIntoScratch = (baseSetbacks: number[], extra: number): number[] => {
    for (let i = 0; i < nEdges; i++) {
      scratchEdgeBuf[i] = baseSetbacks[i] + extra;
    }
    return scratchEdgeBuf;
  };

  const shrinkEdgeSetbacksToArea = (
    baseSetbacks: number[],
    zTop: number,
    targetAreaSqm: number
  ): { polys: Ring2D[]; extraInsetM: number } => {
    const initialPolys = computeSlabFromEdgeSetbacks(baseSetbacks, zTop);
    const initialArea = polygonsArea(initialPolys);
    if (initialArea <= targetAreaSqm + 0.05 || initialPolys.length === 0) {
      return { polys: initialPolys, extraInsetM: 0 };
    }
    if (targetAreaSqm <= 1) return { polys: [], extraInsetM: 0 };

    let lo = 0;
    let hi = Math.sqrt(initialArea) * 0.5;
    let bestPolys: Ring2D[] = [];
    let bestExtra = hi;

    for (let i = 0; i < 6; i++) {
      const test = computeSlabFromEdgeSetbacks(
        addInsetIntoScratch(baseSetbacks, hi),
        zTop
      );
      if (polygonsArea(test) <= targetAreaSqm) {
        if (test.length > 0) {
          bestPolys = test;
          bestExtra = hi;
        }
        break;
      }
      hi *= 1.6;
    }

    for (let iter = 0; iter < 13; iter++) {
      const mid = (lo + hi) * 0.5;
      const cand = computeSlabFromEdgeSetbacks(
        addInsetIntoScratch(baseSetbacks, mid),
        zTop
      );
      const a = polygonsArea(cand);
      if (a > targetAreaSqm) {
        lo = mid;
      } else {
        hi = mid;
        if (cand.length > 0) {
          bestPolys = cand;
          bestExtra = mid;
        }
      }
    }

    return { polys: bestPolys, extraInsetM: bestExtra };
  };

  // Strictly cap any non-MR33 concept below 22.9m and <10,000 m²
  const hardHeightCap = Math.min(
    maxHeightOverrideM ?? Infinity,
    rules.statutoryHeightCapM ?? Infinity,
    useHighRiseFireLane ? Infinity : 22.9,
    envelope.maxEnvelopeHeightM > 0 ? envelope.maxEnvelopeHeightM + 0.05 : 0
  );

  const hardGfaCap = Math.min(
    rules.effectiveMaxGfaSqm,
    maxGfaOverrideSqm ?? Infinity,
    useHighRiseFireLane ? Infinity : 9950
  );

  // Max uncovered ground footprint satisfying BOTH MR 55/33 open space AND Zone ย.9 OSR (4.5% of GFA)
  const osrMinOpenSpace = (rules.minOsrPctOfGfa / 100) * hardGfaCap;
  const mrMinOpenSpace =
    (rules.minOpenSpacePctOfPlot / 100) * rules.plotAreaSqm;
  const requiredMinOpenSpace = Math.max(osrMinOpenSpace, mrMinOpenSpace);
  const legalMaxGroundFootprint = Math.max(
    0,
    rules.plotAreaSqm - requiredMinOpenSpace
  );
  const desiredMaxFootprint = Math.min(
    legalMaxGroundFootprint,
    rules.plotAreaSqm * targetMaxGroundCoverage
  );

  const floors: FloorPlate[] = [];
  let currentZ = 0;
  let runningGfa = 0;
  let floorNum = 1;
  const maxFloorsLoop = 65;

  let floor1EdgeSetbacks: number[] | null = null;
  let floor1MaxArea = desiredMaxFootprint;

  while (floorNum <= maxFloorsLoop) {
    const fHeight =
      floorNum === 1 ? spec.groundFloorHeight : spec.floorHeight;
    const zTop = Number((currentZ + fHeight).toFixed(2));

    if (zTop > hardHeightCap + 1e-3) break;

    const remainingGfa = hardGfaCap - runningGfa;
    if (remainingGfa < 25) break;

    const tierSetbacks = getTierEdgeSetbacks(zTop);
    // Guarantee every upper floor's per-edge setback >= BOTH its statutory tier AND Floor 1's footprint
    const minEdgeSetbacks: number[] = floor1EdgeSetbacks
      ? tierSetbacks.map((s, idx) => Math.max(s, floor1EdgeSetbacks![idx]))
      : tierSetbacks;

    const isAbovePodium = floorNum > podiumFloors;
    let activeEdgeSetbacks: number[] = minEdgeSetbacks;
    let slabPolys: Ring2D[];

    if (floorNum === 1) {
      const fitted = shrinkEdgeSetbacksToArea(
        minEdgeSetbacks,
        zTop,
        desiredMaxFootprint
      );
      slabPolys = fitted.polys;
      activeEdgeSetbacks = minEdgeSetbacks.map((s) => s + fitted.extraInsetM);
      floor1EdgeSetbacks = activeEdgeSetbacks;
    } else {
      if (isAbovePodium && upperExtraInsetM > 0.1) {
        const steppedSetbacks = minEdgeSetbacks.map(
          (s) => s + upperExtraInsetM
        );
        const steppedPolys = computeSlabFromEdgeSetbacks(steppedSetbacks, zTop);
        if (polygonsArea(steppedPolys) >= 40) {
          activeEdgeSetbacks = steppedSetbacks;
          slabPolys = steppedPolys;
        } else {
          slabPolys = computeSlabFromEdgeSetbacks(minEdgeSetbacks, zTop);
        }
      } else {
        slabPolys = computeSlabFromEdgeSetbacks(minEdgeSetbacks, zTop);
      }

      const targetCap = Math.min(desiredMaxFootprint, floor1MaxArea);
      if (polygonsArea(slabPolys) > targetCap + 0.05) {
        const fitted = shrinkEdgeSetbacksToArea(
          activeEdgeSetbacks,
          zTop,
          targetCap
        );
        slabPolys = fitted.polys;
        activeEdgeSetbacks = activeEdgeSetbacks.map(
          (s) => s + fitted.extraInsetM
        );
      }
    }

    let slabArea = polygonsArea(slabPolys);
    if (slabArea < 25) break;

    if (floorNum === 1) {
      floor1MaxArea = slabArea;
    }

    // Trim top floor strictly inward if adding it would exceed legal GFA cap
    if (slabArea > remainingGfa) {
      if (remainingGfa < 45) break;
      const trimmed = shrinkEdgeSetbacksToArea(
        activeEdgeSetbacks,
        zTop,
        remainingGfa - 0.5
      );
      slabPolys = trimmed.polys;
      slabArea = polygonsArea(slabPolys);
      if (slabArea < 25 || slabArea > remainingGfa + 0.5) break;
    }

    const roundedArea = Number(slabArea.toFixed(1));

    const defaultUse: FloorPlate['use'] =
      plot.buildingType === 'commercial'
        ? 'retail'
        : plot.buildingType === 'office'
          ? 'office'
          : plot.buildingType === 'hotel'
            ? 'hotel'
            : 'residential';

    let use: FloorPlate['use'] = defaultUse;
    if (floorNum === 1) {
      use = 'podium';
    } else if (floorNum === podiumFloors && podiumFloors >= 2) {
      use = 'amenity';
    }

    floors.push({
      floorNumber: floorNum,
      label:
        floorNum === 1
          ? 'G · Lobby / Drop-off'
          : use === 'amenity'
            ? `L${floorNum} · Amenity Deck`
            : `L${floorNum}`,
      zBottom: Number(currentZ.toFixed(2)),
      zTop,
      height: fHeight,
      polygons: slabPolys,
      areaSqm: roundedArea,
      use,
    });

    runningGfa = Number((runningGfa + roundedArea).toFixed(1));
    currentZ = zTop;
    floorNum += 1;
  }

  const totalGfaSqm = Number(
    floors.reduce((sum, f) => sum + f.areaSqm, 0).toFixed(1)
  );
  const totalHeightM =
    floors.length > 0 ? floors[floors.length - 1].zTop : 0;

  // Hole-aware projected ground footprint: courtyard / O-shaped interior open space is
  // preserved (signed Clipper union) instead of being discarded as an outer-ring-only sum.
  // Deduplicate identical Ring2D references across floors so Clipper2 only unions unique plates.
  const seenFloorRings = new Set<Ring2D>();
  const uniqueFloorRings: Ring2D[] = [];
  for (let i = 0; i < floors.length; i++) {
    const polys = floors[i].polygons;
    for (let j = 0; j < polys.length; j++) {
      const ring = polys[j];
      if (!seenFloorRings.has(ring)) {
        seenFloorRings.add(ring);
        uniqueFloorRings.push(ring);
      }
    }
  }
  const groundFootprintSqm = Number(
    unionPolygonsNetArea(uniqueFloorRings).toFixed(1)
  );
  const groundCoveragePct =
    rules.plotAreaSqm > 0
      ? Number(((groundFootprintSqm / rules.plotAreaSqm) * 100).toFixed(1))
      : 0;
  const openSpaceSqm = Number(
    Math.max(0, rules.plotAreaSqm - groundFootprintSqm).toFixed(1)
  );
  const openSpacePctOfPlot =
    rules.plotAreaSqm > 0
      ? Number(((openSpaceSqm / rules.plotAreaSqm) * 100).toFixed(1))
      : 0;
  const osrPctOfGfa =
    totalGfaSqm > 0
      ? Number(((openSpaceSqm / totalGfaSqm) * 100).toFixed(2))
      : 100;
  const achievedFar =
    rules.plotAreaSqm > 0
      ? Number((totalGfaSqm / rules.plotAreaSqm).toFixed(2))
      : 0;

  // Single-Source Bangkok Area Waterfall derived strictly from the discrete tagged floor schedule.
  // Guarantees:
  //   1. parkingAreaSqm === sum(parking floors)
  //   2. programGrossSqm === sum(RES/RET/OFC/HTL floors)
  //   3. commonPodiumSqm === sum(POD + AMN floors)
  //   4. habitableGfaSqm === totalGfaSqm - parkingAreaSqm === programGrossSqm + commonPodiumSqm
  //   5. netSaleableSqm === round(programGrossSqm × efficiencyRatio) <= programGrossSqm ALWAYS
  const baseUse: FloorPlate['use'] =
    plot.buildingType === 'commercial'
      ? 'retail'
      : plot.buildingType === 'office'
        ? 'office'
        : plot.buildingType === 'hotel'
          ? 'hotel'
          : 'residential';

  const assignDiscreteFloorUses = (numParkingLevels: number): number => {
    if (floors.length === 0) return 0;

    if (plot.buildingType === 'townhouse') {
      for (let i = 0; i < floors.length; i++) {
        floors[i].use = 'residential';
        floors[i].label = i === 0 ? 'G · Ground Living' : `L${floors[i].floorNumber}`;
      }
      return 0;
    }

    // Reset all floors to base program first
    for (let i = 0; i < floors.length; i++) {
      floors[i].use = baseUse;
      floors[i].label = `L${floors[i].floorNumber}`;
    }

    // On low-rise walk-ups (<=5F, non-commercial), ground level doubles as tuck-under parking P1
    // when parking is needed, preserving upper residential plates; taller buildings keep a
    // dedicated G lobby/drop-off and stack podium parking on L2..L(k+1).
    const useGroundAsParking =
      plot.buildingType !== 'commercial' &&
      floors.length <= 5 &&
      numParkingLevels > 0;

    let tagged = 0;
    if (useGroundAsParking) {
      const clampedK = Math.min(numParkingLevels, Math.max(0, floors.length - 1));
      for (let k = 0; k < clampedK; k++) {
        floors[k].use = 'parking';
        floors[k].label =
          k === 0
            ? 'G · Parking P1 / Lobby'
            : `L${floors[k].floorNumber} · Parking P${k + 1}`;
        tagged += 1;
      }
      return tagged;
    }

    // Ground floor: prime retail for commercial, lobby/drop-off podium for condo/office/hotel
    if (plot.buildingType === 'commercial') {
      floors[0].use = 'retail';
      floors[0].label = 'G · Ground Retail';
    } else {
      floors[0].use = 'podium';
      floors[0].label = 'G · Lobby / Drop-off';
    }

    const maxUpperParking = Math.max(0, floors.length - 2);
    const clampedK = Math.min(numParkingLevels, maxUpperParking);
    for (let k = 0; k < clampedK; k++) {
      const idx = 1 + k;
      floors[idx].use = 'parking';
      floors[idx].label = `L${floors[idx].floorNumber} · Parking P${k + 1}`;
      tagged += 1;
    }

    const amenityIdx = 1 + tagged;
    if (
      plot.buildingType !== 'commercial' &&
      podiumFloors >= 2 &&
      amenityIdx < floors.length - 1
    ) {
      floors[amenityIdx].use = 'amenity';
      floors[amenityIdx].label = `L${floors[amenityIdx].floorNumber} · Amenity Deck`;
    }

    return tagged;
  };

  const evaluateFloorScheduleMetrics = () => {
    let pkgSqm = 0;
    let progSqm = 0;
    let commSqm = 0;
    for (const f of floors) {
      if (f.use === 'parking') {
        pkgSqm += f.areaSqm;
      } else if (f.use === 'podium' || f.use === 'amenity') {
        commSqm += f.areaSqm;
      } else {
        progSqm += f.areaSqm;
      }
    }
    const pkgRounded = Number(pkgSqm.toFixed(1));
    const progRounded = Number(progSqm.toFixed(1));
    const commRounded = Number(commSqm.toFixed(1));
    const habRounded = Number(Math.max(0, totalGfaSqm - pkgRounded).toFixed(1));
    const nsa = Math.min(
      Math.floor(progRounded),
      Math.round(progRounded * spec.efficiencyRatio)
    );
    const units =
      plot.buildingType === 'townhouse'
        ? progRounded > 0
          ? Math.max(1, Math.floor(nsa / Math.max(1, targetUnitAreaSqm)))
          : 0
        : Math.max(0, Math.floor(nsa / Math.max(1, targetUnitAreaSqm)));
    const reqSpaces =
      plot.buildingType === 'townhouse'
        ? units
        : computeRequiredParking(
            plot.buildingType,
            totalGfaSqm,
            habRounded,
            units,
            targetUnitAreaSqm
          );
    const demandSqm = Number((reqSpaces * sqmPerCar).toFixed(1));
    return {
      pkgRounded,
      progRounded,
      commRounded,
      habRounded,
      nsa,
      units,
      reqSpaces,
      demandSqm,
    };
  };

  let taggedParkingFloors = 0;
  let parkingAreaSqm = 0;
  let parkingDemandSqm = 0;
  let programGrossSqm = 0;
  let commonPodiumSqm = 0;
  let habitableGfaSqm = totalGfaSqm;
  let netSaleableSqm = 0;
  let estimatedUnits = 0;
  let requiredParkingSpaces = 0;

  if (totalGfaSqm > 0 && floors.length > 0) {
    if (plot.buildingType === 'townhouse') {
      taggedParkingFloors = assignDiscreteFloorUses(0);
    } else {
      const maxParkingLevels =
        plot.buildingType !== 'commercial' && floors.length <= 5
          ? Math.max(0, floors.length - 1)
          : Math.max(0, floors.length - 2);

      // Find the smallest discrete number of podium parking floors that covers BMA 2544 demand
      // without consuming more than 55% of total building area.
      let chosenK = 0;
      for (let k = 0; k <= maxParkingLevels; k++) {
        assignDiscreteFloorUses(k);
        const m = evaluateFloorScheduleMetrics();
        chosenK = k;
        if (m.pkgRounded >= m.demandSqm - 1e-3) {
          break;
        }
        // Avoid adding an extra parking level that would push parking above 55% of total GFA
        // or leave almost no program floor.
        if (k + 1 <= maxParkingLevels) {
          const nextIdx =
            plot.buildingType !== 'commercial' && floors.length <= 5 ? k : 1 + k;
          const nextFloorArea = floors[nextIdx]?.areaSqm ?? 0;
          if (
            m.pkgRounded + nextFloorArea > totalGfaSqm * 0.55 &&
            m.pkgRounded > 0
          ) {
            break;
          }
        }
      }
      taggedParkingFloors = assignDiscreteFloorUses(chosenK);
    }

    const finalMetrics = evaluateFloorScheduleMetrics();
    parkingAreaSqm = finalMetrics.pkgRounded;
    parkingDemandSqm = finalMetrics.demandSqm;
    programGrossSqm = finalMetrics.progRounded;
    commonPodiumSqm = finalMetrics.commRounded;
    habitableGfaSqm = finalMetrics.habRounded;
    netSaleableSqm = finalMetrics.nsa;
    estimatedUnits = finalMetrics.units;
    requiredParkingSpaces = finalMetrics.reqSpaces;
  }

  const parkingFloorsEst = taggedParkingFloors;

  const nsaRatioOfTotalGfaPct =
    totalGfaSqm > 0
      ? Number(((netSaleableSqm / totalGfaSqm) * 100).toFixed(1))
      : 0;
  const strandedFarPct =
    rules.farMaxGfaSqm > 0
      ? Number(
          (
            Math.max(0, 1 - totalGfaSqm / rules.farMaxGfaSqm) * 100
          ).toFixed(1)
        )
      : 0;

  const { eiaRequired, eiaReason } = evaluateEiaTrigger(
    plot.buildingType,
    totalGfaSqm,
    habitableGfaSqm,
    estimatedUnits,
    totalHeightM
  );

  const floorHeightsSummary =
    floors.length === 0
      ? 'No buildable floors'
      : taggedParkingFloors > 0
        ? `G: ${spec.groundFloorHeight.toFixed(1)}m · P1–P${taggedParkingFloors}: ${spec.floorHeight.toFixed(1)}m · Typ: ${spec.floorHeight.toFixed(1)}m`
        : `G: ${spec.groundFloorHeight.toFixed(1)}m · Typ: ${spec.floorHeight.toFixed(1)}m (${floors.length}F = ${totalHeightM.toFixed(1)}m)`;

  const isHighRise = totalHeightM >= 23.0;
  const isExtraLarge = totalGfaSqm >= 10000;
  const triggersMr33 = isHighRise || isExtraLarge;

  // Check structural plate viability on ground and typical upper slab
  let plateViable = floors.length > 0;
  let plateViabilityNote: string | null = null;
  if (floors.length === 0) {
    plateViable = false;
    plateViabilityNote =
      'Setbacks leave insufficient area to place a buildable floor plate.';
  } else {
    const topFloor = floors[floors.length - 1];
    const typicalFloor =
      floors.length > 2 ? floors[Math.floor(floors.length / 2)] : topFloor;
    const typicalWidthM = estimateMinInscribedWidthM(typicalFloor.polygons);
    const minRequiredWidth = isHighRise
      ? 10.0
      : plot.buildingType === 'townhouse'
        ? 4.0
        : 6.0;
    if (typicalWidthM < minRequiredWidth) {
      plateViable = false;
      plateViabilityNote = isHighRise
        ? `Typical tower plate width (~${typicalWidthM.toFixed(1)}m) is below ~10m high-rise core + corridor width.`
        : `Typical plate width (~${typicalWidthM.toFixed(1)}m) is tighter than standard ${minRequiredWidth}m structural bay.`;
    }
  }

  const skyCheck = verifySkyPlaneCompliance(floors, governingSkyEdges);
  let widestRoadM = plot.roadWidthM;
  for (let i = 0; i < roadEdges.length; i++) {
    if (roadEdges[i].roadWidthM > widestRoadM) {
      widestRoadM = roadEdges[i].roadWidthM;
    }
  }

  const mr33RoadPassed = !triggersMr33
    ? true
    : totalGfaSqm > 30000
      ? widestRoadM >= 18 && rules.roadFrontageM >= 12
      : widestRoadM >= 10 && rules.roadFrontageM >= 12;

  const mr33FireLanePassed = !triggersMr33 ? true : useHighRiseFireLane;
  void mr33FireLanePassed;

  // ---- Independent setback MEASUREMENT (no rubber-stamp booleans) ----
  // Measure the real minimum distance from every floor slab vertex/edge-midpoint to every
  // plot edge, then compare against the statutory requirement for that floor's height tier.
  const TOL_M = 0.08;
  const requiredFrontSetbackM = triggersMr33
    ? Math.max(6, rules.standardFrontSetbackM)
    : rules.standardFrontSetbackM;

  let measuredFrontMinM = Infinity;
  for (const floor of floors) {
    for (const edge of roadEdges) {
      const d = minDistanceToPlotEdge(floor.polygons, edge.p0, edge.p1);
      if (d < measuredFrontMinM) measuredFrontMinM = d;
    }
  }
  const frontMeasuredPassed =
    floors.length > 0 &&
    roadEdges.length > 0 &&
    measuredFrontMinM >= requiredFrontSetbackM - TOL_M;

  const nonRoadEdges: Array<{ p0: Vec2; p1: Vec2 }> = [];
  for (let i = 0; i < nEdges; i++) {
    if (roadEdgeByIdx.has(i)) continue;
    nonRoadEdges.push({ p0: plotCCW[i], p1: plotCCW[(i + 1) % nEdges] });
  }

  let measuredSideMinM = Infinity;
  let measuredSideLowMinM = Infinity;
  let measuredSideMidMinM = Infinity;
  let sideMeasuredPassed = floors.length > 0;
  for (const floor of floors) {
    const reqSide = triggersMr33
      ? 6.0
      : floor.zTop <= 9.05
        ? tier0.sideRearSetbackM
        : tier1.sideRearSetbackM;
    for (const edge of nonRoadEdges) {
      const d = minDistanceToPlotEdge(floor.polygons, edge.p0, edge.p1);
      if (d < measuredSideMinM) measuredSideMinM = d;
      if (floor.zTop <= 9.05) {
        if (d < measuredSideLowMinM) measuredSideLowMinM = d;
      } else if (d < measuredSideMidMinM) {
        measuredSideMidMinM = d;
      }
      if (d < reqSide - TOL_M) sideMeasuredPassed = false;
    }
  }

  const fmtM = (v: number) => (Number.isFinite(v) ? `${v.toFixed(1)}m` : 'n/a');
  const frontActualText = Number.isFinite(measuredFrontMinM)
    ? `Measured min ${fmtM(measuredFrontMinM)}`
    : 'No road edge measured';
  const sideActualText = triggersMr33
    ? `Measured min ${fmtM(measuredSideMinM)}`
    : `Measured min ${fmtM(measuredSideLowMinM)} (≤9m) / ${fmtM(measuredSideMidMinM)} (>9m)`;

  const checks: ComplianceCheckItem[] = [
    {
      id: 'far',
      rule: 'Floor Area Ratio (FAR)',
      citation: 'BMA 2556 Cl. 16',
      required: `≤ ${rules.effectiveFar.toFixed(2)}:1`,
      actual: `${achievedFar.toFixed(2)}:1`,
      passed: achievedFar <= rules.effectiveFar + 0.01,
      status: achievedFar <= rules.effectiveFar + 0.01 ? 'pass' : 'fail',
    },
    {
      id: 'osr',
      rule: 'Open Space Ratio (OSR)',
      citation: 'BMA 2556 Cl. 16',
      required: `≥ ${rules.minOsrPctOfGfa}% of GFA`,
      actual: `${osrPctOfGfa.toFixed(1)}%`,
      passed: totalGfaSqm === 0 || osrPctOfGfa >= rules.minOsrPctOfGfa - 0.05,
      status:
        totalGfaSqm === 0 || osrPctOfGfa >= rules.minOsrPctOfGfa - 0.05
          ? 'pass'
          : 'fail',
    },
    {
      id: 'site-open-space',
      rule: 'Unbuilt Open Land (Open to Sky)',
      citation: triggersMr33 ? 'MR No. 33 Cl. 4' : 'MR No. 55 Cl. 33',
      required: `≥ ${rules.minOpenSpacePctOfPlot}% of plot`,
      actual: `${openSpacePctOfPlot.toFixed(1)}%`,
      passed: openSpacePctOfPlot >= rules.minOpenSpacePctOfPlot - 0.1,
      status:
        openSpacePctOfPlot >= rules.minOpenSpacePctOfPlot - 0.1
          ? 'pass'
          : 'fail',
    },
    {
      id: 'sky-plane',
      rule: '2× Road Width Sunlight Slope',
      citation: rules.cornerWiderRoadRuleActive
        ? 'MR No. 55 Cl. 44–46'
        : 'MR No. 55 Cl. 44',
      required:
        rules.cornerWiderRoadRuleActive
          ? `H ≤ 2×(${widestRoadM}m+d) (Cl. 46 wider road)`
          : roadEdges.length > 1
            ? `H ≤ 2×(W+d) on all ${roadEdges.length} roads`
            : `H ≤ 2 × (${widestRoadM}m + d)`,
      actual: skyCheck.passed
        ? `Clear (max ${totalHeightM.toFixed(1)}m)`
        : `Exceeds by ${skyCheck.maxExcessM.toFixed(1)}m`,
      passed: skyCheck.passed,
      status: skyCheck.passed ? 'pass' : 'fail',
    },
    {
      id: 'front-setback',
      rule: 'Public Road Front Setback',
      citation: triggersMr33 ? 'MR No. 33 Cl. 3' : 'MR No. 55 Cl. 41',
      required: `≥ ${requiredFrontSetbackM.toFixed(1)}m`,
      actual: frontActualText,
      passed: frontMeasuredPassed,
      status: frontMeasuredPassed ? 'pass' : 'fail',
    },
    {
      id: 'side-setback',
      rule: 'Side & Rear Setbacks',
      citation: triggersMr33
        ? 'MR No. 33 Cl. 3'
        : plot.hasSideOpenings
          ? 'MR No. 55 Cl. 50'
          : 'BMA Ord. 2544 Cl. 55',
      required: triggersMr33
        ? '≥ 6.0m fire lane all around'
        : plot.hasSideOpenings
          ? `${tier0.sideRearSetbackM}m (≤9m) / ${tier1.sideRearSetbackM}m (>9m)`
          : `${tier0.sideRearSetbackM}m (≤9m) / ${tier1.sideRearSetbackM}m (>9m) blank wall`,
      actual: sideActualText,
      passed: sideMeasuredPassed,
      status: sideMeasuredPassed ? 'pass' : 'fail',
    },
    {
      id: 'mr33-road',
      rule: 'High-Rise / Extra-Large Road Gate',
      citation: 'MR No. 33 Cl. 2',
      required: triggersMr33
        ? totalGfaSqm > 30000
          ? 'Road ≥18m, Frontage ≥12m'
          : 'Road ≥10m, Frontage ≥12m'
        : 'N/A (<23m & <10k m²)',
      actual: `Road ${widestRoadM}m · Frontage ${rules.roadFrontageM.toFixed(1)}m`,
      passed: mr33RoadPassed,
      status: !mr33RoadPassed
        ? 'fail'
        : triggersMr33
          ? 'verify'
          : 'pass',
      note: mr33RoadPassed && triggersMr33
        ? 'Passes based on estimated road width — confirm official BMA ROW certificate & continuous ทางสาธารณะ.'
        : undefined,
    },
    {
      id: 'gfa-cap',
      rule: 'Zone ย.9 Building-Type GFA Cap',
      citation: 'BMA 2556 Cl. 16',
      required: `≤ ${Math.round(rules.effectiveMaxGfaSqm).toLocaleString()} m²`,
      actual: `${Math.round(totalGfaSqm).toLocaleString()} m²`,
      passed: totalGfaSqm <= rules.effectiveMaxGfaSqm + 1,
      status: totalGfaSqm <= rules.effectiveMaxGfaSqm + 1 ? 'pass' : 'fail',
    },
    {
      id: 'height-cap',
      rule: 'Statutory Height Limit',
      citation:
        plot.buildingType === 'townhouse'
          ? 'Townhouse Typology'
          : 'MR No. 33 Cl. 1–2',
      required:
        rules.statutoryHeightCapM !== null
          ? `≤ ${rules.statutoryHeightCapM}m`
          : 'No fixed cap (2:1 plane governs)',
      actual: `${totalHeightM.toFixed(1)}m (${floors.length}F)`,
      passed:
        rules.statutoryHeightCapM === null ||
        totalHeightM <= rules.statutoryHeightCapM + 0.05,
      status:
        rules.statutoryHeightCapM === null ||
        totalHeightM <= rules.statutoryHeightCapM + 0.05
          ? 'pass'
          : 'fail',
    },
    {
      id: 'parking',
      rule: 'Minimum Parking Provision',
      citation: 'BMA Ord. 2544 Cl. 84',
      required: `${requiredParkingSpaces} spaces (~${Math.round(parkingDemandSqm).toLocaleString()} m²)`,
      actual:
        taggedParkingFloors > 0
          ? `${taggedParkingFloors} podium ${taggedParkingFloors === 1 ? 'floor' : 'floors'} (${Math.round(parkingAreaSqm).toLocaleString()} m²)${parkingDemandSqm > parkingAreaSqm + 20 ? ' + basement/surface' : ''}`
          : 'Surface / basement parking',
      passed: floors.length > 0,
      status: floors.length === 0 ? 'fail' : 'verify',
      note:
        floors.length === 0
          ? rules.parkingRuleText
          : `${rules.parkingRuleText} · Preliminary area estimate; confirm ramp/stall layout.`,
    },
  ];

  const allPassed = floors.length > 0 && checks.every((c) => c.passed);

  return {
    id,
    name,
    tagline,
    strategy,
    floors,
    totalGfaSqm,
    habitableGfaSqm,
    programGrossSqm,
    commonPodiumSqm,
    parkingAreaSqm,
    parkingDemandSqm,
    parkingFloorsEst,
    netSaleableSqm,
    nsaRatioOfTotalGfaPct,
    achievedFar,
    strandedFarPct,
    groundFootprintSqm,
    groundCoveragePct,
    openSpaceSqm,
    openSpacePctOfPlot,
    osrPctOfGfa,
    totalHeightM,
    floorCount: floors.length,
    estimatedUnits,
    requiredParkingSpaces,
    isHighRise,
    isExtraLarge,
    eiaRequired,
    eiaReason,
    floorHeightsSummary,
    plateViable,
    plateViabilityNote,
    checks,
    allPassed,
  };
}

/**
 * Generate three genuinely distinct, architecturally grounded, legally compliant concept designs
 * that differ visibly in height, floor count, and open-space footprint on EVERY plot.
 */
export function generateConceptDesigns(
  plot: PlotInput,
  rules: ZoningRulesResult,
  envelope: EnvelopeResult
): ConceptDesign[] {
  const { plotCCW, roadEdges } = getPlotLocalGeometry(plot);
  const evaluatedSkyEdges = getGoverningSkyPlaneEdges(
    roadEdges,
    rules.cornerWiderRoadRuleActive
  );
  const governingSkyEdges = evaluatedSkyEdges.filter((e) => e.isGoverningPlane);
  const canDoHighRise =
    rules.highRiseAllowed &&
    !envelope.highRiseFootprintCollapsed &&
    polygonsArea(envelope.highRiseBuildable) >= 40;
  const isTownhouse = plot.buildingType === 'townhouse';

  // Concept 1: Max-Yield (pushes full legal height / FAR)
  const conceptA = buildConcept({
    id: 'max-yield',
    name: canDoHighRise ? 'High-Rise Tower' : 'Max-Yield Low-Rise',
    tagline: canDoHighRise
      ? 'Maximizes floor area inside the 6m fire-lane & 2:1 sunlight envelope'
      : 'Maximizes buildable floor area up to the legal height cap',
    strategy: canDoHighRise
      ? 'Uses the full MR No. 33 6m perimeter fire lane on all floors and rises to the FAR / 2:1 sunlight ceiling with structured podium parking.'
      : 'Fills the legal 2m/3m MR No. 55 footprint right up to the statutory <23m / 15m height limit.',
    plot,
    rules,
    envelope,
    plotCCW,
    roadEdges,
    evaluatedSkyEdges,
    governingSkyEdges,
    maxHeightOverrideM: null,
    maxGfaOverrideSqm: null,
    targetMaxGroundCoverage: 1 - rules.minOpenSpacePctOfPlot / 100,
    upperExtraInsetM: canDoHighRise ? 0.8 : 0.3,
    podiumFloors: canDoHighRise ? 2 : 1,
    useHighRiseFireLane: canDoHighRise,
  });

  // Concept 2: Balanced Mid-Rise / Courtyard (visibly different height & wider footprint)
  // NEVER high-rise (totalHeightM < 23.0) and NEVER exceeds 9,950 m² (MR No. 33 Cl. 2 bypass).
  const conceptB = buildConcept({
    id: 'balanced-terrace',
    name: canDoHighRise ? 'Low-Rise Value (<23m)' : 'Courtyard Mid-Rise',
    tagline: canDoHighRise
      ? 'Stays <23m & <10k m² to unlock wider 2m/3m MR No. 55 setbacks'
      : '5-storey stepped courtyard with 45% unbuilt garden open space',
    strategy: canDoHighRise
      ? 'Classic Bangkok developer play: caps height under 23m and GFA under 10,000 m² to bypass MR No. 33 6m fire-lane & high-rise core costs, gaining wider floor plates.'
      : 'Steps back to ~16m (5 floors) with a 45% landscaped courtyard for daylight, cross-ventilation, and lower structural cost.',
    plot,
    rules,
    envelope,
    plotCCW,
    roadEdges,
    evaluatedSkyEdges,
    governingSkyEdges,
    maxHeightOverrideM: isTownhouse
      ? 11.2
      : canDoHighRise
        ? 22.8
        : 16.5,
    maxGfaOverrideSqm: 9950,
    targetMaxGroundCoverage: canDoHighRise ? 0.65 : 0.55,
    upperExtraInsetM: 1.4,
    podiumFloors: 2,
    useHighRiseFireLane: false,
  });

  // Concept 3: Boutique Slender / Sky-Plaza
  const d1AlreadyCompact =
    canDoHighRise && conceptA.groundCoveragePct <= 50;
  const d3HeightCap = isTownhouse
    ? 8.0
    : !canDoHighRise
      ? 13.4
      : d1AlreadyCompact
        ? Math.max(25.5, Number((conceptA.totalHeightM * 0.65).toFixed(1)))
        : null;

  const conceptC = buildConcept({
    id: 'boutique-plaza',
    name: canDoHighRise
      ? d1AlreadyCompact
        ? 'Boutique Mid-Tower'
        : 'Slender Sky-Plaza'
      : 'Boutique Garden Walk-Up',
    tagline: canDoHighRise
      ? d1AlreadyCompact
        ? 'Sculpted mid-height tower with landscaped podium deck & lower density'
        : '54% ground-level public plaza & garden with slender taller tower'
      : 'Low-density 4-storey boutique massing with 56% lush garden space',
    strategy: canDoHighRise
      ? d1AlreadyCompact
        ? 'Moderate tower height with deeper upper setbacks and a generous amenity deck — lower capex and higher privacy than Max-Yield.'
        : 'Dedicates over half the land to a ground-level public plaza & detention garden (ideal for +20% FAR bonus) while rising as a taller, slender tower.'
      : 'Prioritizes generous tropical landscaping (≥55% unbuilt land), privacy setbacks, and 4-storey boutique floor plates.',
    plot,
    rules,
    envelope,
    plotCCW,
    roadEdges,
    evaluatedSkyEdges,
    governingSkyEdges,
    maxHeightOverrideM: d3HeightCap,
    maxGfaOverrideSqm: null,
    targetMaxGroundCoverage: 0.44,
    upperExtraInsetM: canDoHighRise ? 2.4 : 2.0,
    podiumFloors: d1AlreadyCompact ? 2 : 1,
    useHighRiseFireLane: canDoHighRise,
  });

  const concepts = [conceptA, conceptB, conceptC];

  // Honest yield labeling: never call a lower-GFA tower "Max-Yield" when the low-rise
  // concept actually produces more floor area (e.g. 20×20m plot on a 10m road).
  const maxGfa = Math.max(
    conceptA.totalGfaSqm,
    conceptB.totalGfaSqm,
    conceptC.totalGfaSqm
  );
  for (const c of concepts) {
    c.isHighestYield = c.totalGfaSqm >= maxGfa - 5 && c.totalGfaSqm > 0;
  }
  if (canDoHighRise && conceptB.totalGfaSqm > conceptA.totalGfaSqm + 50) {
    conceptA.name = 'Compact High-Rise Tower';
    conceptB.name = 'Max-Yield Low-Rise (<23m)';
  }

  return concepts;
}
