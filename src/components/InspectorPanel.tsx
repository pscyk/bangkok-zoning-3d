import React, { useState } from 'react';
import {
  AlertTriangle,
  Box,
  CheckCircle2,
  FileText,
  Info,
  Layers,
  ListChecks,
  Scale,
  TrainFront,
  XCircle,
} from 'lucide-react';
import { BUILDING_TYPES } from '../engine/buildingTypes';
import type {
  ConceptDesign,
  ConceptId,
  EnvelopeResult,
  FloorPlate,
  PlotInput,
  ZoningRulesResult,
} from '../engine/types';
import type { ViewportDisplayMode } from '../map/BangkokMap3D';

interface InspectorPanelProps {
  plot: PlotInput;
  rules: ZoningRulesResult;
  envelope: EnvelopeResult;
  concepts: ConceptDesign[];
  selectedConceptId: ConceptId;
  viewportDisplay: ViewportDisplayMode;
  selfIntersecting?: boolean;
  onSelectConcept: (id: ConceptId) => void;
  onSelectViewportDisplay: (mode: ViewportDisplayMode) => void;
}

const CONCEPT_ACCENTS: Record<ConceptId, string> = {
  'max-yield': '#2563eb',
  'balanced-terrace': '#ea580c',
  'boutique-plaza': '#6366f1',
};

function formatThaiLandArea(sqm: number): {
  totalWah: number;
  raiNganWah: string;
} {
  const totalWah = Math.round(sqm / 4);
  const rai = Math.floor(totalWah / 400);
  const remAfterRai = totalWah - rai * 400;
  const ngan = Math.floor(remAfterRai / 100);
  const wah = remAfterRai - ngan * 100;
  return {
    totalWah,
    raiNganWah: `${rai}-${ngan}-${wah} Rai`,
  };
}

function getFloorUseBadge(
  use: FloorPlate['use'],
  parkingLabel?: string
): { label: string; className: string } {
  switch (use) {
    case 'parking':
      return { label: parkingLabel ?? 'PKG', className: 'parking' };
    case 'podium':
      return { label: 'POD', className: 'podium' };
    case 'amenity':
      return { label: 'AMN', className: 'amenity' };
    case 'retail':
      return { label: 'RET', className: 'retail' };
    case 'office':
      return { label: 'OFC', className: 'office' };
    case 'hotel':
      return { label: 'HTL', className: 'hotel' };
    case 'residential':
    case 'tower':
    default:
      return { label: 'RES', className: 'residential' };
  }
}

