import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Clipper, FillRule, Path64, Paths64, Point64 } from 'clipper2-js';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import {
  Camera,
  DirectionalLight,
  Group,
  HemisphereLight,
  Matrix4,
  Scene,
  Vector3,
  WebGLRenderer,
} from 'three';
import { ensureCCW, polygonCentroid } from '../engine/polygon';
import {
  BTS_STATIONS,
  createGeoCircle,
  lngLatToLocal,
  localToLngLat,
  ringLngLatToLocal,
} from '../engine/projection';
import { BUILDING_TYPES } from '../engine/regulations';
import type {
  ConceptDesign,
  ConceptId,
  EnvelopeResult,
  LngLat,
  PlotInput,
  Ring2D,
  Vec2,
} from '../engine/types';
import {
  extractSurvivingNeighborBuildings,
  type RawBuildingFeature,
} from './siteBuildingFilter';
import {
  populateSitePadScene,
  populateThreeStructuresScene,
  type SceneLayerVisibility,
} from './threeEnvelope';

export type InteractionMode = 'orbit' | 'edit' | 'draw' | 'pick-road';
export type ViewportDisplayMode = 'envelope-only' | ConceptId;

interface BangkokMap3DProps {
  onUnavailable: () => void;
  plot: PlotInput;
  envelope: EnvelopeResult;
  concepts: ConceptDesign[];
  activeConcept: ConceptDesign | null;
  viewportDisplay: ViewportDisplayMode;
  visibility: SceneLayerVisibility;
  clearExistingBuildings?: boolean;
  selfIntersecting?: boolean;
  mode: InteractionMode;
  flyToSignal: number;
  layoutKey?: string;
  onSelectViewportDisplay: (mode: ViewportDisplayMode) => void;
  onChangeMode: (mode: InteractionMode) => void;
  onCommitHistorySnapshot: () => void;
  onUpdateCoordinates: (coords: LngLat[]) => void;
  onInsertVertex: (afterIndex: number, coord: LngLat) => void;
  onDeleteVertex: (index: number) => void;
  onTranslatePlot: (dLng: number, dLat: number) => void;
  onToggleRoadEdge: (edgeIndex: number) => void;
  onFinishDraw: (coords: LngLat[]) => void;
}

const OPENFREEMAP_STYLE = 'https://tiles.openfreemap.org/styles/positron';
const DEFAULT_VERTICAL_FOV = 36.87;
const TOP_VIEW_VERTICAL_FOV = 10;
const CLIPPER_SCALE = 1000; // 1 mm precision

// Pre-allocated scratch math objects for zero-GC WebGL render loop
const SCRATCH_MODEL_MATRIX = new Matrix4();
const SCRATCH_PROJ_MATRIX = new Matrix4();
const SCRATCH_SCALE_VEC = new Vector3();

const DESIGN_SWATCH_COLORS: Record<ConceptId, { bg: string; border: string }> = {
  'max-yield': { bg: '#3b82f6', border: '#1d4ed8' },
  'balanced-terrace': { bg: '#ea580c', border: '#c2410c' },
  'boutique-plaza': { bg: '#6366f1', border: '#4338ca' },
};

function toPositivePath64(ring: Ring2D): Path64 {
  const p = new Path64();
  for (const [x, y] of ring) {
    p.push(
      new Point64(Math.round(x * CLIPPER_SCALE), Math.round(y * CLIPPER_SCALE))
    );
  }
  return Clipper.isPositive(p) ? p : Clipper.reversePath(p);
}

function buildCapsulePath64(
  a: Vec2,
  b: Vec2,
  radiusM: number,
  steps = 6
): Path64 {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  const pts: Vec2[] = [];

  if (len < 1e-6) {
    for (let i = 0; i < steps * 2; i++) {
      const ang = (Math.PI * 2 * i) / (steps * 2);
      pts.push([
        a[0] + radiusM * Math.cos(ang),
        a[1] + radiusM * Math.sin(ang),
      ]);
    }
    return toPositivePath64(pts);
  }

  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;
  const startA = Math.atan2(ny, nx);
  const startB = Math.atan2(-ny, -nx);

  for (let i = 0; i <= steps; i++) {
    const ang = startA + (Math.PI * i) / steps;
    pts.push([a[0] + radiusM * Math.cos(ang), a[1] + radiusM * Math.sin(ang)]);
  }
  for (let i = 0; i <= steps; i++) {
    const ang = startB + (Math.PI * i) / steps;
    pts.push([b[0] + radiusM * Math.cos(ang), b[1] + radiusM * Math.sin(ang)]);
  }
  return toPositivePath64(pts);
}

/**
 * Uniform outward buffer via exact Minkowski edge-capsule union (Clipper.Union),
 * avoiding Clipper.InflatePaths vertex-corruption edge cases.
 */
function bufferRingOutwardM(ringCCW: Ring2D, bufferM: number): Ring2D {
  if (ringCCW.length < 3 || bufferM <= 1e-4) return ringCCW;
  const subject = new Paths64();
  subject.push(toPositivePath64(ringCCW));

  const capsules = new Paths64();
  const n = ringCCW.length;
  for (let i = 0; i < n; i++) {
    capsules.push(buildCapsulePath64(ringCCW[i], ringCCW[(i + 1) % n], bufferM));
  }

  const unioned = Clipper.Union(subject, capsules, FillRule.NonZero);
  let bestRing: Ring2D = ringCCW;
  let bestArea = 0;
  for (const path of unioned) {
    if (path.length < 3) continue;
    const area = Clipper.area(path);
    if (area > bestArea) {
      bestArea = area;
      bestRing = ensureCCW(
        path.map((pt) => [pt.x / CLIPPER_SCALE, pt.y / CLIPPER_SCALE])
      );
    }
  }
  return bestRing;
}

/** 2D convex hull (Andrew's monotone chain) returning a CCW ring */
function convexHull2D(pts: Vec2[]): Ring2D {
  if (pts.length < 3) return pts;
  const sorted = [...pts].sort((a, b) =>
    a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]
  );
  const cross = (o: Vec2, a: Vec2, b: Vec2) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

  const lower: Vec2[] = [];
  for (const p of sorted) {
    while (
      lower.length >= 2 &&
      cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0
    ) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: Vec2[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (
      upper.length >= 2 &&
      cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0
    ) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  const hull = [...lower, ...upper];
  return hull.length >= 3 ? ensureCCW(hull) : pts;
}

/**
 * Build a uniform +0.2m outward-buffered closed GeoJSON Polygon around the plot
 * (using convex hull fallback when the plot is self-intersecting).
 * The tight +0.2m buffer avoids erasing adjacent wall-sharing Thonglor shophouses.
 */
function buildOsmExclusionPolygon(
  coords: LngLat[],
  origin: LngLat,
  selfIntersecting: boolean
): GeoJSON.Polygon {
  if (coords.length < 3) {
    const p = coords[0] ?? origin;
    return {
      type: 'Polygon',
      coordinates: [[p, p, p, p]],
    };
  }
  const local = ringLngLatToLocal(coords, origin);
  const baseRing = selfIntersecting ? convexHull2D(local) : ensureCCW(local);
  const buffered = bufferRingOutwardM(baseRing, 0.2);
  const wgs84 = buffered.map((pt) => localToLngLat(pt, origin));
  return {
    type: 'Polygon',
    coordinates: [[...wgs84, wgs84[0]]],
  };
}

function pointInPolygon(pt: Vec2, ring: Ring2D): boolean {
  let inside = false;
  const [px, py] = pt;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const intersect =
      yi > py !== yj > py &&
      px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-18) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function findInteriorChordMidpointAlongRay(
  originPt: Vec2,
  dir: Vec2,
  ring: Ring2D
): Vec2 | null {
  const hits: number[] = [];
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    const ex = b[0] - a[0];
    const ey = b[1] - a[1];
    // originPt + t * dir = a + s * (b - a)
    const det = dir[0] * -ey - dir[1] * -ex;
    if (Math.abs(det) < 1e-10) continue;
    const rhsX = a[0] - originPt[0];
    const rhsY = a[1] - originPt[1];
    const t = (rhsX * -ey - rhsY * -ex) / det;
    const s = (dir[0] * rhsY - dir[1] * rhsX) / det;
    if (t > 1e-6 && s >= -1e-6 && s <= 1 + 1e-6) {
      hits.push(t);
    }
  }
  if (hits.length < 2) return null;
  hits.sort((a, b) => a - b);

  const unique: number[] = [];
  for (const t of hits) {
    if (unique.length === 0 || t - unique[unique.length - 1] > 1e-4) {
      unique.push(t);
    }
  }

  for (let i = 0; i + 1 < unique.length; i++) {
    if (unique[i + 1] - unique[i] < 0.05) continue;
    const midT = 0.5 * (unique[i] + unique[i + 1]);
    const cand: Vec2 = [
      originPt[0] + midT * dir[0],
      originPt[1] + midT * dir[1],
    ];
    if (pointInPolygon(cand, ring)) {
      return cand;
    }
  }
  return null;
}

/**
 * Place the Move handle strictly inside the polygon even on concave U/C-plots:
 * use area-weighted centroid if inside, else midpoint of centroid-to-nearest-edge interior chord.
 */
