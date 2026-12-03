import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { ensureCCW, offsetPolygons } from '../engine/polygon';
import type {
  BuildingTypeSpec,
  ConceptDesign,
  EnvelopeResult,
  Ring2D,
} from '../engine/types';

export interface SceneLayerVisibility {
  showEnvelope: boolean;
  showSkyPlane: boolean;
  showConcept: boolean;
  showSetbackLines: boolean;
}

const DESIGN_FACADE_HEX: Record<ConceptDesign['id'], string> = {
  'max-yield': '#3b82f6',
  'balanced-terrace': '#ea580c',
  'boutique-plaza': '#6366f1',
};

// ============================================================================
// Module-level Shared Material Cache (NEVER disposed during scene rebuilds!)
// ============================================================================

const ENV_PLAN_BORDER_MAT = new THREE.LineBasicMaterial({
  color: '#059669',
  transparent: true,
  opacity: 0.95,
});

const ENV_PLAN_FILL_MAT = new THREE.MeshBasicMaterial({
  color: '#10b981',
  transparent: true,
  opacity: 0.08,
  side: THREE.DoubleSide,
  depthWrite: false,
});

const ENV_WALL_MAT_FULL = new THREE.MeshBasicMaterial({
  color: '#10b981',
  transparent: true,
  opacity: 0.13,
  side: THREE.DoubleSide,
  depthWrite: false,
});

const ENV_WALL_MAT_DIM = new THREE.MeshBasicMaterial({
  color: '#10b981',
  transparent: true,
  opacity: 0.07,
  side: THREE.DoubleSide,
  depthWrite: false,
});

const ENV_TOPCAP_MAT_FULL = new THREE.MeshBasicMaterial({
  color: '#059669',
  transparent: true,
  opacity: 0.18,
  side: THREE.DoubleSide,
  depthWrite: false,
});

const ENV_TOPCAP_MAT_DIM = new THREE.MeshBasicMaterial({
  color: '#059669',
  transparent: true,
  opacity: 0.08,
  side: THREE.DoubleSide,
  depthWrite: false,
});

const ENV_WIRE_MAT_FULL = new THREE.LineBasicMaterial({
  color: '#059669',
  transparent: true,
  opacity: 0.85,
});

const ENV_WIRE_MAT_DIM = new THREE.LineBasicMaterial({
  color: '#059669',
  transparent: true,
  opacity: 0.74,
});

const ENV_ACCENT_LINE_MAT = new THREE.LineBasicMaterial({
  vertexColors: true,
  transparent: true,
  opacity: 0.94,
});

const COLOR_HIGHRISE_LINE = new THREE.Color('#0d9488');
const COLOR_FAR_REF_LINE = new THREE.Color('#7c3aed');

const SKY_PLANE_MAT = new THREE.MeshBasicMaterial({
  color: '#f59e0b',
  transparent: true,
  opacity: 0.14,
  side: THREE.DoubleSide,
  depthWrite: false,
});

const SKY_EDGE_MAT = new THREE.LineBasicMaterial({
  color: '#d97706',
  transparent: true,
  opacity: 0.85,
});

const SITE_PLOT_MAT = new THREE.MeshBasicMaterial({
  color: '#bbf7d0',
  transparent: true,
  opacity: 0.72,
  side: THREE.DoubleSide,
  depthWrite: false,
});

const SITE_BUILDABLE_MAT = new THREE.MeshBasicMaterial({
  color: '#f1f5f9',
  transparent: true,
  opacity: 0.86,
  side: THREE.DoubleSide,
  depthWrite: false,
});

const SITE_OUTLINE_MAT = new THREE.LineBasicMaterial({
  color: '#0f172a',
});

const CONCEPT_MASSING_MAT = new THREE.MeshLambertMaterial({
  vertexColors: true,
  side: THREE.DoubleSide,
});

