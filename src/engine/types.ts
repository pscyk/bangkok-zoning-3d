export type LngLat = [number, number]; // [lng, lat]
export type Vec2 = [number, number];   // [xMeters, yMeters] in local ENU

export type BuildingTypeId =
  | 'condo'
  | 'commercial'
  | 'office'
  | 'hotel'
  | 'townhouse';

export type ParkingSystemType = 'conventional' | 'automated';

export interface BuildingTypeSpec {
  id: BuildingTypeId;
  label: string;
  thaiName: string;
  shortDesc: string;
  isResidential: boolean;
  /** Typical floor-to-floor height (m) for standard upper floors */
  floorHeight: number;
  /** Ground / lobby floor-to-floor height (m) */
  groundFloorHeight: number;
  /** MR No. 55 Clause 33 / MR No. 33 Clause 4 minimum open space % of plot */
  minOpenSpacePct: number;
  /** Net-to-gross efficiency ratio of habitable (non-parking) GFA */
  efficiencyRatio: number;
  /** Default typical unit / room area (m²) for unit/room estimation */
  avgUnitArea: number;
  /** Accent color for 3D concept rendering */
  accentHex: string;
}

export interface FarBonusOptions {
  /** Public park / open plaza accessible to public (+up to 10% FAR under BMA 2556 Cl. 30-34) */
  publicPlaza: boolean;
  /** Underground rainwater detention basin (+up to 10% FAR under BMA 2556 Cl. 30-34) */
  detentionPond: boolean;
}

export interface RoadFrontageEdge {
  edgeIndex: number;
  roadName: string;
  roadWidthM: number;
}

export interface PlotInput {
  id: string;
  name: string;
  subtitle: string;
  /** Outer ring of plot in [lng, lat], unclosed (N >= 3 vertices) */
  coordinates: LngLat[];
  /** Indices of edges (edge i connects vertex i -> (i+1)%N) that front a public road */
  roadEdgeIndices: number[];
  /** Per-edge road metadata for corner plots facing multiple roads of different widths */
  roadFrontages?: RoadFrontageEdge[];
  /** Primary public road right-of-way width in meters */
  roadWidthM: number;
  /** Detected or named primary public road this plot fronts */
  roadName?: string;
  /** Whether road edge & width are auto-detected from plot location (true by default) */
  roadAutoDetected?: boolean;
  /** Whether this plot was custom-drawn by the user */
  isCustom?: boolean;
  /** Building typology */
  buildingType: BuildingTypeId;
  /** Optional FAR bonuses (up to +20% total under BMA 2556) */
  farBonus: FarBonusOptions;
  /** Whether side/rear walls have windows/balconies (MR 55 Cl. 50: 2m/3m vs 0.5m solid wall) */
  hasSideOpenings: boolean;
  /** Target average unit/room size in m² (exposes BMA 2544 60m² parking cliff & ONEP 80-unit EIA cliff) */
  targetUnitAreaSqm?: number;
  /** Parking system assumption: conventional ramp (~30 m²/car) vs automated mechanical (~20 m²/car) */
  parkingSystem?: ParkingSystemType;
}

export interface LegalCitation {
  code: string;
  title: string;
  summary: string;
  valueLabel: string;
  isBinding?: boolean;
}

export interface SetbackTier {
  label: string;
  minHeightM: number;
  maxHeightM: number;
  frontSetbackM: number;
  sideRearSetbackM: number;
  citation: string;
}

export interface ZoningRulesResult {
  zoneCode: 'ย.9';
  zoneName: string;
  plotAreaSqm: number;
  plotPerimeterM: number;
  /** Max continuous single-road frontage on qualifying road (m) */
  roadFrontageM: number;
  /** Nearest BTS station name (Phrom Phong E5, Thong Lo E6, or Ekkamai E7) */
  nearestBtsName: string;
  /** Centroid distance to nearest BTS station (m) */
  distanceToBtsM: number;
  /** Closest plot boundary vertex distance to nearest BTS station (m) */
  minDistanceToBtsM: number;
  /** Farthest plot boundary vertex distance to nearest BTS station (m) */
  maxDistanceToBtsM: number;
  /** True if plot qualifies within 500m of nearest BTS station */
  withinBts500m: boolean;
  /** True if plot vertices straddle the 500m BTS TOD boundary */
  straddlesBts500m: boolean;
  /** True if this is a corner plot facing 2+ unequal roads where MR 55 Cl. 46 applies */
  cornerWiderRoadRuleActive: boolean;
  /** True if corner angle < 135° triggers MR 55 Cl. 5 4m diagonal corner splay */
  cornerSplayRequired: boolean;

