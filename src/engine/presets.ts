import { autoDetectRoadContext } from './roadDetector';
import type { LngLat, PlotInput } from './types';

function makeVerifiedPlot(
  id: string,
  name: string,
  subtitle: string,
  coordinates: LngLat[],
  buildingType: PlotInput['buildingType'] = 'condo',
  farBonus = { publicPlaza: false, detentionPond: false }
): PlotInput {
  const detected = autoDetectRoadContext(coordinates);
  return {
    id,
    name,
    subtitle,
    coordinates,
    roadEdgeIndices: detected.roadEdgeIndices,
    roadFrontages: detected.frontages,
    roadWidthM: detected.roadWidthM,
    roadName: detected.roadName,
    roadAutoDetected: true,
    buildingType,
    farBonus,
    hasSideOpenings: true,
  };
}

/**
 * 4 REAL, verified OpenStreetMap land parcels in Bangkok Zone ย.9 (Thonglor / Watthana).
 * Every polygon sits strictly off public roads and auto-detects single or multi-road corner frontages.
 */
export const PRESET_PLOTS: PlotInput[] = [
  makeVerifiedPlot(
    'thonglor-nikko-site',
    'Thonglor South · Stepped Lot',
    'Soi Sukhumvit 55 (18m) · 114m to BTS Thong Lo',
    [
      [100.579198, 13.725249],
      [100.579042, 13.725274],
      [100.579061, 13.725475],
      [100.578459, 13.725567],
      [100.578373, 13.725063],
      [100.578925, 13.724975],
      [100.578943, 13.725086],
      [100.579164, 13.725051],
    ],
    'condo'
  ),
  makeVerifiedPlot(
    'thonglor-staybridge-l',
    'Thonglor Mid · Corner L-Plot',
    'Corner of Soi 55 (18m) & Soi 5 (8m) · 492m to BTS',
    [
      [100.580614, 13.728139],
      [100.580117, 13.728166],
      [100.58013, 13.7284],
      [100.580548, 13.728378],
      [100.580542, 13.728265],
      [100.580621, 13.728261],
    ],
    'condo'
  ),
  makeVerifiedPlot(
    'thonglor-soi10-parcel',
    'Thonglor Soi 10 · Mid-Soi Lot',
    'Soi Thong Lo 10 (12m) · 971m from BTS (>500m)',
    [
      [100.582162, 13.732331],
      [100.582563, 13.73217],
      [100.582496, 13.731995],
      [100.582089, 13.732159],
    ],
    'condo'
  ),
  makeVerifiedPlot(
    'thonglor-renu-uplot',
    'Soi Renu · Narrow 8m U-Plot',
    'Soi Renu (8m) · High-Rise Blocked (<23m)',
    [
      [100.578879, 13.73235],
      [100.578431, 13.732397],
      [100.578469, 13.732734],
      [100.578917, 13.732686],
      [100.578903, 13.732569],
      [100.578643, 13.732596],
      [100.578629, 13.732468],
      [100.578889, 13.732441],
    ],
    'condo'
  ),
];