const COLOR_PARKING = new THREE.Color('#64748b');
const COLOR_PODIUM = new THREE.Color('#334155');
const COLOR_AMENITY = new THREE.Color('#16a34a');
const COLOR_SLAB = new THREE.Color('#f8fafc');
const COLOR_ROOF_TERRACE = new THREE.Color('#ffffff');

const CONCEPT_EDGE_LINE_MAT = new THREE.LineBasicMaterial({
  color: '#0f172a',
  transparent: true,
  opacity: 0.35,
});

const CONCEPT_LOUVER_LINE_MAT = new THREE.LineBasicMaterial({
  color: '#334155',
  transparent: true,
  opacity: 0.45,
});

const CONCEPT_FOOTPRINT_RIBBON_MAT = new THREE.MeshBasicMaterial({
  color: '#1e3a8a',
  side: THREE.DoubleSide,
});

const CONCEPT_FOOTPRINT_LINE_MAT = new THREE.LineBasicMaterial({
  color: '#1d4ed8',
});

interface DesignMaterialSet {
  facadeColor: THREE.Color;
  planFillMat: THREE.MeshBasicMaterial;
  planRibbonMat: THREE.MeshBasicMaterial;
  planLineMat: THREE.LineBasicMaterial;
}

const DESIGN_MAT_CACHE = new Map<string, DesignMaterialSet>();

function getDesignMaterials(hex: string): DesignMaterialSet {
  let entry = DESIGN_MAT_CACHE.get(hex);
  if (entry) return entry;

  const baseColor = new THREE.Color(hex);
  entry = {
    facadeColor: baseColor,
    planFillMat: new THREE.MeshBasicMaterial({
      color: baseColor,
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
    planRibbonMat: new THREE.MeshBasicMaterial({
      color: baseColor.clone().multiplyScalar(0.55),
      side: THREE.DoubleSide,
    }),
    planLineMat: new THREE.LineBasicMaterial({
      color: baseColor.clone().multiplyScalar(0.45),
    }),
  };
  DESIGN_MAT_CACHE.set(hex, entry);
  return entry;
}

function stampVertexColor(
  geom: THREE.BufferGeometry,
  color: THREE.Color
): THREE.BufferGeometry {
  const posAttr = geom.getAttribute('position');
  const count = posAttr.count;
  const colors = new Float32Array(count * 3);
  const r = color.r;
  const g = color.g;
  const b = color.b;
  for (let i = 0; i < count; i++) {
    const o = i * 3;
    colors[o] = r;
    colors[o + 1] = g;
    colors[o + 2] = b;
  }
  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geom;
}

function pushColoredRingSegments(
  positions: number[],
  colors: number[],
  ring: Ring2D,
  z: number,
  color: THREE.Color
): void {
  const n = ring.length;
  if (n < 2) return;
  const r = color.r;
  const g = color.g;
  const b = color.b;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const bPt = ring[(i + 1) % n];
    positions.push(a[0], a[1], z, bPt[0], bPt[1], z);
    colors.push(r, g, b, r, g, b);
  }
}

// ============================================================================
// Geometry Merging & LineSegments Helpers
// ============================================================================

function normalizeForMerge(geom: THREE.BufferGeometry): THREE.BufferGeometry {
  let g = geom;
  if (g.index !== null) {
    const nonIndexed = g.toNonIndexed();
    g.dispose();
    g = nonIndexed;
  }
  if (g.hasAttribute('uv')) {
    g.deleteAttribute('uv');
  }
  if (!g.hasAttribute('normal')) {
    g.computeVertexNormals();
  }
  return g;
}

function mergeAndCreateMesh(
  geoms: THREE.BufferGeometry[],
  material: THREE.Material
): THREE.Mesh | null {
  if (geoms.length === 0) return null;
  if (geoms.length === 1) {
    return new THREE.Mesh(geoms[0], material);
  }
  const normalized = geoms.map(normalizeForMerge);
  const merged = mergeGeometries(normalized, false);
  for (let i = 0; i < normalized.length; i++) {
    normalized[i].dispose();
  }
  if (!merged) return null;
  return new THREE.Mesh(merged, material);
}

function pushRingSegments(
  positions: number[],
  ring: Ring2D,
  z: number
): void {
  const n = ring.length;
  if (n < 2) return;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    positions.push(a[0], a[1], z, b[0], b[1], z);
  }
}