  /** Base FAR (7.0) + bonus (up to 8.4) */
  baseFar: number;
  farBonusPct: number;
  effectiveFar: number;
  /** Max GFA from FAR alone */
  farMaxGfaSqm: number;
  /** Max GFA after applying Zone ย.9 road/BTS building-type caps & MR 33 caps */
  effectiveMaxGfaSqm: number;
  gfaCapReason: string | null;

  /** BMA 2556 OSR minimum (% of GFA) */
  minOsrPctOfGfa: number;
  /** MR 55 / MR 33 minimum uncovered open space (% of plot area) */
  minOpenSpacePctOfPlot: number;
  /** Max allowed ground footprint area (m²) from MR 55/33 open space */
  maxGroundFootprintSqm: number;

  /** Whether High-Rise (>=23m) is legally permitted */
  highRiseAllowed: boolean;
  highRiseBlockReason: string | null;
  /** Whether Extra-Large (>=10,000 sqm) is legally permitted */
  extraLargeAllowed: boolean;
  extraLargeBlockReason: string | null;

  /** Absolute statutory height cap (e.g. 22.9m if high-rise blocked, 15m for townhouse, or null) */
  statutoryHeightCapM: number | null;
  /** Road front setback for standard (<23m) buildings under MR 55 Cl. 41 / BMA 2544 Cl. 50 */
  standardFrontSetbackM: number;
  /** Setback tiers (0-9m, 9-23m, >=23m if allowed) */
  setbackTiers: SetbackTier[];
  /** Parking requirement summary under BMA Ordinance B.E. 2544 Cl. 84 */
  parkingRuleText: string;
  /** Advisory warnings for dealers & architects (private soi, blank wall parapet, straddling TOD, etc.) */
  advisories: string[];

  /** Human-readable statutory rule list with Thai citations */
  citations: LegalCitation[];
}

/** A simple polygon (outer ring in local meters, CCW) */
export type Ring2D = Vec2[];

/** A horizontal slice of the 3D legal envelope at elevation z */
export interface EnvelopeSlice {
  z: number;
  polygons: Ring2D[];
  areaSqm: number;
  tierIndex: number;
}

export interface SkyPlaneSegment {
  /** Edge start/end in local meters */
  p0: Vec2;
  p1: Vec2;
  /** Inward unit normal pointing into the plot from the road edge */
  inwardNormal: Vec2;
  /** Road width (m) */
  roadWidthM: number;
  /** Street name */
  roadName: string;
  /** Edge length / frontage (m) */
  frontageM: number;
  /** Whether this road's 2:1 plane governs under MR 55 Cl. 44–46 */
  isGoverningPlane: boolean;
  /** Max elevation to draw the inclined visual plane up to */
  maxZ: number;
}

export interface EnvelopeResult {
  origin: LngLat;
  plotLocal: Ring2D;
  /** Setback polygon at ground level (tier 0: <9m MR 55) */
  groundBuildable: Ring2D[];
  /** Setback polygon for mid tier (9-23m MR 55) */
  midBuildable: Ring2D[];
  /** Setback polygon for high-rise tier (>=23m MR 33 6m fire lane from z=0) */
  highRiseBuildable: Ring2D[];
  /** Ordered horizontal slices defining the 3D legal envelope */
  slices: EnvelopeSlice[];
  /** Optional low-rise (<23m) envelope slices when high-rise uses 6m-from-grade */
  lowRiseSlices: EnvelopeSlice[];
  /** Maximum height reached anywhere inside the legal envelope */
  maxEnvelopeHeightM: number;
  /** Approximate height at which FAR runs out (useful visual reference on tall envelopes) */
  farReferenceHeightM: number;
  /** Exact 3D volume (m³) of the legal building envelope */
  maxEnvelopeVolumeM3: number;
  /** Ground-level buildable footprint inside active setbacks (m²) */
  maxGroundEnvelopeAreaSqm: number;
  /** Approximate minimum inscribed structural width of high-rise buildable footprint (m) */
  highRiseMinWidthM: number;
  /** True if 6m fire lane collapses high-rise footprint below viable tower width (<10m) while low-rise still fits */
  highRiseFootprintCollapsed: boolean;
  /** Maximum theoretical GFA that fits geometrically inside the envelope (ignoring FAR) */
  geometricCapacityGfaSqm: number;
  /** Sky exposure plane & road corridor descriptors for 3D visual rendering */
  skyPlanes: SkyPlaneSegment[];
  /** Binding constraint identifier */
  bindingConstraint:
    | 'FAR'
    | 'SKY_PLANE'
    | 'HEIGHT_CAP'
    | 'SETBACK_COLLAPSE'
    | 'HIGH_RISE_FOOTPRINT_COLLAPSE'
    | 'GFA_CAP'
    | 'OSR';
}

