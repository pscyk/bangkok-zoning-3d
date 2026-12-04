import {
  BTS_STATIONS,
  haversineDistanceM,
  lngLatToLocal,
  localToLngLat,
  ringLngLatToLocal,
} from './projection';
import {
  edgeLength,
  ensureCCW,
  pointInRing,
  polygonArea,
  polygonCentroid,
  polygonPerimeter,
  signedArea,
} from './polygon';
import type {
  BuildingTypeId,
  BuildingTypeSpec,
  LegalCitation,
  PlotInput,
  Ring2D,
  RoadFrontageEdge,
  SetbackTier,
  Vec2,
  ZoningRulesResult,
} from './types';

export const BUILDING_TYPES: Record<BuildingTypeId, BuildingTypeSpec> = {
  condo: {
    id: 'condo',
    label: 'Condominium',
    thaiName: 'อาคารอยู่อาศัยรวม',
    shortDesc: 'Multi-family residential tower or low-rise condo',
    isResidential: true,
    floorHeight: 3.0,
    groundFloorHeight: 4.2,
    minOpenSpacePct: 30, // MR No. 55 Cl. 33 / MR No. 33 Cl. 4
    efficiencyRatio: 0.78,
    avgUnitArea: 48,
    accentHex: '#2563eb',
  },
  commercial: {
    id: 'commercial',
    label: 'Commercial',
    thaiName: 'อาคารพาณิชยกรรม',
    shortDesc: 'Community mall, mixed retail, F&B hub',
    isResidential: false,
    floorHeight: 4.2,
    groundFloorHeight: 5.0,
    minOpenSpacePct: 10, // MR No. 55 Cl. 33 / MR No. 33 Cl. 4
    efficiencyRatio: 0.80,
    avgUnitArea: 120,
    accentHex: '#d97706',
  },
  office: {
    id: 'office',
    label: 'Office',
    thaiName: 'อาคารสำนักงาน',
    shortDesc: 'Grade-A or boutique commercial workspace',
    isResidential: false,
    floorHeight: 3.8,
    groundFloorHeight: 5.2,
    minOpenSpacePct: 10,
    efficiencyRatio: 0.82,
    avgUnitArea: 250,
    accentHex: '#0f766e',
  },
  hotel: {
    id: 'hotel',
    label: 'Boutique Hotel',
    thaiName: 'โรงแรม',
    shortDesc: 'Hospitality / serviced hotel (80-key threshold in ย.9)',
    isResidential: true,
    floorHeight: 3.2,
    groundFloorHeight: 4.8,
    minOpenSpacePct: 30,
    efficiencyRatio: 0.74,
    avgUnitArea: 38,
    accentHex: '#7c3aed',
  },
  townhouse: {
    id: 'townhouse',
    label: 'Townhome / Low-Rise',
    thaiName: 'บ้านแถว / อาคารพักอาศัย',
    shortDesc: '3–4 storey urban residences (≤15m, narrow-soi friendly)',
    isResidential: true,
    floorHeight: 3.2,
    groundFloorHeight: 3.6,
    minOpenSpacePct: 30,
    efficiencyRatio: 0.88,
    avgUnitArea: 180,
    accentHex: '#059669',
  },
};

/**
 * Compute front setback from public road property line under:
 * - Ministerial Regulation No. 55 (B.E. 2543) Clause 41
 * - BMA Ordinance on Building Control B.E. 2544 Clause 50
 */
export function computeStandardRoadFrontSetbackM(
  roadWidthM: number,
  _buildingType: BuildingTypeId
): number {
  if (roadWidthM < 6) {
    // >2 storeys / >8m or commercial/rowhouse: 6m from road centerline
    return Math.max(0.5, 6 - roadWidthM / 2);
  }
  if (roadWidthM < 10) {
    // 6m from road centerline for >2 storeys / >8m / commercial / condo
    return Math.max(1.0, 6 - roadWidthM / 2);
  }
  if (roadWidthM <= 20) {
    // 1/10 of public road ROW width from property boundary
    return Number((roadWidthM * 0.1).toFixed(2));
  }
  // Road > 20m: at least 2.0m from property boundary
  return 2.0;
}