function createLineSegments(
  positions: number[],
  material: THREE.LineBasicMaterial
): THREE.LineSegments | null {
  if (positions.length === 0) return null;
  const geom = new THREE.BufferGeometry();
  geom.setAttribute(
    'position',
    new THREE.Float32BufferAttribute(positions, 3)
  );
  return new THREE.LineSegments(geom, material);
}

/**
 * Convert a CCW ENU ring ([xEast, yNorth]) into a THREE.Shape in right-handed
 * local ENU coordinates (+X = East, +Y = North, +Z = Up).
 */
function ringToThreeShape(ring: Ring2D): THREE.Shape {
  const shape = new THREE.Shape();
  if (ring.length < 3) return shape;
  shape.moveTo(ring[0][0], ring[0][1]);
  for (let i = 1; i < ring.length; i++) {
    shape.lineTo(ring[i][0], ring[i][1]);
  }
  shape.closePath();
  return shape;
}

/**
 * Append an OUTER-WALLS-ONLY vertical quad strip for a CCW ENU ring from z0 to z1
 * directly into a flat Float32 triangle-position list.
 */
function pushPerimeterWallPositions(
  positions: number[],
  ring: Ring2D,
  z0: number,
  z1: number
): void {
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    const ax = a[0],
      ay = a[1];
    const bx = b[0],
      by = b[1];
    positions.push(
      ax, ay, z0,
      bx, by, z0,
      bx, by, z1,
      ax, ay, z0,
      bx, by, z1,
      ax, ay, z1
    );
  }
}

/**
 * Build a crisp horizontal perimeter ribbon strictly outside a CCW ENU ring at elevation z.
 * Ensures multi-pixel Retina visibility without z-fighting Floor 1 walls.
 */
function buildOutwardFootprintRibbonGeometry(
  ring: Ring2D,
  innerGapM: number,
  outerOffsetM: number,
  z: number
): THREE.BufferGeometry {
  const ccw = ensureCCW(ring);
  const n = ccw.length;
  const edgeNormals: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const a = ccw[i];
    const b = ccw[(i + 1) % n];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy) || 1;
    // Right-hand normal of CCW edge points outward
    edgeNormals.push([dy / len, -dx / len]);
  }

  const innerPts: [number, number][] = [];
  const outerPts: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const nPrev = edgeNormals[(i - 1 + n) % n];
    const nCurr = edgeNormals[i];
    let mx = nPrev[0] + nCurr[0];
    let my = nPrev[1] + nCurr[1];
    const mLen = Math.hypot(mx, my);
    if (mLen < 1e-4) {
      mx = nCurr[0];
      my = nCurr[1];
    } else {
      mx /= mLen;
      my /= mLen;
    }
    const dot = Math.max(0.45, mx * nCurr[0] + my * nCurr[1]);
    const scale = Math.min(2.0, 1 / dot);
    innerPts.push([
      ccw[i][0] + mx * innerGapM * scale,
      ccw[i][1] + my * innerGapM * scale,
    ]);
    outerPts.push([
      ccw[i][0] + mx * outerOffsetM * scale,
      ccw[i][1] + my * outerOffsetM * scale,
    ]);
  }

  const positions: number[] = [];
  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    const i0 = innerPts[i];
    const i1 = innerPts[next];
    const o0 = outerPts[i];
    const o1 = outerPts[next];
    positions.push(
      i0[0], i0[1], z,
      o0[0], o0[1], z,
      o1[0], o1[1], z,
      i0[0], i0[1], z,
      o1[0], o1[1], z,
      i1[0], i1[1], z
    );
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.computeVertexNormals();
  return geom;
}

