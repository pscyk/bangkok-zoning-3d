import {
  clipPolygonsHalfPlane,
  computeSetbackPolygons,
  edgeInwardNormalCCW,
  ensureCCW,
  estimateMinInscribedWidthM,
  maxDepthFromEdge,
  polygonsArea,
  signedArea,
} from './polygon';
import { BTS_THONG_LO, ringLngLatToLocal } from './projection';
import {
  computeStandardRoadFrontSetbackM,
  getResolvedFrontages,
} from './regulations';
import type {
  EnvelopeResult,
  EnvelopeSlice,
  PlotInput,
  Ring2D,
  SkyPlaneSegment,
  Vec2,
  ZoningRulesResult,
} from './types';

export interface RoadEdgeGeometry {
  edgeIndex: number;
  p0: Vec2;
  p1: Vec2;
  inwardNormal: Vec2;
  roadWidthM: number;
  roadName: string;
  frontageM: number;
}

/**
 * Normalize plot to CCW local ENU meters and map per-edge road frontages consistently.
 */
export function getPlotLocalGeometry(plot: PlotInput): {
  origin: [number, number];
  plotCCW: Ring2D;
  roadEdges: RoadEdgeGeometry[];
  mappedRoadIndices: number[];
} {
  const origin = plot.coordinates[0] ?? BTS_THONG_LO;
  const raw = ringLngLatToLocal(plot.coordinates, origin);
  const isReversed = signedArea(raw) < 0;
  const plotCCW = ensureCCW(raw);
  const n = plotCCW.length;

  const resolved = getResolvedFrontages(plot);
  const seen = new Set<number>();
  const roadEdges: RoadEdgeGeometry[] = [];
  const mappedRoadIndices: number[] = [];

  for (const f of resolved) {
    const norm = ((f.edgeIndex % n) + n) % n;
    const edgeIndex = isReversed ? (n - 2 - norm + n) % n : norm;
    if (seen.has(edgeIndex)) continue;
    seen.add(edgeIndex);
    mappedRoadIndices.push(edgeIndex);
    const p0 = plotCCW[edgeIndex];
    const p1 = plotCCW[(edgeIndex + 1) % n];
    const inwardNormal = edgeInwardNormalCCW(plotCCW, edgeIndex);
    const frontageM = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    roadEdges.push({
      edgeIndex,
      p0,
      p1,
      inwardNormal,
      roadWidthM: f.roadWidthM,
      roadName: f.roadName,
      frontageM,
    });
  }

  return { origin, plotCCW, roadEdges, mappedRoadIndices };
}

export type EvaluatedSkyEdge = RoadEdgeGeometry & { isGoverningPlane: boolean };

/**
 * Determine which road edges govern the MR No. 55 Clause 44–46 2:1 sky-exposure plane.
 * Under Clause 46, on unequal-width corner lots, the wider road governs along the narrower
 * street up to 60m length; narrower edges longer than 60m still enforce their own 2:1 plane.
 */
export function getGoverningSkyPlaneEdges(
  roadEdges: RoadEdgeGeometry[],
  cornerWiderRoadRuleActive: boolean
): EvaluatedSkyEdge[] {
  if (roadEdges.length === 0) return [];
  let maxWidthM = -Infinity;
  for (let i = 0; i < roadEdges.length; i++) {
    if (roadEdges[i].roadWidthM > maxWidthM) {
      maxWidthM = roadEdges[i].roadWidthM;
    }
  }
  return roadEdges.map((edge) => {
    const isNarrowerCornerEdge =
      cornerWiderRoadRuleActive &&
      edge.roadWidthM < maxWidthM - 1e-4 &&
      edge.frontageM <= 60.0 + 1e-3;
    return {
      ...edge,
      isGoverningPlane: !isNarrowerCornerEdge,
    };
  });
}

export function clipByEvaluatedSkyEdges(
  polygons: Ring2D[],
  evaluatedEdges: EvaluatedSkyEdge[],
  z: number
): Ring2D[] {
  if (polygons.length === 0 || evaluatedEdges.length === 0) return polygons;
  const halfZ = z * 0.5;
  let anyActive = false;
  for (let i = 0; i < evaluatedEdges.length; i++) {
    const edge = evaluatedEdges[i];
    if (edge.isGoverningPlane && halfZ - edge.roadWidthM > 1e-4) {
      anyActive = true;
      break;
    }
  }
  if (!anyActive) return polygons;

  let current = polygons;
  for (let i = 0; i < evaluatedEdges.length; i++) {
    const edge = evaluatedEdges[i];
    if (!edge.isGoverningPlane) continue;
    if (current.length === 0) break;
    const minDistFromRoadEdge = halfZ - edge.roadWidthM;
    if (minDistFromRoadEdge <= 1e-4) continue;
    current = clipPolygonsHalfPlane(
      current,
      edge.p0,
      edge.inwardNormal,
      minDistFromRoadEdge
    );
  }
  return current;
}