/**
 * Resolve normalized per-edge road frontages (falling back to plot.roadEdgeIndices + plot.roadWidthM).
 */
export function getResolvedFrontages(plot: PlotInput): RoadFrontageEdge[] {
  const n = plot.coordinates.length;
  if (n < 3) return [];
  if (plot.roadFrontages && plot.roadFrontages.length > 0) {
    return plot.roadFrontages.map((f) => ({
      ...f,
      edgeIndex: ((f.edgeIndex % n) + n) % n,
    }));
  }
  const indices = plot.roadEdgeIndices.length > 0 ? plot.roadEdgeIndices : [0];
  return indices.map((idx) => ({
    edgeIndex: ((idx % n) + n) % n,
    roadName: plot.roadName ?? 'Public Road',
    roadWidthM: plot.roadWidthM,
  }));
}

export interface CornerSplaySpec {
  vertexIndex: number;
  vertex: Vec2;
  /** Midpoint of the 4m splay chord */
  chordMidpoint: Vec2;
  /** Unit inward bisector vector pointing into the plot */
  inwardBisector: Vec2;
  interiorAngleDeg: number;
}

/**
 * Identify corners where two adjacent public road edges meet at an interior angle < 135°,
 * triggering MR No. 55 Clause 5 mandatory ≥4.0m diagonal corner splay (ปาดมุม).
 */
export function findCornerSplayCorners(
  plotCCW: Ring2D,
  ccwRoadEdgeIndices: number[]
): CornerSplaySpec[] {
  const n = plotCCW.length;
  if (n < 3) return [];
  const roadSet = new Set(ccwRoadEdgeIndices.map((idx) => ((idx % n) + n) % n));
  const corners: CornerSplaySpec[] = [];

  for (let vIdx = 0; vIdx < n; vIdx++) {
    const prevEdge = (vIdx - 1 + n) % n;
    const nextEdge = vIdx;
    if (!roadSet.has(prevEdge) || !roadSet.has(nextEdge)) continue;

    const prevPt = plotCCW[prevEdge];
    const vertex = plotCCW[vIdx];
    const nextPt = plotCCW[(vIdx + 1) % n];

    const dx1 = prevPt[0] - vertex[0];
    const dy1 = prevPt[1] - vertex[1];
    const len1 = Math.hypot(dx1, dy1);

    const dx2 = nextPt[0] - vertex[0];
    const dy2 = nextPt[1] - vertex[1];
    const len2 = Math.hypot(dx2, dy2);

    if (len1 < 1.0 || len2 < 1.0) continue;

    const d1: Vec2 = [dx1 / len1, dy1 / len1]; // along incoming road backwards
    const d2: Vec2 = [dx2 / len2, dy2 / len2]; // along outgoing road forwards

    // In CCW ring, sweeping CCW from d2 to d1 traverses the polygon interior
    const cross = d2[0] * d1[1] - d2[1] * d1[0];
    const dot = d2[0] * d1[0] + d2[1] * d1[1];
    let angleRad = Math.atan2(cross, dot);
    if (angleRad < 0) angleRad += Math.PI * 2;
    const interiorAngleDeg = (angleRad * 180) / Math.PI;

    if (interiorAngleDeg > 5 && interiorAngleDeg < 135 - 1e-3) {
      const chordVecLen = Math.hypot(d2[0] - d1[0], d2[1] - d1[1]);
      if (chordVecLen < 1e-6) continue;
      // Equal-angle splay of chord length >= 4.0m
      const t = Math.min(len1 * 0.45, len2 * 0.45, 4.0 / chordVecLen);
      const p1: Vec2 = [vertex[0] + t * d1[0], vertex[1] + t * d1[1]];
      const p2: Vec2 = [vertex[0] + t * d2[0], vertex[1] + t * d2[1]];
      const chordMidpoint: Vec2 = [(p1[0] + p2[0]) * 0.5, (p1[1] + p2[1]) * 0.5];
      const bx = d1[0] + d2[0];
      const by = d1[1] + d2[1];
      const bLen = Math.hypot(bx, by);
      if (bLen < 1e-6) continue;
      corners.push({
        vertexIndex: vIdx,
        vertex,
        chordMidpoint,
        inwardBisector: [bx / bLen, by / bLen],
        interiorAngleDeg,
      });
    }
  }

  return corners;
}