function computeInteriorHandleLngLat(coords: LngLat[], origin: LngLat): LngLat {
  const n = coords.length;
  if (n < 3) return coords[0] ?? origin;
  const ring = ensureCCW(ringLngLatToLocal(coords, origin));
  const c = polygonCentroid(ring);
  if (pointInPolygon(c, ring)) {
    return localToLngLat(c, origin);
  }

  // Find closest point on any boundary edge from the centroid
  let bestDistSq = Infinity;
  let nearestPt: Vec2 = ring[0];
  const edgeMidpoints: { pt: Vec2; distSq: number }[] = [];

  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const lenSq = dx * dx + dy * dy;
    const t =
      lenSq > 1e-9
        ? Math.max(
            0,
            Math.min(1, ((c[0] - a[0]) * dx + (c[1] - a[1]) * dy) / lenSq)
          )
        : 0;
    const px = a[0] + t * dx;
    const py = a[1] + t * dy;
    const dSq = (px - c[0]) ** 2 + (py - c[1]) ** 2;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      nearestPt = [px, py];
    }
    const mx = 0.5 * (a[0] + b[0]);
    const my = 0.5 * (a[1] + b[1]);
    edgeMidpoints.push({
      pt: [mx, my],
      distSq: (mx - c[0]) ** 2 + (my - c[1]) ** 2,
    });
  }

  const candidateDirs: Vec2[] = [];
  const dNearest = Math.hypot(nearestPt[0] - c[0], nearestPt[1] - c[1]);
  if (dNearest > 1e-6) {
    candidateDirs.push([
      (nearestPt[0] - c[0]) / dNearest,
      (nearestPt[1] - c[1]) / dNearest,
    ]);
  }
  edgeMidpoints.sort((a, b) => a.distSq - b.distSq);
  for (const em of edgeMidpoints) {
    const d = Math.hypot(em.pt[0] - c[0], em.pt[1] - c[1]);
    if (d > 1e-6) {
      candidateDirs.push([(em.pt[0] - c[0]) / d, (em.pt[1] - c[1]) / d]);
    }
  }

  for (const dir of candidateDirs) {
    const mid = findInteriorChordMidpointAlongRay(c, dir, ring);
    if (mid) {
      return localToLngLat(mid, origin);
    }
  }

  const avgLng = coords.reduce((s, p) => s + p[0], 0) / n;
  const avgLat = coords.reduce((s, p) => s + p[1], 0) / n;
  return [avgLng, avgLat];
}

function isExpressionFilterLike(filter: unknown): boolean {
  if (filter === true || filter === false) return true;
  if (!Array.isArray(filter) || filter.length === 0) return false;
  switch (filter[0]) {
    case 'has':
      return (
        filter.length >= 2 && filter[1] !== '$id' && filter[1] !== '$type'
      );
    case 'in':
      return (
        filter.length >= 3 &&
        (typeof filter[1] !== 'string' || Array.isArray(filter[2]))
      );
    case '!in':
    case '!has':
    case 'none':
      return false;
    case '==':
    case '!=':
    case '>':
    case '>=':
    case '<':
    case '<=':
      return (
        filter.length !== 3 ||
        Array.isArray(filter[1]) ||
        Array.isArray(filter[2])
      );
    case 'any':
    case 'all':
      return filter
        .slice(1)
        .every((f) => isExpressionFilterLike(f) || typeof f === 'boolean');
    default:
      return true;
  }
}

function legacyFilterToExpression(
  filter: unknown
): maplibregl.ExpressionSpecification | boolean | null {
  if (filter === undefined || filter === null || filter === true) return null;
  if (filter === false) return false;
  if (isExpressionFilterLike(filter)) {
    return filter as maplibregl.ExpressionSpecification;
  }
  if (!Array.isArray(filter) || filter.length === 0) return null;

  const op = filter[0];
  const propExpr = (prop: string): maplibregl.ExpressionSpecification =>
    prop === '$type'
      ? ['geometry-type']
      : prop === '$id'
        ? ['id']
        : ['get', prop];

  if (op === '==' || op === '!=') {
    const prop = String(filter[1]);
    return [
      op,
      propExpr(prop),
      filter[2],
    ] as maplibregl.ExpressionSpecification;
  }

  if (op === '<' || op === '>' || op === '<=' || op === '>=') {
    const prop = String(filter[1]);
    const val = filter[2];
    const target = propExpr(prop);
    return [
      'all',
      ['==', ['typeof', target], typeof val],
      [op, target, val],
    ] as maplibregl.ExpressionSpecification;
  }

  if (op === 'has' || op === '!has') {
    const prop = String(filter[1]);
    let expr: maplibregl.ExpressionSpecification | boolean;
    if (prop === '$type') {
      expr = true;
    } else if (prop === '$id') {
      expr = ['!=', ['id'], null];
    } else {
      expr = ['has', prop];
    }
    return op === '!has'
      ? typeof expr === 'boolean'
        ? !expr
        : (['!', expr] as maplibregl.ExpressionSpecification)
      : expr;
  }

  if (op === 'in' || op === '!in') {
    const prop = String(filter[1]);
    const values = filter.slice(2);
    if (values.length === 0) return op === '!in';
    const expr: maplibregl.ExpressionSpecification = [
      'in',
      propExpr(prop),
      ['literal', values],
    ] as maplibregl.ExpressionSpecification;
    return op === '!in'
      ? (['!', expr] as maplibregl.ExpressionSpecification)
      : expr;
  }

  if (op === 'all' || op === 'any' || op === 'none') {
    const children = filter
      .slice(1)
      .map(legacyFilterToExpression)
      .filter((c): c is maplibregl.ExpressionSpecification | boolean => c !== null);
    if (children.length === 0) return op !== 'any';
    if (op === 'none') {
      return [
        '!',
        ['any', ...children],
      ] as maplibregl.ExpressionSpecification;
    }
    return [op, ...children] as maplibregl.ExpressionSpecification;
  }

  return null;
}

