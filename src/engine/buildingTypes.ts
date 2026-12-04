import type {
  BuildingTypeId,
  BuildingTypeSpec,
  PlotInput,
  RoadFrontageEdge,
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
    efficiencyRatio: 0.8,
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