export interface FloorPlate {
  floorNumber: number; // 1-indexed
  label: string;
  zBottom: number;
  zTop: number;
  height: number;
  polygons: Ring2D[];
  areaSqm: number;
  use:
    | 'podium'
    | 'tower'
    | 'amenity'
    | 'parking'
    | 'retail'
    | 'residential'
    | 'office'
    | 'hotel';
}

export type ComplianceStatus = 'pass' | 'fail' | 'verify';

export interface ComplianceCheckItem {
  id: string;
  rule: string;
  citation: string;
  required: string;
  actual: string;
  passed: boolean;
  /** Honest 3-state compliance outcome: 'pass' (verified in geometry/math), 'verify' (requires survey/BMA confirmation), or 'fail' */
  status?: ComplianceStatus;
  note?: string;
}

export type ConceptId = 'max-yield' | 'balanced-terrace' | 'boutique-plaza';

export interface ConceptDesign {
  id: ConceptId;
  name: string;
  tagline: string;
  strategy: string;
  floors: FloorPlate[];
  /** Total enclosed building control area (Habitable GFA + Structured Parking) — governs FAR & MR 33 10k/30k */
  totalGfaSqm: number;
  /** Habitable / non-parking gross floor area (Program Floors + Lobby/Amenity) */
  habitableGfaSqm: number;
  /** Gross floor area of saleable/leasable program floors (RES/RET/OFC/HTL) strictly matching floor schedule */
  programGrossSqm: number;
  /** Gross floor area of ground lobby & amenity deck floors (POD + AMN) strictly matching floor schedule */
  commonPodiumSqm: number;
  /** Actual structured podium parking area (m²) strictly matching P1..Pk floors in floor schedule */
  parkingAreaSqm: number;
  /** Statutory parking area demand (requiredParkingSpaces × sqmPerCar) for gap/surface checking */
  parkingDemandSqm: number;
  /** Number of discrete podium parking floors tagged in the floor schedule */
  parkingFloorsEst: number;
  /** Realistic Net Saleable / Net Leasable Area (programGrossSqm × efficiencyRatio — guaranteed ≤ programGrossSqm) */
  netSaleableSqm: number;
  /** Realistic NSA as % of total GFA (typically 52–62% for Bangkok condos!) */
  nsaRatioOfTotalGfaPct: number;
  achievedFar: number;
  /** % of allowed FAR left unused ("Stranded FAR") due to height/slope/GFA caps */
  strandedFarPct: number;
  /** Projected ground footprint (exact Clipper.Union across all floors) */
  groundFootprintSqm: number;
  groundCoveragePct: number;
  openSpaceSqm: number;
  openSpacePctOfPlot: number;
  osrPctOfGfa: number;
  totalHeightM: number;
  floorCount: number;
  estimatedUnits: number;
  requiredParkingSpaces: number;
  isHighRise: boolean;
  isExtraLarge: boolean;
  /** ONEP EIA Trigger: >=80 units/rooms OR >=4,000 m² (Condo/Hotel), or >=10,000 m² (Comm/Office) */
  eiaRequired: boolean;
  eiaReason: string;
  /** Floor-to-floor breakdown text for architects */
  floorHeightsSummary: string;
  /** Whether all structural plates meet minimum buildable width */
  plateViable: boolean;
  plateViabilityNote: string | null;
  /** True if this concept achieves the highest Total GFA among generated concepts */
  isHighestYield?: boolean;
  checks: ComplianceCheckItem[];
  allPassed: boolean;
}
