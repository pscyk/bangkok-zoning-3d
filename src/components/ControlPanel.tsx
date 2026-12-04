import React, { useState } from 'react';
import {
  AlertTriangle,
  Building2,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  Layers,
  MapPin,
  PenTool,
  RotateCcw,
  Route,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import type { AutoRoadDetection } from '../engine/roadDetector';
import { BUILDING_TYPES, getResolvedFrontages } from '../engine/buildingTypes';
import type {
  BuildingTypeId,
  ParkingSystemType,
  PlotInput,
} from '../engine/types';
import type { SceneLayerVisibility } from '../map/threeEnvelope';

interface ControlPanelProps {
  myPlots: PlotInput[];
  activePlot: PlotInput;
  roadDetection: AutoRoadDetection;
  visibility: SceneLayerVisibility;
  clearExistingBuildings: boolean;
  isDrawing: boolean;
  isPickingRoad: boolean;
  onSelectPlot: (plot: PlotInput) => void;
  onDeleteCustomPlot: (id: string) => void;
  onStartDrawPlot: () => void;
  onTogglePickRoad: () => void;
  onChangeBuildingType: (type: BuildingTypeId) => void;
  onChangeStreetWidth: (roadName: string, widthM: number) => void;
  onResetRoadAuto: () => void;
  onToggleFarBonus: (key: 'publicPlaza' | 'detentionPond') => void;
  onToggleSideOpenings: () => void;
  onChangeTargetUnitArea: (sqm: number) => void;
  onChangeParkingSystem: (system: ParkingSystemType) => void;
  onToggleVisibility: (key: keyof SceneLayerVisibility) => void;
  onToggleClearSite: () => void;
}

const ROAD_PRESETS = [6, 8, 10, 12, 18, 30];
const UNIT_SIZE_PRESETS = [35, 50, 75];

const LAYER_COLORS: Record<
  'showConcept' | 'showEnvelope' | 'showSkyPlane' | 'showSetbackLines',
  string
> = {
  showConcept: '#3b82f6',
  showEnvelope: '#10b981',
  showSkyPlane: '#f59e0b',
  showSetbackLines: '#16a34a',
};

export const ControlPanel: React.FC<ControlPanelProps> = React.memo(({
  myPlots,
  activePlot,
  roadDetection,
  visibility,
  clearExistingBuildings,
  isDrawing,
  isPickingRoad,
  onSelectPlot,
  onDeleteCustomPlot,
  onStartDrawPlot,
  onTogglePickRoad,
  onChangeBuildingType,
  onChangeStreetWidth,
  onResetRoadAuto,
  onToggleFarBonus,
  onToggleSideOpenings,
  onChangeTargetUnitArea,
  onChangeParkingSystem,
  onToggleVisibility,
  onToggleClearSite,
}) => {
  const [showAdvanced, setShowAdvanced] = useState(false);

  // Group resolved frontages by distinct street name so corner plots can override EVERY road independently
  const frontages = getResolvedFrontages(activePlot);
  const streetMap = new Map<
    string,
    { roadName: string; roadWidthM: number; edgeCount: number }
  >();
  for (const f of frontages) {
    const existing = streetMap.get(f.roadName);
    if (!existing) {
      streetMap.set(f.roadName, {
        roadName: f.roadName,
        roadWidthM: f.roadWidthM,
        edgeCount: 1,
      });
    } else {
      existing.edgeCount += 1;
      existing.roadWidthM = Math.max(existing.roadWidthM, f.roadWidthM);
    }
  }
  const distinctStreets = Array.from(streetMap.values());
  const isCornerPlot = distinctStreets.length > 1 || frontages.length > 1;
  const maxStreetWidth =
    distinctStreets.length > 0
      ? Math.max(...distinctStreets.map((s) => s.roadWidthM))
      : activePlot.roadWidthM;
  const minStreetWidth =
    distinctStreets.length > 0
      ? Math.min(...distinctStreets.map((s) => s.roadWidthM))
      : activePlot.roadWidthM;

  const spec = BUILDING_TYPES[activePlot.buildingType];
  const activeUnitArea = activePlot.targetUnitAreaSqm ?? spec.avgUnitArea;
  const activeParkingSystem: ParkingSystemType =
    activePlot.parkingSystem ?? 'conventional';
  const showUnitSizeControls =
    activePlot.buildingType === 'condo' || activePlot.buildingType === 'hotel';
  const showParkingControls = activePlot.buildingType !== 'townhouse';

  return (
    <aside className="panel panel-left">
      {/* 1. My Plots */}
      <section className="panel-section">
        <div className="section-header">
          <MapPin size={14} />
          <span>My Plots</span>
          <button
            type="button"
            className={`add-plot-btn ${isDrawing ? 'active' : ''}`}
            onClick={onStartDrawPlot}
            title="Draw a new custom plot on the Thonglor map"
          >
            <PenTool size={11} />
            <span>{isDrawing ? 'Drawing…' : '+ New Plot'}</span>
          </button>
        </div>

        <div className="preset-list">
          {myPlots.map((p) => {
            const isActive = activePlot.id === p.id;
            return (
              <div
                key={p.id}
                className={`preset-card-wrap ${isActive ? 'active' : ''}`}
              >
                <button
                  type="button"
                  className={`preset-card ${isActive ? 'active' : ''}`}
                  onClick={() => onSelectPlot(p)}
                >
                  <div className="preset-top-row">
                    <span className="preset-name">{p.name}</span>
                    <span className="road-pill">{p.roadWidthM}m</span>
                  </div>
                  <div className="preset-sub">{p.subtitle}</div>
                </button>
                {p.isCustom && (
                  <button
                    type="button"
                    className="delete-plot-btn"
                    onClick={() => onDeleteCustomPlot(p.id)}
                    title="Remove custom plot"
                  >
                    <Trash2 size={12} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* 2. Building Type + Feasibility Unit/Parking Controls */}
      <section className="panel-section">
        <div className="section-header">
          <Building2 size={14} />
          <span>Building Type</span>
        </div>
        <div className="type-grid">
          {(Object.keys(BUILDING_TYPES) as BuildingTypeId[]).map((id) => {
            const itemSpec = BUILDING_TYPES[id];
            return (
              <button
                key={id}
                type="button"
                className={`type-pill ${activePlot.buildingType === id ? 'active' : ''}`}
                onClick={() => onChangeBuildingType(id)}
                title={itemSpec.shortDesc}
              >
                <span
                  className="type-dot"
                  style={{ backgroundColor: itemSpec.accentHex }}
                />
                <span className="type-label">{itemSpec.label}</span>
              </button>
            );
          })}
        </div>

        {(showUnitSizeControls || showParkingControls) && (
          <div className="feasibility-subbox">
            {showUnitSizeControls && (
              <div className="subcontrol-block">
                <div className="rw-label">
                  <span>
                    Target {activePlot.buildingType === 'hotel' ? 'Room' : 'Unit'}{' '}
                    Size
                  </span>
                  <span className="mono-badge">{activeUnitArea} m²</span>
                </div>
                <div className="road-presets">
                  {UNIT_SIZE_PRESETS.map((sz) => (
                    <button
                      key={sz}
                      type="button"
                      className={`chip-btn ${activeUnitArea === sz ? 'active' : ''}`}
                      onClick={() => onChangeTargetUnitArea(sz)}
                    >
                      {sz} m²
                    </button>
                  ))}
                </div>
                <div className="hint-text compact">
                  {activePlot.buildingType === 'condo'
                    ? '≥60m² = 1 car/unit (BMA 2544) · ≥80 units = EIA'
                    : '≥80 keys or ≥4,000 m² triggers ONEP EIA'}
                </div>
              </div>
            )}

            {showParkingControls && (
              <div className="subcontrol-block">
                <div className="rw-label">
                  <span>Parking System</span>
                  <span className="mono-badge">
                    {activeParkingSystem === 'automated'
                      ? '~20 m²/car'
                      : '~30 m²/car'}
                  </span>
                </div>
                <div className="segmented-toggle">
                  <button
                    type="button"
                    className={`seg-btn ${activeParkingSystem === 'conventional' ? 'active' : ''}`}
                    onClick={() => onChangeParkingSystem('conventional')}
                  >
                    Ramp ~30m²/car
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${activeParkingSystem === 'automated' ? 'active' : ''}`}
                    onClick={() => onChangeParkingSystem('automated')}
                  >
                    Auto ~20m²/car
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* 3. Facing Road(s) & Per-Street Width Editor (Auto-detected + Corner Lot Support) */}
      <section className="panel-section">
        <div className="section-header">
          <Route size={14} />
          <span>Facing Road{isCornerPlot ? 's' : ''}</span>
          <span
            className={`auto-tag ${activePlot.roadAutoDetected !== false ? 'auto' : 'manual'}`}
          >
            {activePlot.roadAutoDetected !== false ? 'AUTO' : 'MANUAL'}
          </span>
        </div>

        <div className="road-auto-card">
          <div className="corner-road-list">
            {distinctStreets.map((st) => {
              const isGoverning =
                distinctStreets.length > 1 &&
                maxStreetWidth > minStreetWidth &&
                st.roadWidthM === maxStreetWidth;
              return (
                <div key={st.roadName} className="corner-road-editor">
                  <div className="corner-road-item">
                    <span className="road-auto-name" title={st.roadName}>
                      {st.roadName}
                    </span>
                    <span className="corner-road-badges">
                      {isGoverning && (
                        <span
                          className="governing-tag"
                          title="MR 55 Cl. 46: Wider road governs 2:1 slope"
                        >
                          Primary
                        </span>
                      )}
                      <span className="road-pill">{st.roadWidthM}m</span>
                    </span>
                  </div>
                  <div className="road-presets street-width-chips">
                    {ROAD_PRESETS.map((w) => (
                      <button
                        key={w}
                        type="button"
                        className={`chip-btn ${st.roadWidthM === w ? 'active' : ''}`}
                        onClick={() => onChangeStreetWidth(st.roadName, w)}
                        title={`Set ${st.roadName} width to ${w}m`}
                      >
                        {w}m
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>

          {distinctStreets.length > 1 && (
            <div className="hint-text compact">
              Governing width: <strong>{activePlot.roadWidthM}m</strong> (wider
              corner road governs up to 60m)
            </div>
          )}

          <div className="road-action-row">
            <button
              type="button"
              className={`road-edit-btn ${isPickingRoad ? 'active' : ''}`}
              onClick={onTogglePickRoad}
              title="Click edges on the map to add or remove corner road frontages"
            >
              {isPickingRoad
                ? 'Done Picking Edges'
                : isCornerPlot
                  ? `Corner Edges (${frontages.length})`
                  : 'Edit / Corner Edges'}
            </button>
            {activePlot.roadAutoDetected === false && (
              <button
                type="button"
                className="reset-auto-btn"
                onClick={onResetRoadAuto}
                title="Re-detect facing road(s) & widths from real map location"
              >
                <RotateCcw size={11} />
                <span>Auto</span>
              </button>
            )}
          </div>
        </div>

        {roadDetection.outOfZoneBounds && (
          <div className="road-bounds-warn">
            <AlertTriangle size={14} />
            <span>
              Outside Thonglor Zone ย.9 road dataset — verify road width
              manually.
            </span>
          </div>
        )}

        {roadDetection.overlapsRoad && (
          <div className="road-overlap-warn">
            <AlertTriangle size={14} />
            <span>
              Plot overlaps <strong>{roadDetection.overlappingRoadName}</strong>.
              Drag vertices or ✥ handle off the road.
            </span>
          </div>
        )}
      </section>

      {/* 4. Collapsible FAR Bonuses & Building Options */}
      <section className="panel-section">
        <button
          type="button"
          className="collapse-toggle"
          onClick={() => setShowAdvanced((s) => !s)}
        >
          <SlidersHorizontal size={13} />
          <span>FAR Bonuses &amp; Building Options</span>
          {showAdvanced ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>

        {showAdvanced && (
          <div className="advanced-body">
            <label className="check-row">
              <input
                type="checkbox"
                checked={activePlot.farBonus.publicPlaza}
                onChange={() => onToggleFarBonus('publicPlaza')}
              />
              <div>
                <div className="check-title">+10% Public Plaza Bonus</div>
                <div className="check-sub">
                  BMA 2556 Cl. 53–55 (requires BMA approval)
                </div>
              </div>
            </label>
            <label className="check-row">
              <input
                type="checkbox"
                checked={activePlot.farBonus.detentionPond}
                onChange={() => onToggleFarBonus('detentionPond')}
              />
              <div>
                <div className="check-title">+10% Rain Detention Basin</div>
                <div className="check-sub">
                  BMA 2556 Cl. 53–55 (requires BMA approval)
                </div>
              </div>
            </label>
            <label className="check-row">
              <input
                type="checkbox"
                checked={activePlot.hasSideOpenings}
                onChange={onToggleSideOpenings}
              />
              <div>
                <div className="check-title">Side Windows / Balconies</div>
                <div className="check-sub">
                  2m/3m openings vs 1m/2m blank wall (BMA Cl. 55)
                </div>
              </div>
            </label>
            <div className="advanced-note">
              FAR bonuses are optional BMA incentives (Cl. 53–55) requiring
              formal deeded public plaza / detention basin approval — off by
              default.
            </div>
          </div>
        )}
      </section>

      {/* 5. 3D Visual Layers */}
      <section className="panel-section panel-grow">
        <div className="section-header">
          <Layers size={14} />
          <span>3D Visual Layers</span>
        </div>
        <div className="overlay-grid">
          {(
            [
              ['showConcept', 'Building Mass'],
              ['showEnvelope', 'Max Envelope'],
              ['showSkyPlane', '2:1 Slope'],
              ['showSetbackLines', 'Setbacks & Open'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`overlay-btn ${visibility[key] ? 'active' : ''}`}
              onClick={() => onToggleVisibility(key)}
            >
              <span
                className="layer-dot"
                style={{ backgroundColor: LAYER_COLORS[key] }}
              />
              <span>{label}</span>
            </button>
          ))}
          <button
            type="button"
            className={`overlay-btn overlay-btn-wide clear-site-toggle ${clearExistingBuildings ? 'active' : ''}`}
            onClick={onToggleClearSite}
            title="Hide existing OSM buildings inside the plot to simulate a cleared demolition site"
          >
            {clearExistingBuildings ? <EyeOff size={12} /> : <Eye size={12} />}
            <span>Clear Existing Site</span>
            <span
              className={`onoff-pill ${clearExistingBuildings ? 'on' : 'off'}`}
            >
              {clearExistingBuildings ? 'On' : 'Off'}
            </span>
          </button>
        </div>
      </section>
    </aside>
  );
});