export const InspectorPanel: React.FC<InspectorPanelProps> = React.memo(({
  plot,
  rules,
  envelope,
  concepts,
  selectedConceptId,
  viewportDisplay,
  selfIntersecting = false,
  onSelectConcept,
  onSelectViewportDisplay,
}) => {
  const [tab, setTab] = useState<'summary' | 'checklist' | 'floors' | 'rules'>(
    'summary'
  );
  const activeConcept =
    concepts.find((c) => c.id === selectedConceptId) ?? concepts[0] ?? null;
  const spec = BUILDING_TYPES[plot.buildingType];
  const thaiLand = formatThaiLandArea(rules.plotAreaSqm);

  const bindingLabel: Record<EnvelopeResult['bindingConstraint'], string> = {
    FAR: 'Max Floor Area (FAR 7:1)',
    SKY_PLANE: '2:1 Sunlight Slope',
    HEIGHT_CAP: 'Height Cap (<23m / 15m)',
    SETBACK_COLLAPSE: 'Setbacks Exceed Plot Width',
    HIGH_RISE_FOOTPRINT_COLLAPSE: 'High-Rise Footprint Collapsed',
    GFA_CAP: 'Zone ย.9 Road / BTS Cap',
    OSR: 'Open Space Ratio (OSR)',
  };

  const tier0 = rules.setbackTiers[0];
  const tier1 = rules.setbackTiers[1];
  const tier2 = rules.setbackTiers[2];

  // Map parking floors bottom-to-top to P1, P2, ...
  const parkingBadgeByFloor = new Map<number, string>();
  if (activeConcept) {
    let pIdx = 0;
    for (const f of activeConcept.floors) {
      if (f.use === 'parking') {
        pIdx += 1;
        parkingBadgeByFloor.set(f.floorNumber, `P${pIdx}`);
      }
    }
  }

  const parkingLabel =
    (plot.parkingSystem ?? 'conventional') === 'automated'
      ? 'Auto ~20m²/car'
      : 'Ramp ~30m²/car';

  const activeFailCount =
    activeConcept?.checks.filter(
      (ch) => (ch.status ?? (ch.passed ? 'pass' : 'fail')) === 'fail'
    ).length ?? 0;
  const activeVerifyCount =
    activeConcept?.checks.filter((ch) => ch.status === 'verify').length ?? 0;

  const totalGfa = activeConcept?.totalGfaSqm ?? 0;
  const nsaSqm = activeConcept?.netSaleableSqm ?? 0;
  const parkingSqm = activeConcept?.parkingAreaSqm ?? 0;
  const fittingCount = concepts.filter((c) => c.allPassed).length;
  const coreSqm = Math.max(
    0,
    (activeConcept?.habitableGfaSqm ?? 0) - nsaSqm
  );
  const pctOfGfa = (value: number) =>
    totalGfa > 0 ? Math.max(0, (value / totalGfa) * 100) : 0;

  return (
    <aside className="panel panel-right">
      {/* 1. Applicable Rules Summary */}
      <section className="panel-section">
        <div className="rules-head">
          <div className="rules-head-title">
            <Scale size={13} />
            <span>Applicable Rules · Zone ย.9</span>
          </div>
          <div className="land-area-bar">
            {selfIntersecting ? (
              <span className="land-area-invalid">Invalid boundary</span>
            ) : (
              <>
                <span className="land-area-sqm">
                  {Math.round(rules.plotAreaSqm).toLocaleString('en-US')} m²
                </span>
                <span className="land-area-sep">·</span>
                <span className="land-area-wah">
                  {thaiLand.totalWah.toLocaleString('en-US')} ตร.ว.
                </span>
                <span className="land-area-rai">({thaiLand.raiNganWah})</span>
              </>
            )}
          </div>
        </div>

        <div className="rules-summary-grid">
          <div
            className="rs-cell"
            title="Floor Area Ratio (FAR): maximum total enclosed floor area divided by land area"
          >
            <div className="rs-label">Max GFA (FAR)</div>
            <div className="rs-val">
              {Math.round(rules.effectiveMaxGfaSqm).toLocaleString('en-US')} m²
            </div>
            <div className="rs-sub">
              FAR {rules.effectiveFar}:1 ({rules.effectiveFar}× land)
            </div>
          </div>

          <div
            className="rs-cell"
            title="Open Space Ratio (OSR): required unbuilt ground open space as % of total floor area (BMA 2556)"
          >
            <div className="rs-label">Open Space</div>
            <div className="rs-val">≥ {rules.minOpenSpacePctOfPlot}%</div>
            <div className="rs-sub">
              OSR ≥ {rules.minOsrPctOfGfa}% of floor area
            </div>
          </div>

          <div className="rs-cell">
            <div className="rs-label">Setbacks</div>
            <div className="rs-val">
              {tier0?.frontSetbackM ?? 0}m / {tier0?.sideRearSetbackM ?? 2}–
              {tier2 ? '6' : (tier1?.sideRearSetbackM ?? 3)}m
            </div>
            <div className="rs-sub">
              {tier2
                ? '2m (≤9m) · 3m (9–23m) · 6m (≥23m)'
                : `${tier0?.sideRearSetbackM ?? 2}m (≤9m) · ${tier1?.sideRearSetbackM ?? 3}m (>9m)`}
            </div>
          </div>

          <div className="rs-cell">
            <div className="rs-label">High-Rise</div>
            <div
              className={`rs-val ${rules.highRiseAllowed ? 'ok-text' : 'warn-text'}`}
            >
              {rules.highRiseAllowed
                ? 'Yes (≥ 23m)'
                : `No (≤ ${rules.statutoryHeightCapM}m)`}
            </div>
            <div className="rs-sub">
              Frontage {rules.roadFrontageM.toFixed(0)}m · 2:1 slope
            </div>
          </div>
        </div>

        <div
          className={`bts-strip ${
            rules.straddlesBts500m
              ? 'straddle'
              : rules.withinBts500m
                ? 'inside'
                : 'outside'
          }`}
          title={`Closest parcel edge: ${Math.round(rules.minDistanceToBtsM)}m · parcel centroid: ${Math.round(rules.distanceToBtsM)}m`}
        >
          <TrainFront size={13} />
          <span>
            {rules.straddlesBts500m ? (
              <>
                <strong>
                  {Math.round(rules.minDistanceToBtsM)}–
                  {Math.round(rules.maxDistanceToBtsM)}m
                </strong>{' '}
                to {rules.nearestBtsName || 'BTS Thong Lo (E6)'} · Straddles
                500m TOD line — verify with BMA
              </>
            ) : (
              <>
                <strong>{Math.round(rules.minDistanceToBtsM)}m</strong> to{' '}
                {rules.nearestBtsName || 'BTS Thong Lo (E6)'} ·{' '}
                {rules.withinBts500m
                  ? 'Inside 500m BTS TOD Zone'
                  : 'Outside 500m BTS Zone (stricter road caps)'}
              </>
            )}
          </span>
        </div>

        {rules.cornerWiderRoadRuleActive && (
          <div className="corner-rule-strip">
            <span className="law-chip">MR 55 Cl. 46</span>
            <span>
              Corner plot: wider road governs 2:1 slope
              {rules.cornerSplayRequired ? ' · 4m splay (Cl. 5)' : ''}
            </span>
          </div>
        )}

        {(rules.gfaCapReason || rules.highRiseBlockReason) && (
          <div className="alert-strip">
            <AlertTriangle size={13} />
            <span>{rules.highRiseBlockReason ?? rules.gfaCapReason}</span>
          </div>
        )}

        {rules.advisories.length > 0 && (
          <button
            type="button"
            className="advisory-link-pill"
            onClick={() => setTab('rules')}
          >
            <Info size={12} />
            <span>
              {rules.advisories.length} Architect &amp; Dealer Notes
            </span>
            <span className="advisory-link-arrow">View in Law →</span>
          </button>
        )}
      </section>

      {/* 2. Max Allowed Building Space */}
      <section className="panel-section">
        <div className="max-space-card">
          <div className="max-space-head">
            <div className="max-space-title">
              <Box size={14} />
              <span>Max Allowed Building Space</span>
            </div>
            <button
              type="button"
              className={`env-toggle-btn ${viewportDisplay === 'envelope-only' ? 'active' : ''}`}
              disabled={selfIntersecting}
              onClick={() =>
                onSelectViewportDisplay(
                  viewportDisplay === 'envelope-only'
                    ? selectedConceptId
                    : 'envelope-only'
                )
              }
            >
              {viewportDisplay === 'envelope-only'
                ? 'Showing Max Space'
                : 'View Max Space'}
            </button>
          </div>
          <div className="max-space-grid">
            <div>
              <span className="ms-label">Max Height</span>
              <span className="ms-val big">
                {envelope.maxEnvelopeHeightM.toFixed(1)} m
              </span>
            </div>
            <div>
              <span
                className="ms-label"
                title="Illustrative height where FAR budget runs out"
              >
                Est. FAR Height
              </span>
              <span className="ms-val big">
                ~{envelope.farReferenceHeightM.toFixed(0)} m
              </span>
            </div>
            <div>
              <span className="ms-label">Footprint</span>
              <span className="ms-val">
                {Math.round(envelope.maxGroundEnvelopeAreaSqm).toLocaleString('en-US')}{' '}
                m²
              </span>
            </div>
            <div>
              <span className="ms-label">Volume</span>
              <span className="ms-val">
                {envelope.maxEnvelopeVolumeM3.toLocaleString('en-US')} m³
              </span>
            </div>
          </div>
          <div className="binding-note">
            Main limit: <strong>{bindingLabel[envelope.bindingConstraint]}</strong>
            {envelope.bindingConstraint === 'HIGH_RISE_FOOTPRINT_COLLAPSE' && (
              <div className="binding-subnote">
                6m fire lane leaves {envelope.highRiseMinWidthM.toFixed(1)}m
                width (&lt;10m tower core); low-rise &lt;23m still fits.
              </div>
            )}
          </div>
        </div>
      </section>

      {/* 3. Concept Designs Comparison */}
      <section className="panel-section">
        <div className="section-header">
          <span>
            {fittingCount === concepts.length
              ? `Fitting Designs (${fittingCount})`
              : `Concepts (${fittingCount}/${concepts.length} Fit)`}{' '}
            · Click to Compare
          </span>
          <span className="mono-badge">{spec.label}</span>
        </div>

        {selfIntersecting ? (
          <div className="plate-warn-strip">
            <AlertTriangle size={14} />
            <span>
              Boundary edges cross each other. Drag corners to form a
              non-crossing polygon to resume zoning &amp; concept massing.
            </span>
          </div>
        ) : (
          <div className="concept-compare-grid">
            {concepts.map((c, idx) => {
              const failCount = c.checks.filter(
                (ch) => (ch.status ?? (ch.passed ? 'pass' : 'fail')) === 'fail'
              ).length;
              const verifyCount = c.checks.filter(
                (ch) => ch.status === 'verify'
              ).length;
              const passCount = c.checks.filter(
                (ch) => (ch.status ?? (ch.passed ? 'pass' : 'fail')) === 'pass'
              ).length;
              const isSelected =
                viewportDisplay === c.id ||
                (viewportDisplay === 'envelope-only' &&
                  activeConcept?.id === c.id);
              const accent = CONCEPT_ACCENTS[c.id];
              return (
                <button
                  key={c.id}
                  type="button"
                  className={`concept-card ${isSelected ? 'active' : ''}`}
                  style={{ borderLeftColor: accent }}
                  onClick={() => {
                    onSelectConcept(c.id);
                    onSelectViewportDisplay(c.id);
                  }}
                >
                  <div className="concept-top">
                    <span className="concept-name">
                      <span
                        className="concept-dot"
                        style={{ backgroundColor: accent }}
                      />
                      <span className="design-num">D{idx + 1}</span>
                      <span className="concept-name-text">{c.name}</span>
                      {c.isHighestYield && concepts.length > 1 && (
                        <span
                          className="yield-pill"
                          title="Highest total GFA among the generated concepts"
                        >
                          Top GFA
                        </span>
                      )}
                    </span>
                    {failCount > 0 ? (
                      <span className="status-pill fail">FAIL ({failCount})</span>
                    ) : verifyCount > 0 ? (
                      <span
                        className="status-pill mixed"
                        title={`${passCount} geometry/math checks pass; ${verifyCount} require certified BMA survey/layout verification`}
                      >
                        {passCount} PASS · {verifyCount} Verify
                      </span>
                    ) : (
                      <span className="status-pill pass">
                        PASS {passCount}/{c.checks.length}
                      </span>
                    )}
                  </div>
                  <div className="concept-metrics-row">
                    <span className="cm-strong">
                      {Math.round(c.totalGfaSqm).toLocaleString('en-US')} m²
                    </span>
                    <span>
                      {c.floorCount}F ({c.totalHeightM.toFixed(1)}m)
                    </span>
                    <span>FAR {c.achievedFar}</span>
                    <span>{c.openSpacePctOfPlot}% Open</span>
                    <span className="concept-card-tags">
                      {!c.plateViable && (
                        <span
                          className="slim-plate-tag"
                          title={
                            c.plateViabilityNote ??
                            'Floor plate narrower than standard structural core width'
                          }
                        >
                          Slim Plate
                        </span>
                      )}
                      <span
                        className={`eia-tag ${c.eiaRequired ? 'eia-yes' : 'eia-no'}`}
                        title={`Environmental Impact Assessment (ONEP): ${c.eiaReason}`}
                      >
                        {c.eiaRequired ? 'EIA' : 'No EIA'}
                      </span>
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* 4. Deep-Dive Tabs */}
      <section className="panel-section panel-grow">
        <div className="tabs" role="tablist" aria-label="Analysis detail">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'summary'}
            className={`tab-btn ${tab === 'summary' ? 'active' : ''}`}
            onClick={() => setTab('summary')}
          >
            <span>Summary</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'checklist'}
            className={`tab-btn ${tab === 'checklist' ? 'active' : ''}`}
            onClick={() => setTab('checklist')}
            title="Rule-by-rule zoning compliance checklist"
          >
            <ListChecks size={12} />
            <span>Checks</span>
            {(activeFailCount > 0 || activeVerifyCount > 0) && (
              <span
                className={`tab-badge ${activeFailCount > 0 ? 'fail' : 'verify'}`}
              >
                {activeFailCount > 0 ? activeFailCount : activeVerifyCount}
              </span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'floors'}
            className={`tab-btn ${tab === 'floors' ? 'active' : ''}`}
            onClick={() => setTab('floors')}
            title="Floor-by-floor area & height schedule"
          >
            <Layers size={12} />
            <span>Floors</span>
            <span className="tab-badge neutral">
              {activeConcept?.floorCount ?? 0}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'rules'}
            className={`tab-btn ${tab === 'rules' ? 'active' : ''}`}
            onClick={() => setTab('rules')}
            title="Bangkok Zone ย.9 Thai zoning law & dealer advisories"
          >
            <FileText size={12} />
            <span>Law</span>
            {rules.advisories.length > 0 && (
              <span className="tab-badge neutral">
                {rules.advisories.length}
              </span>
            )}
          </button>
        </div>

        {tab === 'summary' && activeConcept && (
          <div className="summary-panel">
            <p className="concept-strategy">{activeConcept.strategy}</p>

            {!activeConcept.plateViable && activeConcept.plateViabilityNote && (
              <div className="plate-warn-strip">
                <AlertTriangle size={13} />
                <span>{activeConcept.plateViabilityNote}</span>
              </div>
            )}

            {rules.farBonusPct > 0 && activeConcept.strandedFarPct > 10 && (
              <div className="dealer-note-strip">
                <AlertTriangle size={13} />
                <span>
                  FAR bonus adds 0 m² here — plot is capped by height/slope/road
                  rules.
                </span>
              </div>
            )}

            <div className="waterfall-block">
              <div className="waterfall-head">
                <span>Area Breakdown</span>
                <span className="waterfall-head-meta">
                  ~{activeConcept.estimatedUnits}{' '}
                  {plot.buildingType === 'hotel'
                    ? 'keys'
                    : plot.buildingType === 'townhouse'
                      ? 'homes'
                      : 'units'}
                </span>
              </div>
              <div
                className="waterfall-bar"
                role="img"
                aria-label="Proportional breakdown of net saleable, core, and parking area"
              >
                <span
                  className="wf-seg-nsa"
                  style={{ width: `${pctOfGfa(nsaSqm)}%` }}
                  title={`Net Saleable ${Math.round(nsaSqm).toLocaleString('en-US')} m²`}
                />
                <span
                  className="wf-seg-core"
                  style={{ width: `${pctOfGfa(coreSqm)}%` }}
                  title={`Core / Circulation ${Math.round(coreSqm).toLocaleString('en-US')} m²`}
                />
                <span
                  className="wf-seg-parking"
                  style={{ width: `${pctOfGfa(parkingSqm)}%` }}
                  title={`Structured Parking ${Math.round(parkingSqm).toLocaleString('en-US')} m²`}
                />
              </div>
              <div className="wf-bar-legend">
                <span title="Net Saleable / Net Leasable Area (derived strictly from program floors × efficiency)">
                  <i className="wf-dot nsa" /> Net Saleable (NSA)
                </span>
                <span title="Cores, corridors, ground lobby, and amenity deck">
                  <i className="wf-dot core" /> Core / Lobby / Amenity
                </span>
                <span title="Structured podium parking floors (P1–Pk in Floors tab)">
                  <i className="wf-dot parking" /> Podium Parking
                </span>
              </div>
            </div>

            <div className="area-waterfall">
              <div className="wf-header">
                <span>True Bangkok Area Waterfall</span>
                <span className="wf-subhead">
                  {Math.round(activeConcept.nsaRatioOfTotalGfaPct)}% NSA
                </span>
              </div>

              <div className="wf-row">
                <div className="wf-label">Total GFA (FAR &amp; MR 33)</div>
                <div className="wf-value-col">
                  <span className="wf-val">
                    {Math.round(activeConcept.totalGfaSqm).toLocaleString('en-US')} m²
                  </span>
                  <span className="wf-meta">
                    FAR {activeConcept.achievedFar} / {rules.effectiveFar}
                    {activeConcept.strandedFarPct >= 5
                      ? ` · ${Math.round(activeConcept.strandedFarPct)}% stranded`
                      : ''}
                  </span>
                </div>
              </div>

              <div className="wf-row">
                <div className="wf-label">Podium Parking</div>
                <div className="wf-value-col">
                  <span className="wf-val">
                    {Math.round(activeConcept.parkingAreaSqm).toLocaleString('en-US')}{' '}
                    m² ({activeConcept.requiredParkingSpaces} cars req.)
                  </span>
                  <span className="wf-meta">
                    {activeConcept.parkingFloorsEst > 0
                      ? `${activeConcept.parkingFloorsEst} podium ${activeConcept.parkingFloorsEst === 1 ? 'floor' : 'floors'} · ${parkingLabel}${activeConcept.parkingDemandSqm > activeConcept.parkingAreaSqm + 20 ? ` (+${Math.round(activeConcept.parkingDemandSqm - activeConcept.parkingAreaSqm).toLocaleString('en-US')} m² surface/basement)` : ''}`
                      : `0 podium floors · surface / basement (${parkingLabel})`}
                  </span>
                </div>
              </div>

              <div className="wf-row">
                <div className="wf-label">Habitable GFA</div>
                <div className="wf-value-col">
                  <span className="wf-val">
                    {Math.round(activeConcept.habitableGfaSqm).toLocaleString('en-US')}{' '}
                    m²
                  </span>
                  <span className="wf-meta">
                    {Math.round(activeConcept.programGrossSqm).toLocaleString('en-US')}{' '}
                    m² program
                    {activeConcept.commonPodiumSqm > 0
                      ? ` + ${Math.round(activeConcept.commonPodiumSqm).toLocaleString('en-US')} m² lobby/amenity`
                      : ''}
                  </span>
                </div>
              </div>

              <div className="wf-row highlight">
                <div
                  className="wf-label"
                  title="Net Saleable / Leasable Area = program gross floors × typology efficiency ratio"
                >
                  Net Saleable (NSA)
                </div>
                <div className="wf-value-col">
                  <span className="wf-val">
                    {Math.round(activeConcept.netSaleableSqm).toLocaleString('en-US')}{' '}
                    m²
                  </span>
                  <span className="wf-meta">
                    {Math.round(spec.efficiencyRatio * 100)}% of program ·{' '}
                    {Math.round(activeConcept.nsaRatioOfTotalGfaPct)}% of Total
                    GFA
                  </span>
                </div>
              </div>

              <div className="wf-row">
                <div
                  className="wf-label"
                  title="Building Coverage Ratio (footprint % of plot) / Open Space (% of plot) / Open Space Ratio (% of GFA)"
                >
                  BCR / Open / OSR
                </div>
                <div className="wf-value-col">
                  <span className="wf-val">
                    {Math.round(activeConcept.groundCoveragePct)}% ·{' '}
                    {activeConcept.openSpacePctOfPlot}% ·{' '}
                    {activeConcept.osrPctOfGfa}%
                  </span>
                </div>
              </div>

              <div className="wf-row">
                <div className="wf-label">EIA Advisory</div>
                <div className="wf-value-col">
                  <span
                    className={`wf-eia ${activeConcept.eiaRequired ? 'eia-yes' : 'eia-no'}`}
                  >
                    {activeConcept.eiaRequired
                      ? `EIA REQUIRED (+6–15 mo · ${activeConcept.eiaReason})`
                      : `NO EIA (${activeConcept.eiaReason || '<80 units & <4,000 m²'})`}
                  </span>
                </div>
              </div>

              <div className="wf-row">
                <div className="wf-label">Floor Heights</div>
                <div className="wf-value-col">
                  <span className="wf-meta-strong">
                    {activeConcept.floorHeightsSummary}
                  </span>
                </div>
              </div>
            </div>
          </div>
        )}

        {tab === 'summary' && !activeConcept && (
          <div className="plate-warn-strip">
            <AlertTriangle size={14} />
            <span>No concept massing available for this boundary.</span>
          </div>
        )}

        {tab === 'checklist' && activeConcept && (
          <div className="checklist">
            {activeConcept.checks.map((item) => {
              const st = item.status ?? (item.passed ? 'pass' : 'fail');
              return (
                <div key={item.id} className={`check-item ${st}`}>
                  <div className="check-icon">
                    {st === 'pass' ? (
                      <CheckCircle2 size={15} />
                    ) : st === 'verify' ? (
                      <AlertTriangle size={15} />
                    ) : (
                      <XCircle size={15} />
                    )}
                  </div>
                  <div className="check-body">
                    <div className="check-head">
                      <span className="check-rule">{item.rule}</span>
                      <span className="check-cite">
                        {item.citation}
                        {st === 'verify' && (
                          <span className="verify-tag">VERIFY</span>
                        )}
                      </span>
                    </div>
                    <div className="check-vals">
                      <span>Req: {item.required}</span>
                      <span>Act: {item.actual}</span>
                    </div>
                    {item.note && <div className="check-note">{item.note}</div>}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {tab === 'floors' && activeConcept && (
          <div className="floor-table-wrap">
            <table className="floor-table">
              <thead>
                <tr>
                  <th>Floor</th>
                  <th>Height (m)</th>
                  <th className="num">Area (m²)</th>
                </tr>
              </thead>
              <tbody>
                {[...activeConcept.floors].reverse().map((f) => {
                  const badge = getFloorUseBadge(
                    f.use,
                    parkingBadgeByFloor.get(f.floorNumber)
                  );
                  return (
                    <tr
                      key={f.floorNumber}
                      className={`floor-row floor-use-${f.use}`}
                    >
                      <td>
                        <div className="floor-cell-wrap">
                          <span className={`floor-badge ${badge.className}`}>
                            {badge.label}
                          </span>
                          <span>{f.label}</span>
                        </div>
                      </td>
                      <td className="mono">
                        {f.zBottom.toFixed(1)}–{f.zTop.toFixed(1)}
                      </td>
                      <td className="num mono">{f.areaSqm.toFixed(1)}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={2}>
                    <strong>
                      Total Floor Area ({activeConcept.floorCount}F)
                    </strong>
                    <div className="floor-foot-sub">
                      Habitable{' '}
                      {Math.round(
                        activeConcept.habitableGfaSqm
                      ).toLocaleString('en-US')}{' '}
                      m² + Parking{' '}
                      {Math.round(
                        activeConcept.parkingAreaSqm
                      ).toLocaleString('en-US')}{' '}
                      m²
                    </div>
                  </td>
                  <td className="num mono">
                    <strong>{activeConcept.totalGfaSqm.toFixed(1)}</strong>
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}

        {tab === 'rules' && (
          <div className="rules-list">
            {rules.advisories.length > 0 && (
              <div className="advisories-card">
                <div className="advisories-card-title">
                  <AlertTriangle size={13} />
                  <span>Dealer &amp; Architect Advisories</span>
                </div>
                <ul className="advisories-card-list">
                  {rules.advisories.map((adv, idx) => (
                    <li key={idx}>{adv}</li>
                  ))}
                </ul>
              </div>
            )}

            {rules.citations.map((c, idx) => (
              <div
                key={idx}
                className={`rule-card ${c.isBinding ? 'binding' : ''}`}
              >
                <div className="rule-top">
                  <span className="rule-code">{c.code}</span>
                  <span className="rule-val">{c.valueLabel}</span>
                </div>
                <div className="rule-title">{c.title}</div>
                <div className="rule-summary">{c.summary}</div>
              </div>
            ))}
            <div className="law-footnote">
              Governing law in force (Dec 2026): Bangkok Comprehensive Plan B.E.
              2556 (3rd Rev.), Building Control Act B.E. 2522, MR No. 55 (B.E.
              2543 / No. 68), MR No. 33 (B.E. 2535), and BMA Ordinance B.E. 2544.
            </div>
          </div>
        )}
      </section>
    </aside>
  );
});