export const BangkokMap3D: React.FC<BangkokMap3DProps> = ({
  onUnavailable,
  plot,
  envelope,
  concepts,
  activeConcept,
  viewportDisplay,
  visibility,
  clearExistingBuildings = true,
  selfIntersecting = false,
  mode,
  flyToSignal,
  layoutKey,
  onSelectViewportDisplay,
  onChangeMode,
  onCommitHistorySnapshot,
  onUpdateCoordinates,
  onInsertVertex,
  onDeleteVertex,
  onTranslatePlot,
  onToggleRoadEdge,
  onFinishDraw,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const styleReadyRef = useRef<boolean>(false);
  const cameraTransitionRef = useRef<{ target: 'top' | '3d'; id: number } | null>(
    null
  );
  const transitionSeqRef = useRef<number>(0);
  const autoTopForPickRoadRef = useRef<boolean>(false);
  const buildingLayersRef = useRef<
    Map<string, maplibregl.FilterSpecification | undefined>
  >(new Map());

  const [spaceOrbitActive, setSpaceOrbitActive] = useState(false);
  const [draftCount, setDraftCount] = useState(0);
  const [isPlanMode, setIsPlanMode] = useState(false);
  const isPlanModeRef = useRef<boolean>(false);
  isPlanModeRef.current = isPlanMode;
  const [legendOpen, setLegendOpen] = useState(true);
  const [cameraPreset, setCameraPreset] = useState<'top' | 'front' | 'iso'>(
    'iso'
  );

  const [threeState] = useState<{
    camera: Camera;
    scene: Scene;
    root: Group;
    sitePadScene: Scene;
    sitePadRoot: Group;
    renderer: WebGLRenderer | null;
    origin: LngLat;
  }>(() => ({
    camera: new Camera(),
    scene: new Scene(),
    root: new Group(),
    sitePadScene: new Scene(),
    sitePadRoot: new Group(),
    renderer: null,
    origin: envelope.origin,
  }));

  const vertexMarkersRef = useRef<maplibregl.Marker[]>([]);
  const roadEdgeMarkersRef = useRef<maplibregl.Marker[]>([]);
  const hoverMidpointMarkerRef = useRef<maplibregl.Marker | null>(null);
  const hoverMidpointEdgeRef = useRef<{
    edgeIndex: number;
    coord: LngLat;
  } | null>(null);
  const hoverMidpointHideTimerRef = useRef<number | null>(null);
  const centroidMarkerRef = useRef<maplibregl.Marker | null>(null);
  const isDraggingRef = useRef<boolean>(false);
  const dragPrevLngLatRef = useRef<LngLat | null>(null);
  const pendingDragRafRef = useRef<number | null>(null);
  const pendingVertexCoordsRef = useRef<LngLat[] | null>(null);
  const pendingMoveDeltaRef = useRef<{ dLng: number; dLat: number } | null>(
    null
  );
  const lastFilterKeyRef = useRef<string>('');
  const lastFilterTimeRef = useRef<number>(0);
  const filterThrottleTimerRef = useRef<number | null>(null);
  const neighborSyncKeyRef = useRef<string>('');
  const visibleTilesRevision = useRef(0);
  const neighborSyncTimerRef = useRef<number | null>(null);
  const draftCoordsRef = useRef<LngLat[]>([]);
  const spaceHeldRef = useRef<boolean>(false);
  const spaceDraggingRef = useRef<{
    x: number;
    y: number;
    bearing: number;
    pitch: number;
  } | null>(null);

  const modeRef = useRef<InteractionMode>(mode);
  const plotRef = useRef<PlotInput>(plot);
  const envelopeRef = useRef<EnvelopeResult>(envelope);
  const activeConceptRef = useRef<ConceptDesign | null>(activeConcept);
  const viewportDisplayRef = useRef<ViewportDisplayMode>(viewportDisplay);
  const visibilityRef = useRef<SceneLayerVisibility>(visibility);
  const clearExistingRef = useRef<boolean>(clearExistingBuildings);
  const selfIntersectingRef = useRef<boolean>(selfIntersecting);

  modeRef.current = mode;
  plotRef.current = plot;
  envelopeRef.current = envelope;
  activeConceptRef.current = activeConcept;
  viewportDisplayRef.current = viewportDisplay;
  visibilityRef.current = visibility;
  clearExistingRef.current = clearExistingBuildings;
  selfIntersectingRef.current = selfIntersecting;

  const callbacksRef = useRef({
    onCommitHistorySnapshot,
    onUpdateCoordinates,
    onInsertVertex,
    onDeleteVertex,
    onTranslatePlot,
    onToggleRoadEdge,
    onFinishDraw,
    onChangeMode,
  });
  callbacksRef.current = {
    onCommitHistorySnapshot,
    onUpdateCoordinates,
    onInsertVertex,
    onDeleteVertex,
    onTranslatePlot,
    onToggleRoadEdge,
    onFinishDraw,
    onChangeMode,
  };

  const clearHoverMidpointHideTimer = useCallback(() => {
    if (hoverMidpointHideTimerRef.current !== null) {
      window.clearTimeout(hoverMidpointHideTimerRef.current);
      hoverMidpointHideTimerRef.current = null;
    }
  }, []);

  const hideHoverMidpoint = useCallback(() => {
    clearHoverMidpointHideTimer();
    hoverMidpointMarkerRef.current?.remove();
    hoverMidpointMarkerRef.current = null;
    hoverMidpointEdgeRef.current = null;
  }, [clearHoverMidpointHideTimer]);

  const scheduleHideHoverMidpoint = useCallback(() => {
    clearHoverMidpointHideTimer();
    hoverMidpointHideTimerRef.current = window.setTimeout(() => {
      hoverMidpointHideTimerRef.current = null;
      hideHoverMidpoint();
    }, 140);
  }, [clearHoverMidpointHideTimer, hideHoverMidpoint]);

  const showHoverMidpoint = useCallback(
    (map: maplibregl.Map, edgeIndex: number, coord: LngLat) => {
      clearHoverMidpointHideTimer();
      hoverMidpointEdgeRef.current = { edgeIndex, coord };

      let marker = hoverMidpointMarkerRef.current;
      if (!marker) {
        const el = document.createElement('div');
        el.className = 'plot-midpoint-handle';
        el.textContent = '+';
        el.title = 'Click to add a new corner here';
        el.addEventListener('mouseenter', clearHoverMidpointHideTimer);
        el.addEventListener('mouseleave', scheduleHideHoverMidpoint);
        el.addEventListener('click', (ev) => {
          ev.stopPropagation();
          const hovered = hoverMidpointEdgeRef.current;
          if (hovered) {
            callbacksRef.current.onInsertVertex(
              hovered.edgeIndex,
              hovered.coord
            );
          }
          hideHoverMidpoint();
        });

        marker = new maplibregl.Marker({ element: el })
          .setLngLat(coord)
          .addTo(map);
        hoverMidpointMarkerRef.current = marker;
      } else {
        marker.setLngLat(coord);
      }
    },
    [
      clearHoverMidpointHideTimer,
      hideHoverMidpoint,
      scheduleHideHoverMidpoint,
    ]
  );

  const syncClearedNeighborBuildings = useCallback(
    (
      map: maplibregl.Map,
      coords: LngLat[],
      origin: LngLat,
      clearExisting: boolean,
      hasSelfIntersect: boolean
    ) => {
      const neighborSrc = map.getSource('cleared-neighbor-buildings') as
        | maplibregl.GeoJSONSource
        | undefined;
      if (!neighborSrc) return;

      if (!clearExisting || coords.length < 3) {
        if (neighborSyncKeyRef.current !== '') {
          neighborSyncKeyRef.current = '';
          neighborSrc.setData({ type: 'FeatureCollection', features: [] });
        }
        return;
      }

      // Reading feature.geometry decodes every polygon in a vector tile. Only read
      // them again when either the loaded tile set or the exclusion parcel changes.
      const key = JSON.stringify([visibleTilesRevision.current, hasSelfIntersect, coords]);
      if (key === neighborSyncKeyRef.current) return;
      const raw = map.querySourceFeatures('openmaptiles', { sourceLayer: 'building' });
      neighborSyncKeyRef.current = key;

      const sourceFeatures: RawBuildingFeature[] = [];
      for (const feature of raw) {
        const geom = feature.geometry;
        if (!geom || (geom.type !== 'Polygon' && geom.type !== 'MultiPolygon')) {
          continue;
        }
        const props = (feature.properties ?? null) as Record<
          string,
          unknown
        > | null;
        sourceFeatures.push({
          geometry: geom as GeoJSON.Polygon | GeoJSON.MultiPolygon,
          properties: props,
        });
      }

      const fc = extractSurvivingNeighborBuildings(
        sourceFeatures,
        coords,
        origin,
        hasSelfIntersect
      );
      neighborSrc.setData(fc);
    },
    []
  );

  const applyBuildingSiteFilter = useCallback(
    (
      map: maplibregl.Map,
      coords: LngLat[],
      origin: LngLat,
      clearExisting: boolean,
      hasSelfIntersect: boolean
    ) => {
      if (!styleReadyRef.current || buildingLayersRef.current.size === 0) return;

      const filterKey = `${clearExisting ? 1 : 0}|${hasSelfIntersect ? 1 : 0}|${
        clearExisting
          ? coords
              .map((c) => `${c[0].toFixed(7)},${c[1].toFixed(7)}`)
              .join(';')
          : ''
      }`;
      if (filterKey === lastFilterKeyRef.current) return;
      lastFilterKeyRef.current = filterKey;
      lastFilterTimeRef.current = performance.now();

      if (clearExisting && coords.length >= 3) {
        const exclusionPoly = buildOsmExclusionPolygon(
          coords,
          origin,
          hasSelfIntersect
        );
        const distExpr: maplibregl.ExpressionSpecification = [
          '!=',
          ['distance', exclusionPoly],
          0,
        ];

        for (const [layerId, originalFilter] of buildingLayersRef.current) {
          if (!map.getLayer(layerId)) continue;
          const baseExpr = legacyFilterToExpression(originalFilter);
          if (baseExpr === false) {
            map.setFilter(layerId, false);
          } else if (baseExpr === null || baseExpr === true) {
            map.setFilter(layerId, distExpr);
          } else {
            map.setFilter(layerId, ['all', baseExpr, distExpr]);
          }
        }
      } else {
        for (const [layerId, originalFilter] of buildingLayersRef.current) {
          if (!map.getLayer(layerId)) continue;
          map.setFilter(layerId, originalFilter ?? null);
        }
      }

      syncClearedNeighborBuildings(
        map,
        coords,
        origin,
        clearExisting,
        hasSelfIntersect
      );
    },
    [syncClearedNeighborBuildings]
  );

  const getPlotCenterLngLat = useCallback((): LngLat => {
    const env = envelopeRef.current;
    const sum = env.plotLocal.reduce(
      (acc, p) => [acc[0] + p[0], acc[1] + p[1]],
      [0, 0]
    );
    const n = env.plotLocal.length || 1;
    return localToLngLat([sum[0] / n, sum[1] / n], env.origin);
  }, []);

  const applyCameraPreset = useCallback(
    (preset: 'top' | 'front' | 'iso') => {
      const map = mapRef.current;
      if (!map) return;
      setCameraPreset(preset);
      const center = getPlotCenterLngLat();

      const plotLocal = envelopeRef.current.plotLocal;
      let spanM = 20;
      if (plotLocal.length > 0) {
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        for (const [x, y] of plotLocal) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
        spanM = Math.max(maxX - minX, maxY - minY, 20);
      }
      const targetZoom = Math.max(
        16.8,
        Math.min(18.1, 18.6 - Math.log2(spanM / 28) * 0.85)
      );

      map.stop();
      const seq = ++transitionSeqRef.current;
      const targetMode: 'top' | '3d' = preset === 'top' ? 'top' : '3d';
      cameraTransitionRef.current = { target: targetMode, id: seq };

      const settleTransition = () => {
        if (cameraTransitionRef.current?.id !== seq) return;
        cameraTransitionRef.current = null;
        const settledPlan = map.getPitch() <= 1.5;
        isPlanModeRef.current = settledPlan;
        setIsPlanMode(settledPlan);
      };

      if (preset === 'top') {
        isPlanModeRef.current = true;
        setIsPlanMode(true);
        if (
          Math.abs(map.getVerticalFieldOfView() - TOP_VIEW_VERTICAL_FOV) > 0.1
        ) {
          map.setVerticalFieldOfView(TOP_VIEW_VERTICAL_FOV);
        }
        const bounds = new maplibregl.LngLatBounds();
        for (const pt of plotRef.current.coordinates) {
          bounds.extend(pt);
        }
        if (!bounds.isEmpty()) {
          map.fitBounds(bounds, {
            padding: { top: 110, bottom: 130, left: 160, right: 110 },
            pitch: 0,
            bearing: 0,
            duration: 500,
            linear: true,
            maxZoom: 18.2,
          });
        } else {
          map.easeTo({
            center,
            pitch: 0,
            bearing: 0,
            zoom: 17.6,
            duration: 500,
          });
        }
        map.once('moveend', settleTransition);
      } else {
        isPlanModeRef.current = false;
        setIsPlanMode(false);
        if (
          Math.abs(map.getVerticalFieldOfView() - DEFAULT_VERTICAL_FOV) > 0.1
        ) {
          map.setVerticalFieldOfView(DEFAULT_VERTICAL_FOV);
        }
        if (preset === 'front') {
          const sp = envelopeRef.current.skyPlanes[0];
          let bearing = -24;
          if (sp) {
            const dx = sp.p1[0] - sp.p0[0];
            const dy = sp.p1[1] - sp.p0[1];
            bearing = (Math.atan2(dx, dy) * 180) / Math.PI;
          }
          map.easeTo({
            center,
            pitch: 68,
            bearing,
            zoom: targetZoom,
            duration: 550,
          });
        } else {
          map.easeTo({
            center,
            pitch: 56,
            bearing: -24,
            zoom: targetZoom,
            duration: 550,
          });
        }
        map.once('moveend', settleTransition);
      }
    },
    [getPlotCenterLngLat]
  );

  const finishActiveDraft = useCallback(() => {
    const map = mapRef.current;
    const pts = [...draftCoordsRef.current];
    if (pts.length >= 3) {
      draftCoordsRef.current = [];
      setDraftCount(0);
      if (map) syncDraftOnMap(map, []);
      callbacksRef.current.onFinishDraw(pts);
    }
  }, []);

  // Initialize MapLibre GL JS + OpenFreeMap 3D buildings + Three.js Custom Layers
  useEffect(() => {
    if (!containerRef.current) return;

    let map: maplibregl.Map;
    try {
      map = new maplibregl.Map({
        container: containerRef.current,
        style: OPENFREEMAP_STYLE,
        center: getPlotCenterLngLat(),
        zoom: 17.2,
        pitch: 56,
        bearing: -24,
        maxPitch: 78,
        attributionControl: false,
        fadeDuration: 0,
        maxTileCacheSize: 20,
        pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
        canvasContextAttributes: { antialias: true },
      });
    } catch {
      onUnavailable();
      return;
    }
    map.on('error', () => {
      if (!map.getStyle() && !styleReadyRef.current) onUnavailable();
    });

    map.addControl(
      new maplibregl.AttributionControl({ compact: true }),
      'bottom-right'
    );
    map.addControl(
      new maplibregl.NavigationControl({ visualizePitch: true }),
      'bottom-right'
    );
    map.addControl(
      new maplibregl.ScaleControl({ maxWidth: 120, unit: 'metric' }),
      'bottom-left'
    );

    const { scene, root, sitePadScene, sitePadRoot } = threeState;
    scene.clear();
    sitePadScene.clear();

    // True Z-up right-handed ENU architectural lighting
    const hemi = new HemisphereLight(0xffffff, 0x94a3b8, 1.35);
    hemi.position.set(0, 0, 1);
    const sun = new DirectionalLight(0xfffbeb, 1.85);
    sun.position.set(90, 70, 160);
    const fill = new DirectionalLight(0xdbeafe, 0.75);
    fill.position.set(-80, -60, 80);
    scene.add(hemi, sun, fill, root);
    sitePadScene.add(sitePadRoot);

    const ensureRenderer = (
      m: maplibregl.Map,
      gl: WebGLRenderingContext | WebGL2RenderingContext
    ) => {
      if (!threeState.renderer) {
        const renderer = new WebGLRenderer({
          canvas: m.getCanvas(),
          context: gl,
          antialias: true,
        });
        renderer.autoClear = false;
        threeState.renderer = renderer;
      }
    };

    const renderThreeScene = (
      targetScene: Scene,
      matrixArr: number[]
    ) => {
      const state = threeState;
      if (!state.renderer) return;

      const originMerc = maplibregl.MercatorCoordinate.fromLngLat(
        state.origin,
        0
      );
      const scale = originMerc.meterInMercatorCoordinateUnits();

      // Scale Y by -scale so det(projMatrix * modelMatrix) > 0 (true right-handed ENU!)
      SCRATCH_SCALE_VEC.set(scale, -scale, scale);
      SCRATCH_MODEL_MATRIX
        .makeTranslation(originMerc.x, originMerc.y, originMerc.z ?? 0)
        .scale(SCRATCH_SCALE_VEC);

      SCRATCH_PROJ_MATRIX.fromArray(matrixArr);
      state.camera.projectionMatrix
        .copy(SCRATCH_PROJ_MATRIX)
        .multiply(SCRATCH_MODEL_MATRIX);

      state.renderer.resetState();
      state.renderer.render(targetScene, state.camera);
    };

    map.on('style.load', () => {
      styleReadyRef.current = true;
      lastFilterKeyRef.current = '';
      const layers = map.getStyle().layers ?? [];
      const labelLayerId = layers.find(
        (l) => l.type === 'symbol' && l.layout && 'text-field' in l.layout
      )?.id;

      if (map.getSource('openmaptiles') && !map.getLayer('bkk-3d-buildings')) {
        map.addLayer(
          {
            id: 'bkk-3d-buildings',
            source: 'openmaptiles',
            'source-layer': 'building',
            type: 'fill-extrusion',
            minzoom: 14,
            paint: {
              'fill-extrusion-color': [
                'interpolate',
                ['linear'],
                ['coalesce', ['get', 'render_height'], 12],
                0,
                '#e2e8f0',
                25,
                '#cbd5e1',
                80,
                '#94a3b8',
              ],
              'fill-extrusion-height': [
                'coalesce',
                ['get', 'render_height'],
                12,
              ],
              'fill-extrusion-base': [
                'coalesce',
                ['get', 'render_min_height'],
                0,
              ],
              'fill-extrusion-opacity': 1,
            },
          },
          labelLayerId
        );
      }

      // Restored sibling buildings from Planetiler-merged MultiPolygon features
      // (MapLibre's distance filter hides the whole feature when one sub-building is on-site).
      if (!map.getSource('cleared-neighbor-buildings')) {
        map.addSource('cleared-neighbor-buildings', {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: [] },
        });
      }
      if (!map.getLayer('cleared-neighbor-buildings-2d')) {
        map.addLayer(
          {
            id: 'cleared-neighbor-buildings-2d',
            type: 'fill',
            source: 'cleared-neighbor-buildings',
            paint: {
              'fill-color': 'rgb(234, 234, 229)',
              'fill-outline-color': 'rgb(219, 219, 218)',
            },
          },
          labelLayerId
        );
      }
      if (!map.getLayer('cleared-neighbor-buildings-3d')) {
        map.addLayer(
          {
            id: 'cleared-neighbor-buildings-3d',
            type: 'fill-extrusion',
            source: 'cleared-neighbor-buildings',
            minzoom: 14,
            paint: {
              'fill-extrusion-color': [
                'interpolate',
                ['linear'],
                ['coalesce', ['get', 'render_height'], 12],
                0,
                '#e2e8f0',
                25,
                '#cbd5e1',
                80,
                '#94a3b8',
              ],
              'fill-extrusion-height': [
                'coalesce',
                ['get', 'render_height'],
                12,
              ],
              'fill-extrusion-base': [
                'coalesce',
                ['get', 'render_min_height'],
                0,
              ],
              'fill-extrusion-opacity': 1,
            },
          },
          labelLayerId
        );
      }

      // Discover ALL 2D & 3D OSM building layers and cache their original filters
      buildingLayersRef.current.clear();
      const updatedLayers = map.getStyle().layers ?? [];
      for (const layer of updatedLayers) {
        const sourceLayer =
          'source-layer' in layer
            ? (layer as { 'source-layer'?: string })['source-layer']
            : undefined;
        if (sourceLayer === 'building') {
          const origFilter =
            'filter' in layer
              ? (layer.filter as maplibregl.FilterSpecification | undefined)
              : undefined;
          buildingLayersRef.current.set(layer.id, origFilter);
        }
      }

      // Place all ground-plane overlays BEFORE 3D context buildings so tall foreground towers
      // cleanly occlude ground lines/fire-lane aprons instead of bleeding through in X-ray.
      const groundBeforeId = map.getLayer('bkk-3d-buildings')
        ? 'bkk-3d-buildings'
        : labelLayerId;

      const btsFeatures: GeoJSON.Feature[] = [];
      for (const station of BTS_STATIONS) {
        btsFeatures.push({
          type: 'Feature',
          properties: { kind: 'ring', name: station.name },
          geometry: {
            type: 'Polygon',
            coordinates: [createGeoCircle(station.coords, 500, 96)],
          },
        });
        btsFeatures.push({
          type: 'Feature',
          properties: { kind: 'station', name: station.name },
          geometry: { type: 'Point', coordinates: station.coords },
        });
      }
      map.addSource('bts-500m', {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: btsFeatures,
        },
      });

      map.addLayer(
        {
          id: 'bts-500m-fill',
          type: 'fill',
          source: 'bts-500m',
          filter: ['==', ['get', 'kind'], 'ring'],
          paint: { 'fill-color': '#3b82f6', 'fill-opacity': 0.035 },
        },
        groundBeforeId
      );
      map.addLayer(
        {
          id: 'bts-500m-line',
          type: 'line',
          source: 'bts-500m',
          filter: ['==', ['get', 'kind'], 'ring'],
          paint: {
            'line-color': '#2563eb',
            'line-width': 1.5,
            'line-dasharray': [4, 3],
            'line-opacity': 0.65,
          },
        },
        groundBeforeId
      );
      map.addLayer(
        {
          id: 'bts-station-dot',
          type: 'circle',
          source: 'bts-500m',
          filter: ['==', ['get', 'kind'], 'station'],
          paint: {
            'circle-radius': 6,
            'circle-color': '#1d4ed8',
            'circle-stroke-width': 2,
            'circle-stroke-color': '#ffffff',
          },
        },
        groundBeforeId
      );
      map.addLayer({
        id: 'bts-station-label',
        type: 'symbol',
        source: 'bts-500m',
        filter: ['==', ['get', 'kind'], 'station'],
        layout: {
          'text-field': ['concat', ['get', 'name'], ' · 500m'],
          'text-size': 11,
          'text-offset': [0, 1.3],
          'text-font': ['Noto Sans Regular'],
        },
        paint: {
          'text-color': '#1e40af',
          'text-halo-color': '#ffffff',
          'text-halo-width': 1.5,
        },
      });

      // Facing Public Road Corridors (ROW surface highlight + opposite 2:1 origin edge + street label)
      map.addSource('facing-roads-src', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
      map.addLayer(
        {
          id: 'facing-roads-fill',
          type: 'fill',
          source: 'facing-roads-src',
          filter: ['==', ['get', 'kind'], 'corridor'],
          paint: {
            'fill-color': '#f59e0b',
            'fill-opacity': 0.2,
          },
        },
        groundBeforeId
      );
      map.addLayer(
        {
          id: 'facing-roads-opposite',
          type: 'line',
          source: 'facing-roads-src',
          filter: ['==', ['get', 'kind'], 'opposite'],
          paint: {
            'line-color': '#b45309',
            'line-width': 1.8,
            'line-dasharray': [4, 3],
            'line-opacity': 0.92,
          },
        },
        groundBeforeId
      );

      // Site pad WebGL layer placed underneath fire-lane vector layers & 3D context buildings
      const sitePadLayer: maplibregl.CustomLayerInterface = {
        id: 'zoning-sitepad-layer',
        type: 'custom',
        renderingMode: '3d',
        onAdd(m, gl) {
          ensureRenderer(m, gl);
        },
        render(_gl, args) {
          if (threeState.sitePadRoot.children.length === 0) return;
          renderThreeScene(
            threeState.sitePadScene,
            args.defaultProjectionData.mainMatrix as number[]
          );
        },
      };
      map.addLayer(sitePadLayer, groundBeforeId);

      // 6m High-Rise Fire Lane (native MapLibre ground layers cleanly occluded by foreground 3D buildings)
      map.addSource('fire-lane-src', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
      map.addLayer(
        {
          id: 'fire-lane-fill',
          type: 'fill',
          source: 'fire-lane-src',
          filter: ['==', ['get', 'kind'], 'fill'],
          paint: {
            'fill-color': '#ef4444',
            'fill-opacity': ['case', ['==', ['get', 'active'], true], 0.3, 0.08],
          },
        },
        groundBeforeId
      );
      map.addLayer(
        {
          id: 'fire-lane-line',
          type: 'line',
          source: 'fire-lane-src',
          filter: ['==', ['get', 'kind'], 'line'],
          paint: {
            'line-color': '#dc2626',
            'line-width': 2.8,
            'line-dasharray': [3, 2],
            'line-opacity': ['case', ['==', ['get', 'active'], true], 0.96, 0.38],
          },
        },
        groundBeforeId
      );
      map.addLayer(
        {
          id: 'fire-lane-label',
          type: 'symbol',
          source: 'fire-lane-src',
          filter: ['==', ['get', 'kind'], 'label'],
          layout: {
            'symbol-placement': 'line',
            'text-field': '6m SETBACK & FIRE ACCESS (MR 33)',
            'text-size': 10,
            'text-letter-spacing': 0.08,
            'text-font': ['Noto Sans Regular'],
            'text-allow-overlap': false,
          },
          paint: {
            'text-color': '#b91c1c',
            'text-halo-color': 'rgba(255, 255, 255, 0.95)',
            'text-halo-width': 1.5,
            'text-opacity': ['case', ['==', ['get', 'active'], true], 0.95, 0.45],
          },
        },
        groundBeforeId
      );

      map.addSource('plot-edges', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
      map.addLayer(
        {
          id: 'plot-edges-nonroad',
          type: 'line',
          source: 'plot-edges',
          filter: ['==', ['get', 'isRoad'], false],
          paint: { 'line-color': '#0f172a', 'line-width': 2.5 },
        },
        groundBeforeId
      );
      map.addLayer(
        {
          id: 'plot-edges-road',
          type: 'line',
          source: 'plot-edges',
          filter: ['==', ['get', 'isRoad'], true],
          paint: {
            'line-color': '#f59e0b',
            'line-width': 6,
            'line-opacity': 0.95,
          },
        },
        groundBeforeId
      );
      map.addLayer(
        {
          id: 'plot-edges-hit',
          type: 'line',
          source: 'plot-edges',
          paint: { 'line-color': '#000000', 'line-width': 28, 'line-opacity': 0 },
        },
        groundBeforeId
      );

      map.addLayer(
        {
          id: 'facing-roads-label',
          type: 'symbol',
          source: 'facing-roads-src',
          filter: ['==', ['get', 'kind'], 'label'],
          layout: {
            'text-field': ['get', 'label'],
            'text-size': 10,
            'text-font': ['Noto Sans Regular'],
            'text-max-width': 22,
            'text-padding': 8,
            'text-allow-overlap': false,
            'symbol-sort-key': [
              'case',
              ['==', ['get', 'governing'], true],
              0,
              1,
            ],
          },
          paint: {
            'text-color': '#92400e',
            'text-halo-color': 'rgba(255, 255, 255, 0.95)',
            'text-halo-width': 2,
          },
        },
        groundBeforeId
      );

      // Main 3D WebGL Custom Layer (building massing, footprint outline, legal envelope, 2:1 sky planes)
      const customLayer: maplibregl.CustomLayerInterface = {
        id: 'zoning-3d-layer',
        type: 'custom',
        renderingMode: '3d',
        onAdd(m, gl) {
          ensureRenderer(m, gl);
        },
        render(_gl, args) {
          renderThreeScene(
            threeState.scene,
            args.defaultProjectionData.mainMatrix as number[]
          );
        },
      };
      map.addLayer(customLayer);

      map.addSource('draft-plot', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
      map.addLayer({
        id: 'draft-plot-line',
        type: 'line',
        source: 'draft-plot',
        paint: {
          'line-color': '#2563eb',
          'line-width': 2.5,
          'line-dasharray': [2, 2],
        },
      });
      map.addLayer({
        id: 'draft-plot-pts',
        type: 'circle',
        source: 'draft-plot',
        paint: {
          'circle-radius': 5,
          'circle-color': '#2563eb',
          'circle-stroke-width': 2,
          'circle-stroke-color': '#ffffff',
        },
      });

      // Immediately sync all plot/envelope/filter layers without waiting for another React cycle
      syncPlotEdgesOnMap(map, plotRef.current);
      syncFacingRoadsOnMap(map, envelopeRef.current);
      syncFireLaneOnMap(
        map,
        envelopeRef.current,
        activeConceptRef.current,
        viewportDisplayRef.current,
        visibilityRef.current.showSetbackLines
      );
      applyBuildingSiteFilter(
        map,
        plotRef.current.coordinates,
        envelopeRef.current.origin,
        clearExistingRef.current,
        selfIntersectingRef.current
      );
    });

    // Synchronize 2D Plan vs 3D perspective FOV on manual pitch without racing programmatic transitions
    map.on('pitch', () => {
      const pitch = map.getPitch();
      const activeTransition = cameraTransitionRef.current;
      if (activeTransition) {
        if (
          activeTransition.target === '3d' &&
          pitch > 6 &&
          Math.abs(map.getVerticalFieldOfView() - DEFAULT_VERTICAL_FOV) > 0.1
        ) {
          map.setVerticalFieldOfView(DEFAULT_VERTICAL_FOV);
        }
        return;
      }

      if (pitch > 5 && isPlanModeRef.current) {
        isPlanModeRef.current = false;
        setIsPlanMode(false);
      } else if (pitch <= 1.0 && !isPlanModeRef.current) {
        isPlanModeRef.current = true;
        setIsPlanMode(true);
      }
      if (
        pitch > 6 &&
        Math.abs(map.getVerticalFieldOfView() - DEFAULT_VERTICAL_FOV) > 0.1
      ) {
        map.setVerticalFieldOfView(DEFAULT_VERTICAL_FOV);
      }
    });

    map.on('click', (e) => {
      if (spaceHeldRef.current) return;
      if (modeRef.current === 'draw') {
        const pt: LngLat = [e.lngLat.lng, e.lngLat.lat];
        draftCoordsRef.current = [...draftCoordsRef.current, pt];
        setDraftCount(draftCoordsRef.current.length);
        syncDraftOnMap(map, draftCoordsRef.current);
      } else if (modeRef.current === 'pick-road') {
        const hits = map.queryRenderedFeatures(e.point, {
          layers: ['plot-edges-hit'],
        });
        if (hits.length > 0) {
          const edgeIdx = Number(hits[0].properties?.edgeIndex);
          if (!Number.isNaN(edgeIdx)) {
            callbacksRef.current.onToggleRoadEdge(edgeIdx);
          }
        }
      }
    });

    map.on('dblclick', (e) => {
      if (modeRef.current === 'draw') {
        e.preventDefault();
        const pts = [...draftCoordsRef.current];
        if (pts.length >= 4) {
          const last = pts[pts.length - 1];
          const prev = pts[pts.length - 2];
          if (Math.hypot(last[0] - prev[0], last[1] - prev[1]) < 1e-6) {
            pts.pop();
          }
        }
        if (pts.length >= 3) {
          draftCoordsRef.current = [];
          setDraftCount(0);
          syncDraftOnMap(map, []);
          callbacksRef.current.onFinishDraw(pts);
        }
      }
    });

    const scheduleNeighborSync = () => {
      if (!styleReadyRef.current || !clearExistingRef.current) return;
      if (neighborSyncTimerRef.current !== null) {
        window.clearTimeout(neighborSyncTimerRef.current);
      }
      neighborSyncTimerRef.current = window.setTimeout(() => {
        neighborSyncTimerRef.current = null;
        const run = () => {
          const m = mapRef.current;
          if (!m || !styleReadyRef.current) return;
          syncClearedNeighborBuildings(
            m,
            plotRef.current.coordinates,
            envelopeRef.current.origin,
            clearExistingRef.current,
            selfIntersectingRef.current
          );
        };
        if (typeof window.requestIdleCallback === 'function') {
          window.requestIdleCallback(run, { timeout: 500 });
        } else {
          run();
        }
      }, 220);
    };

    const refreshVisibleBuildings = () => {
      visibleTilesRevision.current += 1;
      scheduleNeighborSync();
    };
    map.on('sourcedata', (e) => {
      if (e.sourceId === 'openmaptiles' && (e.tile || e.sourceDataType === 'content')) {
        refreshVisibleBuildings();
      }
    });
    map.on('moveend', refreshVisibleBuildings);

    map.on('mousemove', 'plot-edges-hit', (e) => {
      if (modeRef.current !== 'edit') return;
      const feature = e.features?.[0];
      if (!feature) return;
      const edgeIndex = Number(feature.properties?.edgeIndex);
      const coords = plotRef.current.coordinates;
      const n = coords.length;
      if (!Number.isFinite(edgeIndex) || n < 3) return;
      const a = coords[edgeIndex];
      const b = coords[(edgeIndex + 1) % n];
      if (!a || !b) return;

      const origin = envelopeRef.current.origin;
      const aL = lngLatToLocal(a, origin);
      const bL = lngLatToLocal(b, origin);
      const dx = bL[0] - aL[0];
      const dy = bL[1] - aL[1];
      const lenSq = dx * dx + dy * dy;
      if (lenSq < 36) {
        hideHoverMidpoint();
        return;
      }

      const pL = lngLatToLocal([e.lngLat.lng, e.lngLat.lat], origin);
      const t = Math.max(
        0,
        Math.min(1, ((pL[0] - aL[0]) * dx + (pL[1] - aL[1]) * dy) / lenSq)
      );
      const snapped = localToLngLat(
        [aL[0] + t * dx, aL[1] + t * dy],
        origin
      );
      // Leave room for the corner's drag target and the insertion button at every zoom.
      const insertPoint = map.project(snapped);
      const handleClearancePx = 22;
      if (
        insertPoint.dist(map.project(a)) < handleClearancePx ||
        insertPoint.dist(map.project(b)) < handleClearancePx
      ) {
        hideHoverMidpoint();
        return;
      }
      showHoverMidpoint(map, edgeIndex, snapped);
    });

    map.on('mouseenter', 'plot-edges-hit', () => {
      if (modeRef.current === 'pick-road' || modeRef.current === 'edit') {
        map.getCanvas().style.cursor = 'pointer';
      }
    });
    map.on('mouseleave', 'plot-edges-hit', () => {
      map.getCanvas().style.cursor =
        modeRef.current === 'draw' ? 'crosshair' : '';
      scheduleHideHoverMidpoint();
    });

    mapRef.current = map;

    return () => {
      styleReadyRef.current = false;
      lastFilterKeyRef.current = '';
      if (pendingDragRafRef.current !== null) {
        cancelAnimationFrame(pendingDragRafRef.current);
        pendingDragRafRef.current = null;
      }
      if (filterThrottleTimerRef.current !== null) {
        window.clearTimeout(filterThrottleTimerRef.current);
        filterThrottleTimerRef.current = null;
      }
      if (neighborSyncTimerRef.current !== null) {
        window.clearTimeout(neighborSyncTimerRef.current);
        neighborSyncTimerRef.current = null;
      }
      neighborSyncKeyRef.current = '';
      buildingLayersRef.current.clear();
      vertexMarkersRef.current.forEach((m) => m.remove());
      roadEdgeMarkersRef.current.forEach((m) => m.remove());
      hideHoverMidpoint();
      centroidMarkerRef.current?.remove();
      vertexMarkersRef.current = [];
      roadEdgeMarkersRef.current = [];
      centroidMarkerRef.current = null;
      threeState.renderer?.dispose();
      threeState.renderer = null;
      map.remove();
      mapRef.current = null;
    };
  }, [
    getPlotCenterLngLat,
    threeState,
    onUnavailable,
    applyBuildingSiteFilter,
    syncClearedNeighborBuildings,
    showHoverMidpoint,
    hideHoverMidpoint,
    scheduleHideHoverMidpoint,
  ]);

  // Space + Left-Drag / Middle-Drag Orbit + Camera Hotkeys (7 / 1 / 3 / R / Esc)
  useEffect(() => {
    const isTypingTarget = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;
      const map = mapRef.current;

      if (e.code === 'Space' && !e.repeat) {
        e.preventDefault();
        spaceHeldRef.current = true;
        setSpaceOrbitActive(true);
        if (map) {
          map.dragPan.disable();
          map.getCanvas().style.cursor = 'grab';
        }
      } else if (e.key === 'Escape') {
        if (modeRef.current !== 'orbit') {
          callbacksRef.current.onChangeMode('orbit');
        }
      } else if (e.key === '7') {
        applyCameraPreset('top');
      } else if (e.key === '1') {
        applyCameraPreset('front');
      } else if (e.key === '3') {
        applyCameraPreset('iso');
      } else if (e.key.toLowerCase() === 'r' && !e.metaKey && !e.ctrlKey) {
        applyCameraPreset('iso');
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        spaceHeldRef.current = false;
        spaceDraggingRef.current = null;
        setSpaceOrbitActive(false);
        const map = mapRef.current;
        if (map) {
          map.dragPan.enable();
          map.getCanvas().style.cursor =
            modeRef.current === 'draw' ? 'crosshair' : '';
        }
      }
    };

    const onMouseDown = (e: MouseEvent) => {
      const map = mapRef.current;
      if (!map) return;
      const isSpaceLeft = spaceHeldRef.current && e.button === 0;
      const isMiddle = e.button === 1;
      if (!isSpaceLeft && !isMiddle) return;
      if (!containerRef.current?.contains(e.target as Node)) return;

      e.preventDefault();
      cameraTransitionRef.current = null;
      map.stop();
      spaceDraggingRef.current = {
        x: e.clientX,
        y: e.clientY,
        bearing: map.getBearing(),
        pitch: map.getPitch(),
      };
      map.getCanvas().style.cursor = 'grabbing';
    };

    const onMouseMove = (e: MouseEvent) => {
      const drag = spaceDraggingRef.current;
      const map = mapRef.current;
      if (!drag || !map) return;

      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      const nextBearing = drag.bearing - dx * 0.35;
      const nextPitch = Math.max(0, Math.min(76, drag.pitch - dy * 0.28));
      map.jumpTo({ bearing: nextBearing, pitch: nextPitch });
    };

    const onMouseUp = () => {
      if (spaceDraggingRef.current) {
        spaceDraggingRef.current = null;
        const map = mapRef.current;
        if (map) {
          map.getCanvas().style.cursor = spaceHeldRef.current ? 'grab' : '';
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, [applyCameraPreset]);

  // Update cursor, clear draft, and auto-tilt to Top Plan during Road Edges picking
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (mode !== 'edit') {
      hideHoverMidpoint();
    }
    if (mode === 'pick-road') {
      if (!isPlanModeRef.current) {
        autoTopForPickRoadRef.current = true;
        applyCameraPreset('top');
      }
    } else if (autoTopForPickRoadRef.current) {
      autoTopForPickRoadRef.current = false;
      applyCameraPreset('iso');
    }
    if (mode === 'draw') {
      map.getCanvas().style.cursor = 'crosshair';
      map.doubleClickZoom.disable();
    } else {
      map.getCanvas().style.cursor = '';
      map.doubleClickZoom.enable();
      draftCoordsRef.current = [];
      setDraftCount(0);
      syncDraftOnMap(map, []);
    }
  }, [mode, hideHoverMidpoint, applyCameraPreset]);

  // Render clickable Road / + Road toggle pills at each edge midpoint in Road Edges mode
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    roadEdgeMarkersRef.current.forEach((m) => m.remove());
    roadEdgeMarkersRef.current = [];

    if (mode !== 'pick-road') return;

    const coords = plot.coordinates;
    const n = coords.length;
    if (n < 3) return;
    const roadSet = new Set(plot.roadEdgeIndices.map((i) => ((i % n) + n) % n));

    for (let i = 0; i < n; i++) {
      const a = coords[i];
      const b = coords[(i + 1) % n];
      const mid: LngLat = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
      const isRoad = roadSet.has(i);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `road-edge-pill ${isRoad ? 'is-road' : 'not-road'}`;
      btn.textContent = isRoad ? 'Road ✓' : '+ Road';
      btn.title = isRoad
        ? `Edge ${i + 1}: Facing road (click to remove)`
        : `Edge ${i + 1}: Click to mark as facing road`;
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        callbacksRef.current.onToggleRoadEdge(i);
      });

      const marker = new maplibregl.Marker({ element: btn })
        .setLngLat(mid)
        .addTo(map);
      roadEdgeMarkersRef.current.push(marker);
    }

    return () => {
      roadEdgeMarkersRef.current.forEach((m) => m.remove());
      roadEdgeMarkersRef.current = [];
    };
  }, [mode, plot.id, plot.coordinates, plot.roadEdgeIndices]);

  // Update Three.js 3D scene & native fire-lane / facing-road GeoJSON layers
  useEffect(() => {
    threeState.origin = envelope.origin;
    const spec = BUILDING_TYPES[plot.buildingType];
    const effectiveVisibility: SceneLayerVisibility =
      viewportDisplay === 'envelope-only'
        ? { ...visibility, showConcept: false, showEnvelope: true }
        : visibility;

    populateSitePadScene(
      threeState.sitePadRoot,
      envelope,
      effectiveVisibility.showSetbackLines
    );
    populateThreeStructuresScene(
      threeState.root,
      envelope,
      viewportDisplay === 'envelope-only' ? null : activeConcept,
      spec,
      effectiveVisibility,
      isPlanMode
    );

    const map = mapRef.current;
    if (map && styleReadyRef.current) {
      syncFacingRoadsOnMap(map, envelope);
      syncFireLaneOnMap(
        map,
        envelope,
        activeConcept,
        viewportDisplay,
        effectiveVisibility.showSetbackLines
      );
      map.triggerRepaint();
    }
  }, [
    envelope,
    activeConcept,
    viewportDisplay,
    plot.buildingType,
    visibility,
    isPlanMode,
  ]);

  // Sync plot edges AND clear/ghost existing 2D & 3D OSM buildings on the active plot
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current) return;
    syncPlotEdgesOnMap(map, plot);

    if (isDraggingRef.current) {
      const elapsed = performance.now() - lastFilterTimeRef.current;
      if (elapsed >= 120) {
        if (filterThrottleTimerRef.current !== null) {
          window.clearTimeout(filterThrottleTimerRef.current);
          filterThrottleTimerRef.current = null;
        }
        applyBuildingSiteFilter(
          map,
          plot.coordinates,
          envelope.origin,
          clearExistingBuildings,
          selfIntersecting
        );
      } else if (filterThrottleTimerRef.current === null) {
        filterThrottleTimerRef.current = window.setTimeout(() => {
          filterThrottleTimerRef.current = null;
          const m = mapRef.current;
          if (!m || !styleReadyRef.current) return;
          applyBuildingSiteFilter(
            m,
            plotRef.current.coordinates,
            envelopeRef.current.origin,
            clearExistingRef.current,
            selfIntersectingRef.current
          );
        }, 120 - elapsed);
      }
      return;
    }

    if (filterThrottleTimerRef.current !== null) {
      window.clearTimeout(filterThrottleTimerRef.current);
      filterThrottleTimerRef.current = null;
    }
    applyBuildingSiteFilter(
      map,
      plot.coordinates,
      envelope.origin,
      clearExistingBuildings,
      selfIntersecting
    );
  }, [
    plot.coordinates,
    plot.roadEdgeIndices,
    envelope.origin,
    clearExistingBuildings,
    selfIntersecting,
    applyBuildingSiteFilter,
  ]);

  const flushPendingDrag = useCallback(() => {
    if (pendingDragRafRef.current !== null) {
      cancelAnimationFrame(pendingDragRafRef.current);
      pendingDragRafRef.current = null;
    }
    if (pendingVertexCoordsRef.current) {
      const next = pendingVertexCoordsRef.current;
      pendingVertexCoordsRef.current = null;
      callbacksRef.current.onUpdateCoordinates(next);
    }
    if (pendingMoveDeltaRef.current) {
      const { dLng, dLat } = pendingMoveDeltaRef.current;
      pendingMoveDeltaRef.current = null;
      callbacksRef.current.onTranslatePlot(dLng, dLat);
    }
  }, []);

  const scheduleDragFlush = useCallback(() => {
    if (pendingDragRafRef.current !== null) return;
    pendingDragRafRef.current = requestAnimationFrame(() => {
      pendingDragRafRef.current = null;
      if (pendingVertexCoordsRef.current) {
        const next = pendingVertexCoordsRef.current;
        pendingVertexCoordsRef.current = null;
        callbacksRef.current.onUpdateCoordinates(next);
      }
      if (pendingMoveDeltaRef.current) {
        const { dLng, dLat } = pendingMoveDeltaRef.current;
        pendingMoveDeltaRef.current = null;
        callbacksRef.current.onTranslatePlot(dLng, dLat);
      }
    });
  }, []);

  // Rebuild vertex and interior move handles only in explicit Edit Shape mode
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    vertexMarkersRef.current.forEach((m) => m.remove());
    centroidMarkerRef.current?.remove();
    vertexMarkersRef.current = [];
    centroidMarkerRef.current = null;

    if (mode === 'edit') {
      const coords = plotRef.current.coordinates;

      coords.forEach((coord, idx) => {
        const el = document.createElement('div');
        el.className = 'plot-vertex-handle';
        el.title = `Corner ${idx + 1}: Drag to reshape · Right-click to delete`;

        el.addEventListener('contextmenu', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          if (plotRef.current.coordinates.length > 3) {
            callbacksRef.current.onDeleteVertex(idx);
          }
        });

        el.addEventListener('click', (ev) => {
          if (ev.altKey && plotRef.current.coordinates.length > 3) {
            ev.preventDefault();
            ev.stopPropagation();
            callbacksRef.current.onDeleteVertex(idx);
          }
        });

        const marker = new maplibregl.Marker({
          element: el,
          draggable: true,
        })
          .setLngLat(coord)
          .addTo(map);

        marker.on('dragstart', () => {
          isDraggingRef.current = true;
          callbacksRef.current.onCommitHistorySnapshot();
        });

        marker.on('drag', () => {
          const ll = marker.getLngLat();
          const base =
            pendingVertexCoordsRef.current ?? plotRef.current.coordinates;
          pendingVertexCoordsRef.current = base.map((c, i) =>
            i === idx ? ([ll.lng, ll.lat] as LngLat) : c
          );
          scheduleDragFlush();
        });

        marker.on('dragend', () => {
          isDraggingRef.current = false;
          flushPendingDrag();
          if (filterThrottleTimerRef.current !== null) {
            window.clearTimeout(filterThrottleTimerRef.current);
            filterThrottleTimerRef.current = null;
          }
          const m = mapRef.current;
          if (m && styleReadyRef.current) {
            applyBuildingSiteFilter(
              m,
              plotRef.current.coordinates,
              envelopeRef.current.origin,
              clearExistingRef.current,
              selfIntersectingRef.current
            );
          }
        });

        vertexMarkersRef.current.push(marker);
      });

      const moveHandlePos = computeInteriorHandleLngLat(
        coords,
        envelopeRef.current.origin
      );
      const moveEl = document.createElement('div');
      moveEl.className = 'plot-move-handle';
      moveEl.title = 'Drag to move entire plot anywhere in Thonglor';
      moveEl.innerHTML = '✥';

      const moveMarker = new maplibregl.Marker({
        element: moveEl,
        draggable: true,
      })
        .setLngLat(moveHandlePos)
        .addTo(map);

      moveMarker.on('dragstart', () => {
        isDraggingRef.current = true;
        const ll = moveMarker.getLngLat();
        dragPrevLngLatRef.current = [ll.lng, ll.lat];
        callbacksRef.current.onCommitHistorySnapshot();
      });

      moveMarker.on('drag', () => {
        const ll = moveMarker.getLngLat();
        const prev = dragPrevLngLatRef.current;
        if (prev) {
          const dLng = ll.lng - prev[0];
          const dLat = ll.lat - prev[1];
          dragPrevLngLatRef.current = [ll.lng, ll.lat];
          const acc = pendingMoveDeltaRef.current;
          if (acc) {
            acc.dLng += dLng;
            acc.dLat += dLat;
          } else {
            pendingMoveDeltaRef.current = { dLng, dLat };
          }
          scheduleDragFlush();
        }
      });

      moveMarker.on('dragend', () => {
        isDraggingRef.current = false;
        dragPrevLngLatRef.current = null;
        flushPendingDrag();
        if (filterThrottleTimerRef.current !== null) {
          window.clearTimeout(filterThrottleTimerRef.current);
          filterThrottleTimerRef.current = null;
        }
        const m = mapRef.current;
        if (m && styleReadyRef.current) {
          applyBuildingSiteFilter(
            m,
            plotRef.current.coordinates,
            envelopeRef.current.origin,
            clearExistingRef.current,
            selfIntersectingRef.current
          );
        }
      });

      centroidMarkerRef.current = moveMarker;
    }

    return () => {
      if (pendingDragRafRef.current !== null) {
        cancelAnimationFrame(pendingDragRafRef.current);
        pendingDragRafRef.current = null;
      }
      pendingVertexCoordsRef.current = null;
      pendingMoveDeltaRef.current = null;
    };
  }, [
    plot.id,
    plot.coordinates.length,
    mode,
    applyBuildingSiteFilter,
    flushPendingDrag,
    scheduleDragFlush,
  ]);

  useEffect(() => {
    const coords = plot.coordinates;
    if (coords.length < 3) return;
    hideHoverMidpoint();

    if (!isDraggingRef.current) {
      vertexMarkersRef.current.forEach((marker, idx) => {
        if (coords[idx]) marker.setLngLat(coords[idx]);
      });
      centroidMarkerRef.current?.setLngLat(
        computeInteriorHandleLngLat(coords, envelope.origin)
      );
    } else if (dragPrevLngLatRef.current) {
      vertexMarkersRef.current.forEach((marker, idx) => {
        if (coords[idx]) marker.setLngLat(coords[idx]);
      });
    } else {
      centroidMarkerRef.current?.setLngLat(
        computeInteriorHandleLngLat(coords, envelope.origin)
      );
    }
  }, [plot.coordinates, envelope.origin, hideHoverMidpoint]);

  useEffect(() => {
    if (flyToSignal === 0) return;
    applyCameraPreset('iso');
  }, [flyToSignal, applyCameraPreset]);

  const showFarCeiling =
    envelope.farReferenceHeightM > 1 &&
    envelope.farReferenceHeightM < envelope.maxEnvelopeHeightM - 4;
  const activeSwatch =
    viewportDisplay !== 'envelope-only' && activeConcept
      ? DESIGN_SWATCH_COLORS[activeConcept.id]
      : DESIGN_SWATCH_COLORS['max-yield'];
  const activeCameraPreset = isPlanMode
    ? 'top'
    : cameraPreset === 'top'
      ? 'iso'
      : cameraPreset;

  // Smoothly resize the WebGL canvas whenever the side panels are toggled.
  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      mapRef.current?.resize();
    });
    return () => cancelAnimationFrame(raf);
  }, [layoutKey]);

  return (
    <div className="map-wrapper">
      <div ref={containerRef} className="map-canvas" />

      {/* Plain-English Camera Presets HUD */}
      <div className="camera-hud">
        <button
          type="button"
          className={activeCameraPreset === 'top' ? 'cam-btn active' : 'cam-btn'}
          onClick={() => applyCameraPreset('top')}
          title="Top-down plan view (Key: 7)"
        >
          Top Plan <kbd>7</kbd>
        </button>
        <button
          type="button"
          className={
            activeCameraPreset === 'front' ? 'cam-btn active' : 'cam-btn'
          }
          onClick={() => applyCameraPreset('front')}
          title="Street-side view showing 2:1 sunlight slope (Key: 1)"
        >
          Street <kbd>1</kbd>
        </button>
        <button
          type="button"
          className={activeCameraPreset === 'iso' ? 'cam-btn active' : 'cam-btn'}
          onClick={() => applyCameraPreset('iso')}
          title="3D overview (Key: 3 or R)"
        >
          3D View <kbd>3</kbd>
        </button>
      </div>

      {isPlanMode && (
        <div className="plan-mode-pill" title="Zero-parallax 2D plan mode">
          2D Plan · Zero-Parallax
        </div>
      )}

      {/* Plain-English 3D Map Legend (Top-Left of Map) */}
      <div className={`map-legend ${legendOpen ? 'open' : 'collapsed'}`}>
        <button
          type="button"
          className="legend-title"
          onClick={() => setLegendOpen((open) => !open)}
          aria-expanded={legendOpen}
          title={legendOpen ? 'Collapse map key' : 'Expand map key'}
        >
          <span>Map Key</span>
          <span className="legend-caret">{legendOpen ? '▾' : '▸'}</span>
        </button>
        {legendOpen && (
          <>
            <div className="legend-row">
              <span
                className="swatch building"
                style={{
                  background: activeSwatch.bg,
                  borderColor: activeSwatch.border,
                }}
              />
              <span>Proposed Building</span>
            </div>
            <div className="legend-row">
              <span className="swatch envelope" />
              <span>Max Legal Space</span>
            </div>
            {showFarCeiling && (
              <div className="legend-row">
                <span
                  className="swatch"
                  style={{
                    background: 'transparent',
                    borderTop: '2.5px solid #7c3aed',
                    height: '3px',
                    borderRadius: 0,
                  }}
                />
                <span>FAR Ceiling</span>
              </div>
            )}
            <div className="legend-row">
              <span className="swatch sky" />
              <span>2:1 Sunlight Slope</span>
            </div>
            <div className="legend-row">
              <span
                className="swatch"
                style={{
                  background: 'rgba(245, 158, 11, 0.24)',
                  border: '1.5px dashed #b45309',
                }}
              />
              <span>Facing Road Corridor</span>
            </div>
            <div className="legend-row">
              <span
                className="swatch firelane"
                style={{ background: 'rgba(239, 68, 68, 0.30)' }}
              />
              <span>6m Setback &amp; Fire Access (MR 33)</span>
            </div>
            <div className="legend-row">
              <span className="swatch openspace" />
              <span>Unbuilt Open Land</span>
            </div>
          </>
        )}
      </div>

      {/* Spacebar Orbit Indicator */}
      {spaceOrbitActive && (
        <div className="map-mode-banner orbit-active">
          <strong>Orbit Mode:</strong> Drag mouse to rotate &amp; tilt 3D view
        </div>
      )}

      {mode === 'draw' && !spaceOrbitActive && (
        <div className="map-mode-banner interactive">
          <span>
            <strong>Draw Plot:</strong> Click corners on map ({draftCount} pts)
          </span>
          {draftCount >= 3 && (
            <button
              type="button"
              className="finish-draw-btn"
              onClick={finishActiveDraft}
            >
              Finish Plot
            </button>
          )}
          <button
            type="button"
            className="cancel-draw-btn"
            onClick={() => onChangeMode('orbit')}
          >
            Cancel
          </button>
        </div>
      )}

      {mode === 'pick-road' && !spaceOrbitActive && (
        <div className="map-mode-banner amber interactive">
          <span>
            <strong>Road Edges:</strong> Click any edge or <strong>+ Road</strong>{' '}
            pill to toggle street frontage
          </span>
          <button
            type="button"
            className="finish-draw-btn"
            onClick={() => onChangeMode('orbit')}
          >
            Done
          </button>
        </div>
      )}

      {mode === 'edit' && !spaceOrbitActive && (
        <div className="map-mode-banner interactive">
          <span>
            <strong>Edit Shape:</strong> Drag corners · Hover edge for + ·
            Right-click to delete
          </span>
          <button
            type="button"
            className="finish-draw-btn"
            onClick={() => onChangeMode('orbit')}
          >
            Done
          </button>
        </div>
      )}

      {/* Floating Viewport Switcher: Max Allowed Envelope vs Design 1 / 2 / 3 */}
      <div className="viewport-switcher">
        <button
          type="button"
          className={`vs-btn ${viewportDisplay === 'envelope-only' ? 'active env' : ''}`}
          onClick={() => onSelectViewportDisplay('envelope-only')}
        >
          <span className="vs-dot" style={{ backgroundColor: '#10b981' }} />
          Max Space Only
        </button>
        {concepts.map((c, idx) => (
          <button
            key={c.id}
            type="button"
            className={`vs-btn ${viewportDisplay === c.id ? 'active' : ''}`}
            onClick={() => onSelectViewportDisplay(c.id)}
          >
            <span
              className="vs-dot"
              style={{ backgroundColor: DESIGN_SWATCH_COLORS[c.id].bg }}
            />
            D{idx + 1}: {c.floorCount}F ·{' '}
            {Math.round(c.totalGfaSqm).toLocaleString()} m²
          </button>
        ))}
      </div>

      {/* Compact Shortcut Legend */}
      <div className="shortcut-hud">
        {mode === 'edit' ? (
          <>
            <span>Drag corners</span>
            <span>Hover edge <kbd>+</kbd></span>
            <span>Right-click: Del</span>
            <span><kbd>✥</kbd> Move</span>
            <span><kbd>Esc</kbd> Done</span>
          </>
        ) : (
          <>
            <span><kbd>Space</kbd>+Drag: Orbit</span>
            <span><kbd>⌘Z</kbd> Undo</span>
            <span><kbd>7</kbd> Plan</span>
            <span><kbd>1</kbd> Street</span>
            <span><kbd>3</kbd> 3D</span>
          </>
        )}
      </div>
    </div>
  );
};