/**
 * Apply MR No. 55 Clause 44–46 (2x road distance sky-exposure plane) per governing road edge at elevation `z`.
 */
export function clipBySkyExposurePlane(
  polygons: Ring2D[],
  roadEdges: RoadEdgeGeometry[],
  z: number,
  cornerWiderRoadRuleActive = false
): Ring2D[] {
  if (polygons.length === 0 || roadEdges.length === 0) return polygons;
  const halfZ = z * 0.5;
  let anyActive = false;
  for (let i = 0; i < roadEdges.length; i++) {
    if (halfZ - roadEdges[i].roadWidthM > 1e-4) {
      anyActive = true;
      break;
    }
  }
  if (!anyActive) return polygons;

  const evaluatedEdges = getGoverningSkyPlaneEdges(
    roadEdges,
    cornerWiderRoadRuleActive
  );
  return clipByEvaluatedSkyEdges(polygons, evaluatedEdges, z);
}

function computeAllowedPolygonsAtElevationWithEdges(
  z: number,
  tiers: {
    ground: Ring2D[];
    mid: Ring2D[];
    highRise: Ring2D[];
  },
  evaluatedEdges: EvaluatedSkyEdge[],
  statutoryHeightCapM: number | null,
  forceHighRiseFireLane = false
): { polygons: Ring2D[]; tierIndex: number } {
  if (statutoryHeightCapM !== null && z > statutoryHeightCapM + 1e-4) {
    return { polygons: [], tierIndex: -1 };
  }

  let base: Ring2D[];
  let tierIndex: number;

  if (forceHighRiseFireLane) {
    base = tiers.highRise;
    tierIndex = 2;
  } else if (z <= 9.0 + 1e-4) {
    base = tiers.ground;
    tierIndex = 0;
  } else if (z <= 22.9 + 1e-4) {
    base = tiers.mid;
    tierIndex = 1;
  } else {
    base = tiers.highRise;
    tierIndex = 2;
  }

  if (base.length === 0) {
    return { polygons: [], tierIndex };
  }

  const clipped = clipByEvaluatedSkyEdges(base, evaluatedEdges, z);
  return { polygons: clipped, tierIndex };
}

/**
 * Compute exact allowed buildable polygon(s) at elevation `z`, optionally forcing
 * MR No. 33 6m fire-lane perimeter on all floors (for High-Rise / Extra-Large buildings).
 */
export function computeAllowedPolygonsAtElevation(
  z: number,
  tiers: {
    ground: Ring2D[];
    mid: Ring2D[];
    highRise: Ring2D[];
  },
  roadEdges: RoadEdgeGeometry[],
  statutoryHeightCapM: number | null,
  forceHighRiseFireLane = false,
  cornerWiderRoadRuleActive = false
): { polygons: Ring2D[]; tierIndex: number } {
  const evaluatedEdges = getGoverningSkyPlaneEdges(
    roadEdges,
    cornerWiderRoadRuleActive
  );
  return computeAllowedPolygonsAtElevationWithEdges(
    z,
    tiers,
    evaluatedEdges,
    statutoryHeightCapM,
    forceHighRiseFireLane
  );
}