/**
 * Build a clean, non-occluding 3D Legal Envelope:
 * - Outer perimeter walls ONLY (merged into 1 Mesh)
 * - Single translucent top cap (merged into 1 Mesh)
 * - Distinct statutory tier contours merged into LineSegments per material
 */
function buildEnvelopeGroup(
  envelope: EnvelopeResult,
  concept: ConceptDesign | null,
  dimForConcept: boolean,
  planMode = false
): THREE.Group {
  const group = new THREE.Group();
  const useLowRiseEnvelope = Boolean(
    dimForConcept &&
      concept &&
      !concept.isHighRise &&
      !concept.isExtraLarge &&
      envelope.lowRiseSlices &&
      envelope.lowRiseSlices.length >= 2
  );
  const slices = useLowRiseEnvelope ? envelope.lowRiseSlices : envelope.slices;
  if (slices.length < 2) return group;

  // Zero-parallax Plan Mode: crisp flat ground-plane envelope outline only.
  if (planMode) {
    const fillGeoms: THREE.BufferGeometry[] = [];
    const borderPositions: number[] = [];
    for (const poly of slices[0].polygons) {
      const fillGeom = new THREE.ShapeGeometry(ringToThreeShape(poly));
      fillGeom.translate(0, 0, 0.26);
      fillGeoms.push(fillGeom);
      pushRingSegments(borderPositions, poly, 0.26);
    }
    const fillMesh = mergeAndCreateMesh(fillGeoms, ENV_PLAN_FILL_MAT);
    if (fillMesh) group.add(fillMesh);
    const borderSegs = createLineSegments(borderPositions, ENV_PLAN_BORDER_MAT);
    if (borderSegs) group.add(borderSegs);
    return group;
  }

  const wallMat = dimForConcept ? ENV_WALL_MAT_DIM : ENV_WALL_MAT_FULL;
  const topCapMat = dimForConcept ? ENV_TOPCAP_MAT_DIM : ENV_TOPCAP_MAT_FULL;
  const wireMat = dimForConcept ? ENV_WIRE_MAT_DIM : ENV_WIRE_MAT_FULL;

  const wallPositions: number[] = [];
  const wirePositions: number[] = [];
  const accentPositions: number[] = [];
  const accentColors: number[] = [];
  const topCapGeoms: THREE.BufferGeometry[] = [];

  for (let i = 0; i < slices.length - 1; i++) {
    const sLow = slices[i];
    const sHigh = slices[i + 1];
    const dz = sHigh.z - sLow.z;
    if (dz < 0.05) continue;

    for (const poly of sHigh.polygons) {
      pushPerimeterWallPositions(wallPositions, poly, sLow.z, sHigh.z);
    }

    // Sparse vertical corner silhouette ribs where consecutive slices share vertex counts
    const lowPolys = sLow.polygons;
    const highPolys = sHigh.polygons;
    const pairCount = Math.min(lowPolys.length, highPolys.length);
    for (let p = 0; p < pairCount; p++) {
      const low = lowPolys[p];
      const high = highPolys[p];
      if (!low || !high || low.length !== high.length || low.length > 24) {
        continue;
      }
      for (let v = 0; v < low.length; v++) {
        wirePositions.push(
          low[v][0],
          low[v][1],
          sLow.z,
          high[v][0],
          high[v][1],
          sHigh.z
        );
      }
    }

    const is9m = Math.abs(sHigh.z - 9.0) < 0.12;
    const is23m =
      Math.abs(sHigh.z - 22.9) < 0.25 || Math.abs(sHigh.z - 23.0) < 0.15;
    const isTop = i === slices.length - 2;

    if (is9m || is23m || isTop) {
      for (const poly of sHigh.polygons) {
        if (is23m) {
          pushColoredRingSegments(
            accentPositions,
            accentColors,
            poly,
            sHigh.z,
            COLOR_HIGHRISE_LINE
          );
        } else {
          pushRingSegments(wirePositions, poly, sHigh.z);
        }
      }
    }
  }

  if (wallPositions.length > 0) {
    const wallGeom = new THREE.BufferGeometry();
    wallGeom.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(wallPositions, 3)
    );
    wallGeom.computeVertexNormals();
    group.add(new THREE.Mesh(wallGeom, wallMat));
  }

  // Single top cap on the highest slice
  const topSlice = slices[slices.length - 1];
  for (const poly of topSlice.polygons) {
    const capGeom = new THREE.ShapeGeometry(ringToThreeShape(poly));
    capGeom.translate(0, 0, topSlice.z);
    topCapGeoms.push(capGeom);
  }
  const topCapMesh = mergeAndCreateMesh(topCapGeoms, topCapMat);
  if (topCapMesh) group.add(topCapMesh);

  // FAR-equivalent ceiling ring when geometric envelope is taller than FAR allows
  if (
    !useLowRiseEnvelope &&
    envelope.farReferenceHeightM > 1 &&
    envelope.farReferenceHeightM < topSlice.z - 4
  ) {
    let nearest = slices[0];
    let bestDiff = Infinity;
    for (const s of slices) {
      const d = Math.abs(s.z - envelope.farReferenceHeightM);
      if (d < bestDiff) {
        bestDiff = d;
        nearest = s;
      }
    }
    for (const poly of nearest.polygons) {
      pushColoredRingSegments(
        accentPositions,
        accentColors,
        poly,
        envelope.farReferenceHeightM,
        COLOR_FAR_REF_LINE
      );
    }
  }

  // Ground buildable outline
  for (const poly of slices[0].polygons) {
    pushRingSegments(wirePositions, poly, 0.24);
  }

  const wireSegs = createLineSegments(wirePositions, wireMat);
  if (wireSegs) group.add(wireSegs);

  if (accentPositions.length > 0) {
    const accentGeom = new THREE.BufferGeometry();
    accentGeom.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(accentPositions, 3)
    );
    accentGeom.setAttribute(
      'color',
      new THREE.Float32BufferAttribute(accentColors, 3)
    );
    group.add(new THREE.LineSegments(accentGeom, ENV_ACCENT_LINE_MAT));
  }

  return group;
}