function syncPlotEdgesOnMap(map: maplibregl.Map, plot: PlotInput): void {
  const src = map.getSource('plot-edges') as maplibregl.GeoJSONSource | undefined;
  if (!src) return;
  const coords = plot.coordinates;
  const n = coords.length;
  const roadSet = new Set(plot.roadEdgeIndices.map((i) => ((i % n) + n) % n));

  const features = coords.map((pt, i) => ({
    type: 'Feature' as const,
    properties: {
      edgeIndex: i,
      isRoad: roadSet.has(i),
    },
    geometry: {
      type: 'LineString' as const,
      coordinates: [pt, coords[(i + 1) % n]],
    },
  }));

  src.setData({ type: 'FeatureCollection', features });
}

function syncFacingRoadsOnMap(
  map: maplibregl.Map,
  envelope: EnvelopeResult
): void {
  const src = map.getSource('facing-roads-src') as
    | maplibregl.GeoJSONSource
    | undefined;
  if (!src) return;

  const features: GeoJSON.Feature[] = [];
  const isCornerPlot = envelope.skyPlanes.length > 1;

  for (const sp of envelope.skyPlanes) {
    const rw = Math.max(0.5, sp.roadWidthM);
    const [nx, ny] = sp.inwardNormal;
    const opp0: Vec2 = [sp.p0[0] - nx * rw, sp.p0[1] - ny * rw];
    const opp1: Vec2 = [sp.p1[0] - nx * rw, sp.p1[1] - ny * rw];

    const p0LL = localToLngLat(sp.p0, envelope.origin);
    const p1LL = localToLngLat(sp.p1, envelope.origin);
    const opp0LL = localToLngLat(opp0, envelope.origin);
    const opp1LL = localToLngLat(opp1, envelope.origin);

    features.push({
      type: 'Feature',
      properties: { kind: 'corridor' },
      geometry: {
        type: 'Polygon',
        coordinates: [[p0LL, opp0LL, opp1LL, p1LL, p0LL]],
      },
    });

    features.push({
      type: 'Feature',
      properties: { kind: 'opposite' },
      geometry: {
        type: 'LineString',
        coordinates: [opp0LL, opp1LL],
      },
    });

    const centerLocal: Vec2 = [
      0.5 * (sp.p0[0] + sp.p1[0]) - nx * (rw * 0.65),
      0.5 * (sp.p0[1] + sp.p1[1]) - ny * (rw * 0.65),
    ];
    const roadName = sp.roadName || 'Public Road';
    const shortRoadName = roadName.replace(/^Soi Sukhumvit\s+/i, 'Sukhumvit ');
    const badge = isCornerPlot && sp.isGoverningPlane ? ' · 2:1' : '';

    features.push({
      type: 'Feature',
      properties: {
        kind: 'label',
        governing: isCornerPlot && sp.isGoverningPlane,
        label: `${shortRoadName} · ${sp.roadWidthM}m${badge}`,
      },
      geometry: {
        type: 'Point',
        coordinates: localToLngLat(centerLocal, envelope.origin),
      },
    });
  }

  src.setData({ type: 'FeatureCollection', features });
}