function closestPointDistToSegment(p: Vec2, a: Vec2, b: Vec2): Vec2 {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  if (l2 < 1e-9) return a;
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
  return [a[0] + t * dx, a[1] + t * dy];
}

/**
 * Evaluate all applicable Bangkok Zone ย.9 + National Building Control Act regulations
 * for a given plot, corner/single road frontages, road widths, and building type.
 */
export function evaluateBangkokZoneY9Rules(plot: PlotInput): ZoningRulesResult {
  const spec = BUILDING_TYPES[plot.buildingType];
  const origin = plot.coordinates[0] ?? BTS_STATIONS[0].coords;
  const localRaw = ringLngLatToLocal(plot.coordinates, origin);
  const isReversed = signedArea(localRaw) < 0;
  const plotCCW = ensureCCW(localRaw);

  const plotAreaSqm = polygonArea(plotCCW);
  const plotPerimeterM = polygonPerimeter(plotCCW);

  const n = plotCCW.length;
  const resolved = getResolvedFrontages(plot);

  const mapIdx = (idx: number) => {
    const norm = ((idx % n) + n) % n;
    return isReversed ? (n - 2 - norm + n) % n : norm;
  };

  // Map each CCW road edge with its street key, width, length, and unit tangent
  const edgeInfoMap = new Map<
    number,
    {
      ccwIdx: number;
      key: string;
      roadName: string;
      widthM: number;
      lengthM: number;
      tangent: Vec2;
    }
  >();
  let totalRoadFrontageM = 0;

  for (const f of resolved) {
    const ccwIdx = mapIdx(f.edgeIndex);
    const a = plotCCW[ccwIdx];
    const b = plotCCW[(ccwIdx + 1) % n];
    const len = edgeLength(plotCCW, ccwIdx);
    const ux = len > 1e-6 ? (b[0] - a[0]) / len : 1;
    const uy = len > 1e-6 ? (b[1] - a[1]) / len : 0;
    const prev = edgeInfoMap.get(ccwIdx);
    if (!prev || f.roadWidthM > prev.widthM) {
      if (!prev) totalRoadFrontageM += len;
      edgeInfoMap.set(ccwIdx, {
        ccwIdx,
        key: `${f.roadName}::${f.roadWidthM}`,
        roadName: f.roadName,
        widthM: f.roadWidthM,
        lengthM: len,
        tangent: [ux, uy],
      });
    }
  }

  // Group CONTIGUOUS adjacent edges on the same street (so disconnected U-plot arms or
  // perpendicular corner edges NEVER sum together under MR No. 33 Cl. 2!)
  const areContiguousChainEdges = (idxA: number, idxB: number): boolean => {
    const a = edgeInfoMap.get(idxA);
    const b = edgeInfoMap.get(idxB);
    if (!a || !b) return false;
    if (a.key !== b.key) return false;
    const dot = a.tangent[0] * b.tangent[0] + a.tangent[1] * b.tangent[1];
    return dot >= 0.64; // <= ~50° curve; rejects 90° turns even with generic name
  };

  const contiguousChains: Array<{ widthM: number; lengthM: number; roadName: string }> = [];
  const visitedEdges = new Set<number>();

  for (const ccwIdx of edgeInfoMap.keys()) {
    if (visitedEdges.has(ccwIdx)) continue;
    // Walk backward to find start of contiguous chain (handling wrap-around safely)
    let start = ccwIdx;
    let guard = 0;
    while (guard < n) {
      const prevIdx = (start - 1 + n) % n;
      if (!areContiguousChainEdges(prevIdx, start) || prevIdx === ccwIdx) break;
      start = prevIdx;
      guard++;
    }
    if (visitedEdges.has(start)) continue;

    let chainLen = 0;
    let cur = start;
    const info = edgeInfoMap.get(start)!;
    while (!visitedEdges.has(cur)) {
      visitedEdges.add(cur);
      chainLen += edgeInfoMap.get(cur)!.lengthM;
      const nextIdx = (cur + 1) % n;
      if (!areContiguousChainEdges(cur, nextIdx)) break;
      cur = nextIdx;
    }
    contiguousChains.push({
      widthM: info.widthM,
      lengthM: chainLen,
      roadName: info.roadName,
    });
  }

  // Max contiguous single-road frontage on qualifying >=10m / >=18m road (MR No. 33 Cl. 2)
  let qualifyingFrontage10m = 0;
  let qualifyingFrontage18m = 0;
  let widestRoadM = plot.roadWidthM;
  let maxSingleRoadFrontageM = 0;

  for (const chain of contiguousChains) {
    if (chain.widthM > widestRoadM) widestRoadM = chain.widthM;
    if (chain.lengthM > maxSingleRoadFrontageM) maxSingleRoadFrontageM = chain.lengthM;
    if (chain.widthM >= 10 && chain.lengthM > qualifyingFrontage10m) {
      qualifyingFrontage10m = chain.lengthM;
    }
    if (chain.widthM >= 18 && chain.lengthM > qualifyingFrontage18m) {
      qualifyingFrontage18m = chain.lengthM;
    }
  }

  const roadFrontageM =
    qualifyingFrontage10m > 0
      ? qualifyingFrontage10m
      : maxSingleRoadFrontageM || totalRoadFrontageM;

  // Detect MR 55 Cl. 45/46 (2+ unequal roads) and Cl. 5 corner splay (<135°)
  const distinctRoadWidths = new Set(resolved.map((f) => f.roadWidthM));
  const cornerWiderRoadRuleActive =
    resolved.length >= 2 && distinctRoadWidths.size >= 2;
  const splayCorners = findCornerSplayCorners(
    plotCCW,
    Array.from(edgeInfoMap.keys())
  );
  const cornerSplayRequired = splayCorners.length > 0;

  // Real-world distances from plot centroid and boundary to the NEAREST of the 3 Sukhumvit
  // Line stations bordering Zone ย.9 (Phrom Phong E5 / Thong Lo E6 / Ekkamai E7).
  const centroidLocal = polygonCentroid(plotCCW);
  const centroidLngLat = localToLngLat(centroidLocal, origin);

  let nearestStation = BTS_STATIONS[0];
  let nearestMinDist = Infinity;
  let distanceToBtsM = Infinity;
  let minDistanceToBtsM = Infinity;
  let maxDistanceToBtsM = 0;

  for (const station of BTS_STATIONS) {
    const centroidDist = haversineDistanceM(centroidLngLat, station.coords);
    const stationLocal = lngLatToLocal(station.coords, origin);
    let stationMin = pointInRing(stationLocal, plotCCW) ? 0 : centroidDist;
    let stationMax = centroidDist;
    for (let i = 0; i < n; i++) {
      const vDist = haversineDistanceM(plot.coordinates[i], station.coords);
      if (vDist < stationMin) stationMin = vDist;
      if (vDist > stationMax) stationMax = vDist;

      const closest = closestPointDistToSegment(
        stationLocal,
        plotCCW[i],
        plotCCW[(i + 1) % n]
      );
      const eDist = haversineDistanceM(
        localToLngLat(closest, origin),
        station.coords
      );
      if (eDist < stationMin) stationMin = eDist;
    }

    if (stationMin < nearestMinDist) {
      nearestMinDist = stationMin;
      nearestStation = station;
      distanceToBtsM = centroidDist;
      minDistanceToBtsM = stationMin;
      maxDistanceToBtsM = stationMax;
    }
  }

  const nearestBtsName = nearestStation.name;
  minDistanceToBtsM = Number(minDistanceToBtsM.toFixed(1));
  maxDistanceToBtsM = Number(maxDistanceToBtsM.toFixed(1));
  distanceToBtsM = Number(distanceToBtsM.toFixed(1));
  const withinBts500m = minDistanceToBtsM <= 500;
  const straddlesBts500m = minDistanceToBtsM <= 500 && maxDistanceToBtsM > 500;

  // 1. Bangkok Comprehensive Plan B.E. 2556 — Clause 16 (Zone ย.9)
  const baseFar = 7.0;
  let farBonusPct = 0;
  if (plot.farBonus.publicPlaza) farBonusPct += 10;
  if (plot.farBonus.detentionPond) farBonusPct += 10;
  farBonusPct = Math.min(20, farBonusPct);
  const effectiveFar = Number((baseFar * (1 + farBonusPct / 100)).toFixed(2));
  const farMaxGfaSqm = plotAreaSqm * effectiveFar;
  const minOsrPctOfGfa = 4.5;

  // 2. Ministerial Regulation No. 33 (B.E. 2535) — High-Rise (>=23m) & Extra-Large (>=10,000 m²)
  let highRiseAllowed = true;
  let highRiseBlockReason: string | null = null;

  if (plot.buildingType === 'townhouse') {
    highRiseAllowed = false;
    highRiseBlockReason = 'Low-rise townhouse typology capped at ≤15m (4 storeys)';
  } else if (widestRoadM < 10) {
    highRiseAllowed = false;
    highRiseBlockReason = `Road width ${widestRoadM}m < 10m minimum required by MR No. 33 Cl. 2 for high-rise (≥23m)`;
  } else if (qualifyingFrontage10m < 12) {
    highRiseAllowed = false;
    highRiseBlockReason = `Contiguous frontage on ≥10m road is ${qualifyingFrontage10m.toFixed(1)}m (< 12m required by MR No. 33 Cl. 2)`;
  }

  let extraLargeAllowed = true;
  let extraLargeBlockReason: string | null = null;
  if (widestRoadM < 10 || qualifyingFrontage10m < 12) {
    extraLargeAllowed = false;
    extraLargeBlockReason =
      widestRoadM < 10
        ? `Road width ${widestRoadM}m < 10m minimum (MR No. 33 Cl. 2)`
        : `Contiguous frontage ${qualifyingFrontage10m.toFixed(1)}m < 12m minimum on ≥10m road (MR No. 33 Cl. 2)`;
  }

  // 3. Building-type GFA caps under Zone ย.9 (BMA Comprehensive Plan B.E. 2556 Cl. 16) + MR No. 33 Cl. 2
  let effectiveMaxGfaSqm = farMaxGfaSqm;
  let gfaCapReason: string | null = null;

  const applyGfaCap = (cap: number, reason: string) => {
    if (cap < effectiveMaxGfaSqm) {
      effectiveMaxGfaSqm = cap;
      gfaCapReason = reason;
    }
  };

  if (!extraLargeAllowed) {
    applyGfaCap(9999, `Capped <10,000 m² (${extraLargeBlockReason})`);
  } else if (qualifyingFrontage18m < 12) {
    applyGfaCap(
      30000,
      'MR No. 33 Cl. 2: GFA >30,000 m² requires ≥12m contiguous frontage on an ≥18m public road'
    );
  }

  if (plot.buildingType === 'condo') {
    // Zone ย.9 is High-Density Residential: multi-family ≥10,000 m² is governed by MR No. 33
    // Cl. 2 (≥10m road / ≥12m frontage for 10k–30k m², ≥18m road for >30k m²) and the Zone ย.9
    // FAR 7:1 — there is NO blanket 30m-road / 500m-BTS ban for condominiums.
    // (verified: MinReg_CityPlanBKK_2556.pdf#page=33)
  } else if (plot.buildingType === 'commercial') {
    if (widestRoadM < 16 && !withinBts500m) {
      applyGfaCap(
        10000,
        'Zone ย.9 Cl. 16: Commercial >10,000 m² requires ≥16m road or ≤500m from BTS'
      );
    }
    if (widestRoadM < 12 && !withinBts500m) {
      applyGfaCap(
        5000,
        'Zone ย.9 Cl. 16: Commercial >5,000 m² requires ≥12m road or ≤500m from BTS'
      );
    }
  } else if (plot.buildingType === 'office') {
    if (widestRoadM < 16 && !withinBts500m) {
      applyGfaCap(
        10000,
        'Zone ย.9 Cl. 16: Office >10,000 m² requires ≥16m road or ≤500m from BTS'
      );
    }
  } else if (plot.buildingType === 'hotel') {
    if (widestRoadM < 12 && !withinBts500m) {
      applyGfaCap(
        3840,
        'Zone ย.9 Cl. 16: Hotel >80 rooms requires ≥12m road or ≤500m from BTS'
      );
    }
  } else if (plot.buildingType === 'townhouse') {
    applyGfaCap(
      Math.min(farMaxGfaSqm, plotAreaSqm * 2.8),
      'Townhouse typology capped at 4 storeys (≤15m)'
    );
  }

  // 4. Statutory Height Cap
  let statutoryHeightCapM: number | null = null;
  if (plot.buildingType === 'townhouse') {
    statutoryHeightCapM = 15.0;
  } else if (!highRiseAllowed) {
    statutoryHeightCapM = 22.9;
  }

  // 5. Setback Tiers (MR No. 55 Cl. 41 uses 1/10 × ROW continuously across 0–22.9m — no 2m jump!)
  const standardFrontSetbackM = computeStandardRoadFrontSetbackM(
    widestRoadM,
    plot.buildingType
  );
  // MR No. 55 Cl. 50 blank walls are 0.5m, BUT in Bangkok the BMA Ordinance B.E. 2544 Cl. 55
  // independently requires 1.0m (≤9m) / 2.0m (9–23m) surrounding clearance (narrow small-house
  // exceptions aside), so the stricter BMA figure governs inside the capital.
  const lowSide = plot.hasSideOpenings ? 2.0 : 1.0;
  const midSide = plot.hasSideOpenings ? 3.0 : 2.0;

  const setbackTiers: SetbackTier[] = [
    {
      label: 'Tier 1 · Low (0 – 9m)',
      minHeightM: 0,
      maxHeightM: 9.0,
      frontSetbackM: standardFrontSetbackM,
      sideRearSetbackM: lowSide,
      citation: 'MR No. 55 Cl. 41 & Cl. 50',
    },
    {
      label: 'Tier 2 · Mid (9 – 23m)',
      minHeightM: 9.0,
      maxHeightM: 22.9,
      frontSetbackM: standardFrontSetbackM,
      sideRearSetbackM: midSide,
      citation: 'MR No. 55 Cl. 41 & Cl. 50',
    },
  ];

  if (highRiseAllowed) {
    setbackTiers.push({
      label: 'Tier 3 · High-Rise (≥23m)',
      minHeightM: 22.9,
      maxHeightM: 250,
      frontSetbackM: Math.max(6.0, standardFrontSetbackM),
      sideRearSetbackM: 6.0,
      citation: 'MR No. 33 Cl. 3 (6m fire-lane perimeter)',
    });
  }

  const minOpenSpacePctOfPlot = spec.minOpenSpacePct;
  const maxGroundFootprintSqm = plotAreaSqm * (1 - minOpenSpacePctOfPlot / 100);

  const parkingRuleText =
    plot.buildingType === 'condo'
      ? 'BMA Ord. 2544 Cl. 84: 1 space / unit (if ≥60 m²) or 1 / 120 m² total GFA'
      : plot.buildingType === 'commercial'
        ? 'BMA Ord. 2544 Cl. 84: 1 space / 60 m² habitable commercial GFA (department stores require 1 / 20 m²)'
        : plot.buildingType === 'office'
          ? 'BMA Ord. 2544 Cl. 84: 1 space / 60 m² habitable office GFA'
          : plot.buildingType === 'hotel'
            ? 'BMA Ord. 2544 Cl. 84: 10 (≤30 keys), +1/5 (31–100), +1/10 (>100) vs 1/120 m² GFA'
            : 'BMA Ord. 2544 Cl. 84: 1 space / townhome unit';

  const advisories: string[] = [];
  if (straddlesBts500m) {
    advisories.push(
      `BTS 500m Straddle: Parcel spans ${minDistanceToBtsM.toFixed(0)}m–${maxDistanceToBtsM.toFixed(0)}m from ${nearestBtsName} (crosses 500m TOD line). Confirm certified BMA title survey boundary.`
    );
  }
  if (cornerSplayRequired) {
    advisories.push(
      'MR No. 55 Cl. 5 (ปาดมุม): Road corner <135° — verify if title deed already includes mandatory 4.0m corner splay legs (advisory only; polygon not auto-cut).'
    );
  }
  if (cornerWiderRoadRuleActive) {
    advisories.push(
      `MR No. 55 Cl. 45–46 (Corner / Through-Lot): Wider road governs the 2:1 sky-exposure plane up to 60m along the narrower street (each road retains its Cl. 41 front setback).`
    );
  }
  const hasNarrowOrUnnamedSoi =
    widestRoadM < 10 ||
    plot.roadAutoDetected === true ||
    resolved.some(
      (f) =>
        f.roadName === 'service soi' ||
        f.roadName === 'residential soi' ||
        f.roadName === 'Thonglor Local Soi' ||
        f.roadName === 'Unknown Street'
    );
  if (hasNarrowOrUnnamedSoi) {
    advisories.push(
      'Confirm BMA Official ROW & Public Road Status (ทางสาธารณะ): OSM road widths are screening estimates; verify certified BMA ROW width & legal public frontage before permit submission.'
    );
  }
  if (!plot.hasSideOpenings) {
    advisories.push(
      'Blank wall: BMA Ord. 2544 Cl. 55 requires 1m (≤9m) / 2m (9–23m) clearance in Bangkok (MR 55 Cl. 50 0.5m / zero-lot-line requires qualifying exception & neighbor consent).'
    );
  }
  if (farBonusPct > 0 && effectiveMaxGfaSqm < farMaxGfaSqm - 1) {
    advisories.push(
      `Stranded FAR Bonus: +${farBonusPct}% FAR bonus adds 0 m² usable GFA because ${gfaCapReason ?? 'road/height cap'} binds below base FAR.`
    );
  }
  advisories.push(
    `BMA 2556 OSR ≥50% Permeable Earth: At least 50% of required Zone ย.9 OSR (≥4.5% of GFA) must remain natural permeable earth (limits full-site basement slabs beneath open space).`
  );

  const citations: LegalCitation[] = [
    {
      code: 'BMA 2556 Cl. 16',
      title: 'Zone ย.9 FAR Limit',
      summary:
        farBonusPct > 0
          ? `Base 7:1 + ${farBonusPct}% bonus (Cl. 30–34) = ${effectiveFar}:1`
          : 'High-Density Residential (Brown) base Floor Area Ratio 7:1',
      valueLabel: `${effectiveFar}:1 (${Math.round(farMaxGfaSqm).toLocaleString()} m²)`,
    },
    {
      code: 'BMA 2556 Cl. 16',
      title: 'Zone ย.9 OSR Minimum',
      summary:
        'Unobstructed ground open space ≥ 4.5% of total Gross Floor Area (≥50% permeable soil)',
      valueLabel: `≥ ${minOsrPctOfGfa}% of GFA`,
    },
    {
      code: 'MR No. 55 Cl. 33',
      title: 'Site Open Space (Unbuilt Land)',
      summary: spec.isResidential
        ? 'Residential buildings must keep ≥ 30% open to sky (max 70% ground coverage)'
        : 'Commercial/office buildings must keep ≥ 10% open to sky (max 90% ground coverage)',
      valueLabel: `≥ ${minOpenSpacePctOfPlot}% of plot`,
    },
    {
      code: cornerWiderRoadRuleActive ? 'MR No. 55 Cl. 44–46' : 'MR No. 55 Cl. 44',
      title: '2× Road Width Sunlight Slope',
      summary: cornerWiderRoadRuleActive
        ? `Wider ${widestRoadM}m road governs H ≤ 2×(W+d) within 60m along narrower corner/through-lot street`
        : 'Height at any point ≤ 2 × perpendicular distance to opposite side of each public road (63.4° plane)',
      valueLabel: `H ≤ 2 × (${widestRoadM}m + d)`,
    },
    {
      code: 'MR No. 55 Cl. 41 / 50',
      title: 'Front & Neighbor Setbacks',
      summary: plot.hasSideOpenings
        ? `Front ${standardFrontSetbackM}m (1/10 ROW across 0–22.9m); Side/Rear ${lowSide}m (≤9m) → ${midSide}m (9–23m)${highRiseAllowed ? ' → 6.0m (≥23m)' : ''}`
        : `Front ${standardFrontSetbackM}m; Blank wall ${lowSide}m (≤9m) / ${midSide}m (9–23m) per BMA Ord. 2544 Cl. 55 (MR 55 Cl. 50 0.5m needs qualifying exception)${highRiseAllowed ? ' → 6.0m (≥23m)' : ''}`,
      valueLabel: `${standardFrontSetbackM}m / ${lowSide}–${highRiseAllowed ? '6' : midSide}m`,
    },
    {
      code: 'MR No. 33 Cl. 2–3',
      title: 'High-Rise & Extra-Large Gate',
      summary: highRiseAllowed
        ? `Qualifying road ${widestRoadM}m & contiguous frontage ${roadFrontageM.toFixed(1)}m pass (≥10m road, ≥12m frontage; 6m fire lane from grade)`
        : highRiseBlockReason ?? 'Blocked',
      valueLabel: highRiseAllowed ? 'Permitted (≥23m)' : 'Blocked (<23m)',
      isBinding: !highRiseAllowed,
    },
    {
      code: 'BMA 2556 Cl. 16 TOD',
      title: `500m ${nearestBtsName} Exception`,
      summary: straddlesBts500m
        ? `Straddles 500m TOD line (${minDistanceToBtsM.toFixed(0)}–${maxDistanceToBtsM.toFixed(0)}m): closest edge ≤500m — verify certified BMA title survey before relying on TOD exemption`
        : withinBts500m
          ? `${Math.round(minDistanceToBtsM)}m to ${nearestBtsName} (≤500m): unlocks ≥10,000 m² commercial/office & >80-room hotel on narrower roads`
          : `${Math.round(minDistanceToBtsM)}m to ${nearestBtsName} (>500m): stricter road-width caps apply`,
      valueLabel: straddlesBts500m
        ? 'Straddles 500m'
        : withinBts500m
          ? 'Inside 500m'
          : 'Outside 500m',
      isBinding: !withinBts500m && gfaCapReason !== null,
    },
  ];

  return {
    zoneCode: 'ย.9',
    zoneName: 'High-Density Residential (สีน้ำตาล · Thonglor / Watthana)',
    plotAreaSqm,
    plotPerimeterM,
    roadFrontageM,
    nearestBtsName,
    distanceToBtsM,
    minDistanceToBtsM,
    maxDistanceToBtsM,
    withinBts500m,
    straddlesBts500m,
    cornerWiderRoadRuleActive,
    cornerSplayRequired,
    baseFar,
    farBonusPct,
    effectiveFar,
    farMaxGfaSqm,
    effectiveMaxGfaSqm,
    gfaCapReason,
    minOsrPctOfGfa,
    minOpenSpacePctOfPlot,
    maxGroundFootprintSqm,
    highRiseAllowed,
    highRiseBlockReason,
    extraLargeAllowed,
    extraLargeBlockReason,
    statutoryHeightCapM,
    standardFrontSetbackM,
    setbackTiers,
    parkingRuleText,
    advisories,
    citations,
  };
}