function buildEnvelopeSlicesForMode(params: {
  tiers: { ground: Ring2D[]; mid: Ring2D[]; highRise: Ring2D[] };
  evaluatedEdges: EvaluatedSkyEdge[];
  tier0PerEdge: Map<number, number>;
  tier1PerEdge: Map<number, number>;
  tier2PerEdge: Map<number, number>;
  tier0Front: number;
  tier1Front: number;
  tier2Front: number | null;
  heightCapM: number | null;
  maxZ: number;
  forceHighRiseFireLane: boolean;
}): EnvelopeSlice[] {
  const {
    tiers,
    evaluatedEdges,
    tier0PerEdge,
    tier1PerEdge,
    tier2PerEdge,
    tier0Front,
    tier1Front,
    tier2Front,
    heightCapM,
    maxZ,
    forceHighRiseFireLane,
  } = params;

  if (maxZ <= 0.1) return [];

  const zSet = new Set<number>([0]);
  const addZ = (z: number) => {
    if (z > 0.05 && z <= maxZ + 0.01) {
      zSet.add(Number(Math.min(z, maxZ).toFixed(2)));
    }
  };

  if (!forceHighRiseFireLane && maxZ > 9.0) {
    addZ(9.0);
    addZ(9.02);
  }
  if (!forceHighRiseFireLane && maxZ > 22.9) {
    addZ(22.9);
    addZ(23.0);
  }

  let minSlopeStart = maxZ;
  for (const edge of evaluatedEdges) {
    if (!edge.isGoverningPlane) continue;
    if (forceHighRiseFireLane && tier2Front !== null) {
      const s2 =
        2 * (edge.roadWidthM + (tier2PerEdge.get(edge.edgeIndex) ?? tier2Front));
      addZ(s2);
      minSlopeStart = Math.min(minSlopeStart, s2);
    } else {
      const s0 =
        2 * (edge.roadWidthM + (tier0PerEdge.get(edge.edgeIndex) ?? tier0Front));
      const s1 =
        2 * (edge.roadWidthM + (tier1PerEdge.get(edge.edgeIndex) ?? tier1Front));
      addZ(s0);
      addZ(s1);
      minSlopeStart = Math.min(minSlopeStart, s0, s1);
    }
  }

  if (maxZ > minSlopeStart) {
    const steps = Math.max(
      4,
      Math.min(12, Math.ceil((maxZ - minSlopeStart) / 6))
    );
    for (let i = 1; i <= steps; i++) {
      addZ(minSlopeStart + ((maxZ - minSlopeStart) * i) / steps);
    }
  }
  addZ(maxZ);

  const sortedZ = Array.from(zSet).sort((a, b) => a - b);
  const slices: EnvelopeSlice[] = [];
  for (const z of sortedZ) {
    const { polygons, tierIndex } = computeAllowedPolygonsAtElevationWithEdges(
      z,
      tiers,
      evaluatedEdges,
      heightCapM,
      forceHighRiseFireLane
    );
    const areaSqm = polygonsArea(polygons);
    if (areaSqm >= 1) {
      slices.push({ z, polygons, areaSqm, tierIndex });
    }
  }
  return slices;
}