/**
 * Build the MR No. 55 Clause 44 2:1 Sky-Exposure Plane visual (63.43 deg inclined plane
 * rising from the opposite edge of EACH facing public road) in right-handed ENU space.
 */
function buildSkyPlaneGroup(envelope: EnvelopeResult): THREE.Group {
  const group = new THREE.Group();
  const planePositions: number[] = [];
  const edgePositions: number[] = [];

  for (const sp of envelope.skyPlanes) {
    const [nx, ny] = sp.inwardNormal;
    const dx = sp.p1[0] - sp.p0[0];
    const dy = sp.p1[1] - sp.p0[1];
    const len = Math.hypot(dx, dy) || 1;
    const tx = (dx / len) * 5;
    const ty = (dy / len) * 5;

    const a0x = sp.p0[0] - tx;
    const a0y = sp.p0[1] - ty;
    const a1x = sp.p1[0] + tx;
    const a1y = sp.p1[1] + ty;

    const opp0x = a0x - nx * sp.roadWidthM;
    const opp0y = a0y - ny * sp.roadWidthM;
    const opp0z = 0.16;

    const opp1x = a1x - nx * sp.roadWidthM;
    const opp1y = a1y - ny * sp.roadWidthM;
    const opp1z = 0.16;

    const horizDist = sp.maxZ * 0.5;
    const top0x = a0x + nx * (horizDist - sp.roadWidthM);
    const top0y = a0y + ny * (horizDist - sp.roadWidthM);
    const top0z = sp.maxZ;

    const top1x = a1x + nx * (horizDist - sp.roadWidthM);
    const top1y = a1y + ny * (horizDist - sp.roadWidthM);
    const top1z = sp.maxZ;

    planePositions.push(
      opp0x, opp0y, opp0z,
      opp1x, opp1y, opp1z,
      top1x, top1y, top1z,
      opp0x, opp0y, opp0z,
      top1x, top1y, top1z,
      top0x, top0y, top0z
    );

    edgePositions.push(
      opp0x, opp0y, opp0z, opp1x, opp1y, opp1z,
      opp1x, opp1y, opp1z, top1x, top1y, top1z,
      top1x, top1y, top1z, top0x, top0y, top0z,
      top0x, top0y, top0z, opp0x, opp0y, opp0z
    );
  }

  if (planePositions.length > 0) {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(planePositions, 3)
    );
    geom.computeVertexNormals();
    group.add(new THREE.Mesh(geom, SKY_PLANE_MAT));
  }

  const edgeSegs = createLineSegments(edgePositions, SKY_EDGE_MAT);
  if (edgeSegs) group.add(edgeSegs);

  return group;
}