function syncFireLaneOnMap(
  map: maplibregl.Map,
  envelope: EnvelopeResult,
  activeConcept: ConceptDesign | null,
  viewportDisplay: ViewportDisplayMode,
  showSetbackLines: boolean
): void {
  const src = map.getSource('fire-lane-src') as
    | maplibregl.GeoJSONSource
    | undefined;
  if (!src) return;

  if (
    !showSetbackLines ||
    envelope.plotLocal.length < 3 ||
    envelope.highRiseBuildable.length === 0
  ) {
    src.setData({ type: 'FeatureCollection', features: [] });
    return;
  }

  const activeMr33 =
    viewportDisplay === 'envelope-only'
      ? envelope.highRiseBuildable.length > 0
      : Boolean(
          activeConcept &&
            (activeConcept.isHighRise || activeConcept.isExtraLarge)
        );

  const outerCCW = ensureCCW(envelope.plotLocal);
  const outerRing = outerCCW.map((p) => localToLngLat(p, envelope.origin));
  if (outerRing.length > 0) outerRing.push(outerRing[0]);

  const holeRings: LngLat[][] = [];
  const features: GeoJSON.Feature[] = [];

  for (const hr of envelope.highRiseBuildable) {
    if (hr.length < 3) continue;
    const hrCCW = ensureCCW(hr);
    // GeoJSON RFC 7946 holes use opposite (CW) winding
    const hole = [...hrCCW]
      .reverse()
      .map((p) => localToLngLat(p, envelope.origin));
    if (hole.length > 0) hole.push(hole[0]);
    holeRings.push(hole);

    // Offset slightly outward (+0.35m) so the dashed crimson stroke sits cleanly outside Floor 1 walls
    const boundaryRing = bufferRingOutwardM(hrCCW, 0.35);
    const lineCoords = boundaryRing.map((p) =>
      localToLngLat(p, envelope.origin)
    );
    if (lineCoords.length > 0) lineCoords.push(lineCoords[0]);

    features.push({
      type: 'Feature',
      properties: { kind: 'line', active: activeMr33 },
      geometry: {
        type: 'LineString',
        coordinates: lineCoords,
      },
    });
  }

  features.unshift({
    type: 'Feature',
    properties: { kind: 'fill', active: activeMr33 },
    geometry: {
      type: 'Polygon',
      coordinates: [outerRing, ...holeRings],
    },
  });

  // Place "6m FIRE LANE" label along the longest outer fire-lane edge
  const candidateEdges: { a: Vec2; b: Vec2; len: number; midOut: Vec2 }[] = [];
  for (const hr of envelope.highRiseBuildable) {
    const hrCCW = ensureCCW(hr);
    const m = hrCCW.length;
    for (let i = 0; i < m; i++) {
      const a = hrCCW[i];
      const b = hrCCW[(i + 1) % m];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len = Math.hypot(dx, dy);
      if (len < 6) continue;
      // Right-hand normal of CCW edge points outward into the 6m fire-lane band
      const outX = dy / len;
      const outY = -dx / len;
      const midOut: Vec2 = [
        0.5 * (a[0] + b[0]) + outX * 3.0,
        0.5 * (a[1] + b[1]) + outY * 3.0,
      ];
      candidateEdges.push({
        a: [a[0] + outX * 3.0, a[1] + outY * 3.0],
        b: [b[0] + outX * 3.0, b[1] + outY * 3.0],
        len,
        midOut,
      });
    }
  }
  candidateEdges.sort((x, y) => y.len - x.len);
  const chosenEdge =
    candidateEdges.find(
      (e) =>
        pointInPolygon(e.midOut, outerCCW) &&
        !envelope.highRiseBuildable.some((r) => pointInPolygon(e.midOut, r))
    ) ?? candidateEdges[0];

  if (chosenEdge) {
    const labelA: Vec2 = [
      chosenEdge.a[0] + (chosenEdge.b[0] - chosenEdge.a[0]) * 0.12,
      chosenEdge.a[1] + (chosenEdge.b[1] - chosenEdge.a[1]) * 0.12,
    ];
    const labelB: Vec2 = [
      chosenEdge.a[0] + (chosenEdge.b[0] - chosenEdge.a[0]) * 0.88,
      chosenEdge.a[1] + (chosenEdge.b[1] - chosenEdge.a[1]) * 0.88,
    ];
    features.push({
      type: 'Feature',
      properties: { kind: 'label', active: activeMr33 },
      geometry: {
        type: 'LineString',
        coordinates: [
          localToLngLat(labelA, envelope.origin),
          localToLngLat(labelB, envelope.origin),
        ],
      },
    });
  }

  src.setData({ type: 'FeatureCollection', features });
}

function syncDraftOnMap(map: maplibregl.Map, pts: LngLat[]): void {
  const src = map.getSource('draft-plot') as maplibregl.GeoJSONSource | undefined;
  if (!src) return;
  const features: GeoJSON.Feature[] = pts.map((p) => ({
    type: 'Feature',
    properties: {},
    geometry: { type: 'Point', coordinates: p },
  }));
  if (pts.length >= 2) {
    features.push({
      type: 'Feature',
      properties: {},
      geometry: { type: 'LineString', coordinates: [...pts, pts[0]] },
    });
  }
  src.setData({ type: 'FeatureCollection', features });
}
