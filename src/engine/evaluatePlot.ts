import { generateConceptDesigns } from './concepts';
import { computeLegalEnvelope } from './envelope';
import { ensureCCW, hasSelfIntersection } from './polygon';
import { BTS_THONG_LO, ringLngLatToLocal } from './projection';
import { evaluateBangkokZoneY9Rules } from './regulations';
import { autoDetectRoadContext, type AutoRoadDetection } from './roadDetector';
import type {
  ConceptDesign,
  EnvelopeResult,
  PlotInput,
  ZoningRulesResult,
} from './types';

export interface PlotEvaluationResult {
  roadDetection: AutoRoadDetection;
  rules: ZoningRulesResult;
  envelope: EnvelopeResult;
  concepts: ConceptDesign[];
  selfIntersecting: boolean;
}

export function evaluatePlotPipeline(plot: PlotInput): PlotEvaluationResult {
  const origin = plot.coordinates[0] ?? BTS_THONG_LO;
  const rawLocal = ringLngLatToLocal(plot.coordinates, origin);
  const plotLocal = ensureCCW(rawLocal);
  const si = plot.coordinates.length < 3 || hasSelfIntersection(rawLocal);
  const rd = autoDetectRoadContext(plot.coordinates);

  if (si) {
    const safeRules: ZoningRulesResult = {
      zoneCode: 'ย.9',
      zoneName: 'Zone ย.9 — Thonglor / Watthana (invalid boundary)',
      plotAreaSqm: 0,
      plotPerimeterM: 0,
      roadFrontageM: 0,
      nearestBtsName: 'BTS Thong Lo (E6)',
      distanceToBtsM: 0,
      minDistanceToBtsM: 0,
      maxDistanceToBtsM: 0,
      withinBts500m: false,
      straddlesBts500m: false,
      cornerWiderRoadRuleActive: false,
      cornerSplayRequired: false,
      baseFar: 0,
      farBonusPct: 0,
      effectiveFar: 0,
      farMaxGfaSqm: 0,
      effectiveMaxGfaSqm: 0,
      gfaCapReason: null,
      minOsrPctOfGfa: 0,
      minOpenSpacePctOfPlot: 0,
      maxGroundFootprintSqm: 0,
      highRiseAllowed: false,
      highRiseBlockReason: null,
      extraLargeAllowed: false,
      extraLargeBlockReason: null,
      statutoryHeightCapM: null,
      standardFrontSetbackM: 0,
      setbackTiers: [],
      parkingRuleText: '—',
      advisories: [
        'Boundary edges cross each other — untangle corners to compute valid land area and zoning rules.',
      ],
      citations: [],
    };
    const pausedEnvelope: EnvelopeResult = {
      origin,
      plotLocal,
      groundBuildable: [],
      midBuildable: [],
      highRiseBuildable: [],
      slices: [],
      lowRiseSlices: [],
      maxEnvelopeHeightM: 0,
      farReferenceHeightM: 0,
      maxEnvelopeVolumeM3: 0,
      maxGroundEnvelopeAreaSqm: 0,
      highRiseMinWidthM: 0,
      highRiseFootprintCollapsed: false,
      geometricCapacityGfaSqm: 0,
      skyPlanes: [],
      bindingConstraint: 'SETBACK_COLLAPSE',
    };
    return {
      roadDetection: rd,
      rules: safeRules,
      envelope: pausedEnvelope,
      concepts: [],
      selfIntersecting: true,
    };
  }

  const r = evaluateBangkokZoneY9Rules(plot);
  const env = computeLegalEnvelope(plot, r);
  const c = generateConceptDesigns(plot, r, env);
  return {
    roadDetection: rd,
    rules: r,
    envelope: env,
    concepts: c,
    selfIntersecting: false,
  };
}