function findMaxEnvelopeHeightM(params: {
  basePolys: Ring2D[];
  tiers: { ground: Ring2D[]; mid: Ring2D[]; highRise: Ring2D[] };
  evaluatedEdges: EvaluatedSkyEdge[];
  searchUpperZ: number;
  heightCapM: number | null;
  forceHighRiseFireLane: boolean;
}): number {
  const {
    basePolys,
    tiers,
    evaluatedEdges,
    searchUpperZ,
    heightCapM,
    forceHighRiseFireLane,
  } = params;

  if (polygonsArea(basePolys) < 4 || searchUpperZ <= 0) return 0;

  const isFeasible = (z: number): boolean => {
    const { polygons } = computeAllowedPolygonsAtElevationWithEdges(
      z,
      tiers,
      evaluatedEdges,
      heightCapM,
      forceHighRiseFireLane
    );
    return polygonsArea(polygons) >= 4;
  };

  // Within each statutory setback tier, sky-plane clipping shrinks buildable area
  // monotonically with z, so piecewise monotonic binary search gives exact 0.1m precision
  // in ~2–14 Clipper2 evaluations instead of up to 240 linear 0.5m steps.
  const segments: Array<[number, number]> = [];
  if (forceHighRiseFireLane) {
    segments.push([0, searchUpperZ]);
  } else {
    segments.push([0, Math.min(9.0, searchUpperZ)]);
    if (searchUpperZ > 9.0 + 1e-4) {
      segments.push([
        Math.min(searchUpperZ, 9.0002),
        Math.min(22.9, searchUpperZ),
      ]);
    }
    if (searchUpperZ > 22.9 + 1e-4) {
      segments.push([Math.min(searchUpperZ, 22.9002), searchUpperZ]);
    }
  }

  let bestZ = 0;
  for (let s = 0; s < segments.length; s++) {
    const [segLo, segHi] = segments[s];
    if (segLo > 0 && !isFeasible(segLo)) {
      break;
    }
    if (isFeasible(segHi)) {
      bestZ = segHi;
      continue;
    }

    let lo = segLo;
    let hi = segHi;
    for (let iter = 0; iter < 15 && hi - lo > 0.01; iter++) {
      const mid = (lo + hi) * 0.5;
      if (isFeasible(mid)) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    bestZ = lo;
    break;
  }

  return Number(bestZ.toFixed(1));
}

/**
 * Compute the complete 3D Legal Building Envelope for any arbitrary polygon plot in Bangkok Zone ย.9.
 */
export function computeLegalEnvelope(
  plot: PlotInput,
  rules: ZoningRulesResult
): EnvelopeResult {
  const { origin, plotCCW, roadEdges, mappedRoadIndices } =
    getPlotLocalGeometry(plot);

  const tier0 = rules.setbackTiers[0];
  const tier1 = rules.setbackTiers[1] ?? tier0;
  const tier2 = rules.setbackTiers[2];

  // Build per-edge front setback maps: MR 55 Cl. 41 uses 1/10 × ROW continuously across 0–22.9m (no 2m jump)
  const tier0PerEdge = new Map<number, number>();
  const tier1PerEdge = new Map<number, number>();
  const tier2PerEdge = new Map<number, number>();
  for (const edge of roadEdges) {
    const std = computeStandardRoadFrontSetbackM(
      edge.roadWidthM,
      plot.buildingType
    );
    tier0PerEdge.set(edge.edgeIndex, std);
    tier1PerEdge.set(edge.edgeIndex, std);
    tier2PerEdge.set(edge.edgeIndex, Math.max(std, 6.0));
  }

  const groundBuildable = computeSetbackPolygons(
    plotCCW,
    mappedRoadIndices,
    tier0.frontSetbackM,
    tier0.sideRearSetbackM,
    tier0PerEdge
  );
  const midBuildable = computeSetbackPolygons(
    plotCCW,
    mappedRoadIndices,
    tier1.frontSetbackM,
    tier1.sideRearSetbackM,
    tier1PerEdge
  );
  const highRiseBuildable = tier2
    ? computeSetbackPolygons(
        plotCCW,
        mappedRoadIndices,
        tier2.frontSetbackM,
        tier2.sideRearSetbackM,
        tier2PerEdge
      )
    : [];

  const tiers = {
    ground: groundBuildable,
    mid: midBuildable,
    highRise: highRiseBuildable,
  };

  const groundArea = polygonsArea(groundBuildable);
  const highRiseArea = polygonsArea(highRiseBuildable);
  const highRiseMinWidthM = estimateMinInscribedWidthM(highRiseBuildable);
  const highRiseFootprintCollapsed =
    rules.highRiseAllowed &&
    (highRiseArea < 40 || highRiseMinWidthM < 10.0) &&
    groundArea >= 25;

  const useHighRiseEnvelope =
    rules.highRiseAllowed && !highRiseFootprintCollapsed;

  // Max sky-plane ceiling across governing road edges (clamped at 120m for visual clarity on very deep plots)
  const evaluatedRoadEdges = getGoverningSkyPlaneEdges(
    roadEdges,
    rules.cornerWiderRoadRuleActive
  );
  let rawSkyCeiling = 120;
  for (const edge of evaluatedRoadEdges) {
    if (!edge.isGoverningPlane) continue;
    const d = maxDepthFromEdge(plotCCW, edge.p0, edge.inwardNormal);
    const edgeCeiling = 2 * (edge.roadWidthM + d);
    if (edgeCeiling < rawSkyCeiling) rawSkyCeiling = edgeCeiling;
  }

  const lowRiseHeightCap = Math.min(rules.statutoryHeightCapM ?? 22.9, 22.9);
  const lowRiseUpperZ = Math.min(120, rawSkyCeiling, lowRiseHeightCap);
  const maxLowRiseHeightM = findMaxEnvelopeHeightM({
    basePolys: groundBuildable,
    tiers,
    evaluatedEdges: evaluatedRoadEdges,
    searchUpperZ: lowRiseUpperZ,
    heightCapM: lowRiseHeightCap,
    forceHighRiseFireLane: false,
  });

  const lowRiseSlices = buildEnvelopeSlicesForMode({
    tiers,
    evaluatedEdges: evaluatedRoadEdges,
    tier0PerEdge,
    tier1PerEdge,
    tier2PerEdge,
    tier0Front: tier0.frontSetbackM,
    tier1Front: tier1.frontSetbackM,
    tier2Front: null,
    heightCapM: lowRiseHeightCap,
    maxZ: maxLowRiseHeightM,
    forceHighRiseFireLane: false,
  });

  let slices: EnvelopeSlice[];
  let maxEnvelopeHeightM: number;

  if (useHighRiseEnvelope) {
    const highRiseUpperZ = Math.min(
      120,
      rules.statutoryHeightCapM !== null
        ? Math.min(rawSkyCeiling, rules.statutoryHeightCapM)
        : rawSkyCeiling
    );
    maxEnvelopeHeightM = findMaxEnvelopeHeightM({
      basePolys: highRiseBuildable,
      tiers,
      evaluatedEdges: evaluatedRoadEdges,
      searchUpperZ: highRiseUpperZ,
      heightCapM: rules.statutoryHeightCapM,
      forceHighRiseFireLane: true,
    });
    slices = buildEnvelopeSlicesForMode({
      tiers,
      evaluatedEdges: evaluatedRoadEdges,
      tier0PerEdge,
      tier1PerEdge,
      tier2PerEdge,
      tier0Front: tier0.frontSetbackM,
      tier1Front: tier1.frontSetbackM,
      tier2Front: tier2 ? tier2.frontSetbackM : 6.0,
      heightCapM: rules.statutoryHeightCapM,
      maxZ: maxEnvelopeHeightM,
      forceHighRiseFireLane: true,
    });
  } else {
    maxEnvelopeHeightM = maxLowRiseHeightM;
    slices = lowRiseSlices;
  }

  // Estimate FAR-equivalent height & geometric capacity inside the active envelope
  let geometricCapacityGfaSqm = 0;
  let farReferenceHeightM = maxEnvelopeHeightM;
  let foundFarRef = false;
  const sampleStep = 3.2;
  const activeHeightCap = useHighRiseEnvelope
    ? rules.statutoryHeightCapM
    : lowRiseHeightCap;
  for (let z = sampleStep; z <= maxEnvelopeHeightM + 0.01; z += sampleStep) {
    const { polygons } = computeAllowedPolygonsAtElevationWithEdges(
      z,
      tiers,
      evaluatedRoadEdges,
      activeHeightCap,
      useHighRiseEnvelope
    );
    geometricCapacityGfaSqm += polygonsArea(polygons);
    if (!foundFarRef && geometricCapacityGfaSqm >= rules.effectiveMaxGfaSqm) {
      farReferenceHeightM = Number(z.toFixed(1));
      foundFarRef = true;
    }
  }

  let maxEnvelopeVolumeM3 = 0;
  for (let i = 0; i < slices.length - 1; i++) {
    const dz = slices[i + 1].z - slices[i].z;
    if (dz > 0.04) {
      maxEnvelopeVolumeM3 +=
        0.5 * (slices[i].areaSqm + slices[i + 1].areaSqm) * dz;
    }
  }
  maxEnvelopeVolumeM3 = Number(maxEnvelopeVolumeM3.toFixed(0));

  const activeGroundArea = useHighRiseEnvelope ? highRiseArea : groundArea;
  const maxGroundEnvelopeAreaSqm = Number(activeGroundArea.toFixed(1));

  // Sky-plane visual segments (one per road edge, clamped cleanly to useful height)
  const visualSkyTop = Math.min(
    maxEnvelopeHeightM + 10,
    Math.max(32, farReferenceHeightM + 14)
  );
  const skyPlanes: SkyPlaneSegment[] = evaluatedRoadEdges.map((edge) => ({
    p0: edge.p0,
    p1: edge.p1,
    inwardNormal: edge.inwardNormal,
    roadWidthM: edge.roadWidthM,
    roadName: edge.roadName,
    frontageM: Number(edge.frontageM.toFixed(1)),
    isGoverningPlane: edge.isGoverningPlane,
    maxZ: visualSkyTop,
  }));

  let bindingConstraint: EnvelopeResult['bindingConstraint'] = 'FAR';
  if (groundArea < 10) {
    bindingConstraint = 'SETBACK_COLLAPSE';
  } else if (highRiseFootprintCollapsed) {
    bindingConstraint = 'HIGH_RISE_FOOTPRINT_COLLAPSE';
  } else if (
    rules.statutoryHeightCapM !== null &&
    maxEnvelopeHeightM >= rules.statutoryHeightCapM - 0.2
  ) {
    bindingConstraint = 'HEIGHT_CAP';
  } else if (geometricCapacityGfaSqm < rules.effectiveMaxGfaSqm) {
    bindingConstraint = 'SKY_PLANE';
  } else if (rules.gfaCapReason !== null) {
    bindingConstraint = 'GFA_CAP';
  } else {
    bindingConstraint = 'FAR';
  }

  return {
    origin,
    plotLocal: plotCCW,
    groundBuildable,
    midBuildable,
    highRiseBuildable,
    slices,
    lowRiseSlices,
    maxEnvelopeHeightM,
    farReferenceHeightM,
    maxEnvelopeVolumeM3,
    maxGroundEnvelopeAreaSqm,
    highRiseMinWidthM,
    highRiseFootprintCollapsed,
    geometricCapacityGfaSqm,
    skyPlanes,
    bindingConstraint,
  };
}