/**
 * Build ground-level site pad and unbuilt open-space/setback margin.
 * The 6m high-rise fire lane is rendered separately as crisp MapLibre GeoJSON vector layers.
 */
function buildSitePadGroup(envelope: EnvelopeResult): THREE.Group {
  const group = new THREE.Group();

  // Plot boundary surface pad (soft landscaped open-space green)
  const plotShape = ringToThreeShape(envelope.plotLocal);
  const plotGeom = new THREE.ShapeGeometry(plotShape);
  plotGeom.translate(0, 0, 0.12);
  group.add(new THREE.Mesh(plotGeom, SITE_PLOT_MAT));

  // Buildable ground footprint pad inside setbacks (merged into 1 Mesh)
  const buildableGeoms: THREE.BufferGeometry[] = [];
  for (const poly of envelope.groundBuildable) {
    const bGeom = new THREE.ShapeGeometry(ringToThreeShape(poly));
    bGeom.translate(0, 0, 0.18);
    buildableGeoms.push(bGeom);
  }
  const buildableMesh = mergeAndCreateMesh(buildableGeoms, SITE_BUILDABLE_MAT);
  if (buildableMesh) group.add(buildableMesh);

  // Plot outer boundary line
  const outlinePositions: number[] = [];
  pushRingSegments(outlinePositions, envelope.plotLocal, 0.22);
  const outlineSegs = createLineSegments(outlinePositions, SITE_OUTLINE_MAT);
  if (outlineSegs) group.add(outlineSegs);

  return group;
}

/**
 * Build architectural floor-by-floor 3D massing for the selected Concept Design.
 * Merges all floor geometries sharing a material into a single Mesh / LineSegments per material.
 */
function buildConceptGroup(
  concept: ConceptDesign,
  spec: BuildingTypeSpec,
  planMode = false
): THREE.Group {
  const group = new THREE.Group();
  if (concept.floors.length === 0) return group;

  const hex = DESIGN_FACADE_HEX[concept.id] ?? spec.accentHex;
  const designMats = getDesignMaterials(hex);

  // Zero-parallax Plan Mode: flat 2D ground-plane footprint fill + crisp outline.
  if (planMode) {
    const fillGeoms: THREE.BufferGeometry[] = [];
    const ribbonGeoms: THREE.BufferGeometry[] = [];
    const linePositions: number[] = [];

    for (const poly of concept.floors[0].polygons) {
      const fillGeom = new THREE.ShapeGeometry(ringToThreeShape(ensureCCW(poly)));
      fillGeom.translate(0, 0, 0.32);
      fillGeoms.push(fillGeom);

      ribbonGeoms.push(
        buildOutwardFootprintRibbonGeometry(poly, 0.02, 0.3, 0.35)
      );
      pushRingSegments(linePositions, poly, 0.35);
    }

    const fillMesh = mergeAndCreateMesh(fillGeoms, designMats.planFillMat);
    if (fillMesh) group.add(fillMesh);
    const ribbonMesh = mergeAndCreateMesh(ribbonGeoms, designMats.planRibbonMat);
    if (ribbonMesh) group.add(ribbonMesh);
    const lineSegs = createLineSegments(linePositions, designMats.planLineMat);
    if (lineSegs) group.add(lineSegs);
    return group;
  }

  const massingGeoms: THREE.BufferGeometry[] = [];
  const footprintRibbonGeoms: THREE.BufferGeometry[] = [];

  const footprintLinePositions: number[] = [];
  const edgeLinePositions: number[] = [];
  const louverLinePositions: number[] = [];

  // Ground-plane (z = 0.30m) true building footprint outline around floors[0]
  for (const poly of concept.floors[0].polygons) {
    footprintRibbonGeoms.push(
      buildOutwardFootprintRibbonGeometry(poly, 0.02, 0.28, 0.3)
    );
    pushRingSegments(footprintLinePositions, poly, 0.31);
  }

  const PARAPET_RIM_H = 0.14;
  const slabThickness = 0.36;

  for (let i = 0; i < concept.floors.length; i++) {
    const floor = concept.floors[i];
    const isTopFloor = i === concept.floors.length - 1;
    const glazingHeight = Math.max(0.4, floor.height - slabThickness);

    const floorColor =
      floor.use === 'parking'
        ? COLOR_PARKING
        : floor.use === 'podium'
          ? COLOR_PODIUM
          : floor.use === 'amenity'
            ? COLOR_AMENITY
            : designMats.facadeColor;

    for (const poly of floor.polygons) {
      const ccwPoly = ensureCCW(poly);
      const shape = ringToThreeShape(ccwPoly);

      // Glazed / facade floor volume
      const bodyGeom = new THREE.ExtrudeGeometry(shape, {
        depth: glazingHeight,
        bevelEnabled: false,
        curveSegments: 1,
      });
      bodyGeom.translate(0, 0, floor.zBottom);
      massingGeoms.push(stampVertexColor(bodyGeom, floorColor));

      // Louver accent line on structured parking podium floors
      if (floor.use === 'parking') {
        pushRingSegments(
          louverLinePositions,
          ccwPoly,
          floor.zBottom + glazingHeight * 0.5
        );
      }

      // Crisp horizontal concrete floor slab cap (bright white terrace on top floor).
      const slabDepth = isTopFloor
        ? Math.max(0.05, slabThickness - PARAPET_RIM_H)
        : slabThickness;
      const slabGeom = new THREE.ExtrudeGeometry(shape, {
        depth: slabDepth,
        bevelEnabled: false,
        curveSegments: 1,
      });
      slabGeom.translate(0, 0, floor.zBottom + glazingHeight);
      massingGeoms.push(
        stampVertexColor(slabGeom, isTopFloor ? COLOR_ROOF_TERRACE : COLOR_SLAB)
      );

      // Architectural floor line (exactly at floor.zTop — never above)
      pushRingSegments(edgeLinePositions, ccwPoly, floor.zTop);

      // Colored roof-parapet accent rim on the top floor
      if (isTopFloor) {
        const rimBase = floor.zTop - PARAPET_RIM_H;
        let innerCutouts = offsetPolygons([ccwPoly], -1.05);
        if (innerCutouts.length === 0) {
          innerCutouts = offsetPolygons([ccwPoly], -0.5);
        }

        if (innerCutouts.length > 0) {
          const parapetShape = ringToThreeShape(ccwPoly);
          for (const hole of innerCutouts) {
            parapetShape.holes.push(ringToThreeShape(ensureCCW(hole)));
          }
          const parapetGeom = new THREE.ExtrudeGeometry(parapetShape, {
            depth: PARAPET_RIM_H,
            bevelEnabled: false,
            curveSegments: 1,
          });
          parapetGeom.translate(0, 0, rimBase);
          massingGeoms.push(stampVertexColor(parapetGeom, designMats.facadeColor));
        } else {
          const capRimGeom = new THREE.ExtrudeGeometry(shape, {
            depth: PARAPET_RIM_H,
            bevelEnabled: false,
            curveSegments: 1,
          });
          capRimGeom.translate(0, 0, rimBase);
          massingGeoms.push(stampVertexColor(capRimGeom, designMats.facadeColor));
        }
      }
    }
  }

  const footprintRibbonMesh = mergeAndCreateMesh(
    footprintRibbonGeoms,
    CONCEPT_FOOTPRINT_RIBBON_MAT
  );
  if (footprintRibbonMesh) group.add(footprintRibbonMesh);

  const massingMesh = mergeAndCreateMesh(massingGeoms, CONCEPT_MASSING_MAT);
  if (massingMesh) group.add(massingMesh);

  const lineGroups: Array<THREE.LineSegments | null> = [
    createLineSegments(footprintLinePositions, CONCEPT_FOOTPRINT_LINE_MAT),
    createLineSegments(louverLinePositions, CONCEPT_LOUVER_LINE_MAT),
    createLineSegments(edgeLinePositions, CONCEPT_EDGE_LINE_MAT),
  ];
  for (const l of lineGroups) {
    if (l) group.add(l);
  }

  return group;
}

function clearGroup(root: THREE.Group): void {
  while (root.children.length > 0) {
    const child = root.children[0];
    root.remove(child);
    child.traverse((obj) => {
      const anyObj = obj as {
        isMesh?: boolean;
        isLine?: boolean;
        geometry?: THREE.BufferGeometry;
      };
      if ((anyObj.isMesh || anyObj.isLine) && anyObj.geometry) {
        anyObj.geometry.dispose();
      }
      // Shared module-level materials are intentionally cached and NEVER disposed here.
    });
  }
}

/**
 * Populate the ground site-pad group separately so MapLibre can layer
 * crisp 6m high-rise fire-lane vector layers cleanly on top of the pad.
 */
export function populateSitePadScene(
  root: THREE.Group,
  envelope: EnvelopeResult,
  showSetbackLines: boolean
): void {
  clearGroup(root);
  if (showSetbackLines) {
    root.add(buildSitePadGroup(envelope));
  }
}

/**
 * Populate the 3D concept massing, legal envelope, and sky-exposure planes
 * (rendered above ground vector overlays).
 */
export function populateThreeStructuresScene(
  root: THREE.Group,
  envelope: EnvelopeResult,
  concept: ConceptDesign | null,
  spec: BuildingTypeSpec,
  visibility: SceneLayerVisibility,
  planMode = false
): void {
  clearGroup(root);
  const showingConcept = Boolean(visibility.showConcept && concept);

  if (showingConcept && concept) {
    root.add(buildConceptGroup(concept, spec, planMode));
  }
  if (visibility.showEnvelope) {
    root.add(
      buildEnvelopeGroup(
        envelope,
        showingConcept ? concept : null,
        showingConcept,
        planMode
      )
    );
  }
  // The 2:1 inclined sky plane is a vertical-section feature and reads as
  // perspective confusion in flat top plan view — skip it in Plan Mode.
  if (visibility.showSkyPlane && !planMode) {
    root.add(buildSkyPlaneGroup(envelope));
  }
}

/**
 * Rebuild the entire Three.js scene content into a single root group.
 */
export function populateThreeScene(
  root: THREE.Group,
  envelope: EnvelopeResult,
  concept: ConceptDesign | null,
  spec: BuildingTypeSpec,
  visibility: SceneLayerVisibility,
  planMode = false
): void {
  clearGroup(root);

  const showingConcept = Boolean(visibility.showConcept && concept);

  if (visibility.showSetbackLines) {
    root.add(buildSitePadGroup(envelope));
  }
  if (showingConcept && concept) {
    root.add(buildConceptGroup(concept, spec, planMode));
  }
  if (visibility.showEnvelope) {
    root.add(
      buildEnvelopeGroup(
        envelope,
        showingConcept ? concept : null,
        showingConcept,
        planMode
      )
    );
  }
  if (visibility.showSkyPlane && !planMode) {
    root.add(buildSkyPlaneGroup(envelope));
  }
}
