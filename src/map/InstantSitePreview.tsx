import React, { useMemo, useState } from 'react';
import type {
  ConceptDesign,
  ConceptId,
  EnvelopeResult,
  PlotInput,
  Ring2D,
} from '../engine/types';
import { lngLatToLocal } from '../engine/projection';
import type { ViewportDisplayMode } from './BangkokMap3D';
import type { SceneLayerVisibility } from './threeEnvelope';

interface InstantSitePreviewProps {
  plot: PlotInput;
  envelope: EnvelopeResult;
  concepts: ConceptDesign[];
  activeConcept: ConceptDesign | null;
  viewportDisplay: ViewportDisplayMode;
  visibility: SceneLayerVisibility;
  loading: boolean;
  error: string;
  onSelectViewportDisplay: (mode: ViewportDisplayMode) => void;
  onActivateFull3D: () => void;
}

const DESIGN_COLORS: Record<
  ConceptId,
  { fill: string; side: string; stroke: string; bg: string }
> = {
  'max-yield': {
    fill: '#3b82f6',
    side: '#2563eb',
    stroke: '#1d4ed8',
    bg: '#3b82f6',
  },
  'balanced-terrace': {
    fill: '#f97316',
    side: '#ea580c',
    stroke: '#c2410c',
    bg: '#ea580c',
  },
  'boutique-plaza': {
    fill: '#6366f1',
    side: '#4f46e5',
    stroke: '#4338ca',
    bg: '#6366f1',
  },
};

function pointsToSvg(pts: [number, number][]): string {
  return pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
}

export const InstantSitePreview: React.FC<InstantSitePreviewProps> = React.memo(
  ({
    plot,
    envelope,
    concepts,
    activeConcept,
    viewportDisplay,
    visibility,
    loading,
    error,
    onSelectViewportDisplay,
    onActivateFull3D,
  }) => {
    const [legendOpen, setLegendOpen] = useState(false);

    const view = useMemo(() => {
      const plotPts = envelope.plotLocal;
      if (plotPts.length < 3) return null;

      // Isometric projection matching our 3D camera bearing (-24 deg) & pitch (56 deg)
      const cosA = Math.cos(-0.42);
      const sinA = Math.sin(-0.42);
      const ySquash = 0.56;
      const zLift = 0.82;

      const rawProject = (x: number, y: number, z: number): [number, number] => {
        const rx = x * cosA - y * sinA;
        const ry = x * sinA + y * cosA;
        return [rx, -ry * ySquash - z * zLift];
      };

      const maxH = Math.max(
        envelope.maxEnvelopeHeightM,
        activeConcept?.totalHeightM ?? 0,
        24
      );

      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      const consider = (x: number, y: number, z: number) => {
        const [px, py] = rawProject(x, y, z);
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
      };

      for (const [x, y] of plotPts) {
        consider(x, y, 0);
        consider(x, y, maxH);
      }
      for (const sp of envelope.skyPlanes) {
        const rw = Math.max(6, sp.roadWidthM);
        consider(
          sp.p0[0] - sp.inwardNormal[0] * rw,
          sp.p0[1] - sp.inwardNormal[1] * rw,
          0
        );
        consider(
          sp.p1[0] - sp.inwardNormal[0] * rw,
          sp.p1[1] - sp.inwardNormal[1] * rw,
          0
        );
      }

      const W = 900;
      const H = 680;
      const padX = 110;
      const padTop = 76;
      const padBottom = 116;
      const spanX = Math.max(20, maxX - minX);
      const spanY = Math.max(20, maxY - minY);
      const scale = Math.min(
        (W - padX * 2) / spanX,
        (H - padTop - padBottom) / spanY
      );
      const cx = (minX + maxX) * 0.5;
      const cy = (minY + maxY) * 0.5;

      const proj = (x: number, y: number, z = 0): [number, number] => {
        const [px, py] = rawProject(x, y, z);
        return [
          W * 0.5 + (px - cx) * scale,
          padTop + (H - padTop - padBottom) * 0.5 + (py - cy) * scale,
        ];
      };

      const projectRing = (ring: Ring2D, z = 0): [number, number][] =>
        ring.map(([x, y]) => proj(x, y, z));

      // The OSM basemap uses metres east and south of this fixed survey origin.
      const [east, north] = lngLatToLocal([100.58, 13.73], envelope.origin);
      const mapOrigin = proj(east, north);
      const mapEast = proj(east + 1, north);
      const mapSouth = proj(east, north - 1);
      const mapTransform = `matrix(${mapEast[0]-mapOrigin[0]} ${mapEast[1]-mapOrigin[1]} ${mapSouth[0]-mapOrigin[0]} ${mapSouth[1]-mapOrigin[1]} ${mapOrigin[0]} ${mapOrigin[1]})`;
      const plotPoly = projectRing(plotPts, 0);
      const fireBuildPolys = envelope.highRiseBuildable.map((r) =>
        projectRing(r, 0)
      );

      const roadQuads = envelope.skyPlanes.map((sp) => {
        const rw = Math.max(4, sp.roadWidthM);
        const [nx, ny] = sp.inwardNormal;
        const p0 = proj(sp.p0[0], sp.p0[1], 0);
        const p1 = proj(sp.p1[0], sp.p1[1], 0);
        const o0 = proj(sp.p0[0] - nx * rw, sp.p0[1] - ny * rw, 0);
        const o1 = proj(sp.p1[0] - nx * rw, sp.p1[1] - ny * rw, 0);
        const mid = proj(
          0.5 * (sp.p0[0] + sp.p1[0]) - nx * (rw * 0.55),
          0.5 * (sp.p0[1] + sp.p1[1]) - ny * (rw * 0.55),
          0
        );
        const shortName = (sp.roadName || 'Public Road').replace(
          /^Soi Sukhumvit\s+/i,
          'Sukhumvit '
        );
        return {
          quad: [p0, o0, o1, p1] as [number, number][],
          slope: [o0, o1, ...[sp.p1, sp.p0].map(([x, y]) => {
            const run = sp.maxZ / 2 - sp.roadWidthM;
            return proj(x + nx * run, y + ny * run, sp.maxZ);
          })],
          front: [p0, p1] as [number, number][],
          opp: [o0, o1] as [number, number][],
          labelPos: mid,
          label: `${shortName} · ${sp.roadWidthM}m`,
        };
      });

      const profiles = envelope.slices.flatMap((slice) =>
        slice.polygons.map((ring) => projectRing(ring, slice.z))
      );
      const showingConcept =
        viewportDisplay !== 'envelope-only' &&
        visibility.showConcept &&
        activeConcept &&
        activeConcept.floors.length > 0;

      const designStyle = activeConcept
        ? DESIGN_COLORS[activeConcept.id]
        : DESIGN_COLORS['max-yield'];

      const floorShapes = showingConcept
        ? activeConcept.floors.flatMap((f, idx) => f.polygons.flatMap((ring, part) => {
            const isTop = idx === activeConcept.floors.length - 1;
            const color =
              f.use === 'parking'
                ? '#64748b'
                : f.use === 'podium'
                  ? '#334155'
                  : f.use === 'amenity'
                    ? '#16a34a'
                    : designStyle.fill;
            if (ring.length < 3) return [];
            const bot = projectRing(ring, f.zBottom);
            const top = projectRing(ring, f.zTop);
            // Build visible lower-side quads
            const sides: [number, number][][] = [];
            for (let i = 0; i < ring.length; i++) {
              const j = (i + 1) % ring.length;
              sides.push([bot[i], bot[j], top[j], top[i]]);
            }
            return {
              key: `${f.floorNumber}-${part}`,
              color,
              isTop,
              top,
              sides,
            };
          }))
        : [];

      return {
        W,
        H,
        plotPoly,
        fireBuildPolys,
        roadQuads,
        mapTransform,
        profiles,
        floorShapes,
        designStyle,
      };
    }, [envelope, activeConcept, viewportDisplay, visibility.showConcept]);

    const activeSwatch =
      viewportDisplay !== 'envelope-only' && activeConcept
        ? DESIGN_COLORS[activeConcept.id]
        : DESIGN_COLORS['max-yield'];

    return (
      <div
        className="map-wrapper instant-preview-wrap"
      >
        {view && (
          <svg
            className="instant-site-svg"
            viewBox={`0 0 ${view.W} ${view.H}`}
            preserveAspectRatio="xMidYMid meet"
            onDoubleClick={onActivateFull3D}
            role="img"
            aria-label={`Architectural isometric preview of ${plot.name}`}
          >
            <image href="./thonglor-context.svg" x="-435" y="-615" width="980" height="1340"
              transform={view.mapTransform} />
            {/* Facing Road Corridors */}
            {view.roadQuads.map((rq, idx) => (
              <g key={`road-${idx}`}>
                <polygon
                  points={pointsToSvg(rq.quad)}
                  fill="rgba(245, 158, 11, 0.22)"
                />
                <line
                  x1={rq.opp[0][0]}
                  y1={rq.opp[0][1]}
                  x2={rq.opp[1][0]}
                  y2={rq.opp[1][1]}
                  stroke="#b45309"
                  strokeWidth="1.8"
                  strokeDasharray="6 4"
                />
              </g>
            ))}

            {/* Plot Open Space & 6m Fire Lane */}
            <polygon
              points={pointsToSvg(view.plotPoly)}
              fill={
                visibility.showSetbackLines
                  && view.fireBuildPolys.length > 0 && (viewportDisplay === 'envelope-only' || activeConcept?.isHighRise || activeConcept?.isExtraLarge)
                  ? '#f4ccc7'
                  : '#bbf7d0'
              }
              stroke="#0f172a"
              strokeWidth="2.2"
            />
            {visibility.showSetbackLines && (viewportDisplay === 'envelope-only' || activeConcept?.isHighRise || activeConcept?.isExtraLarge) &&
              view.fireBuildPolys.map((poly, idx) => (
                <polygon
                  key={`hr-${idx}`}
                  points={pointsToSvg(poly)}
                  fill="#f8fafc"
                  stroke="#dc2626"
                  strokeWidth="1.8"
                  strokeDasharray="5 3"
                />
              ))}

            {/* Facing Road Edges */}
            {view.roadQuads.map((rq, idx) => (
              <g key={`road-edge-${idx}`}>
                <line
                  x1={rq.front[0][0]}
                  y1={rq.front[0][1]}
                  x2={rq.front[1][0]}
                  y2={rq.front[1][1]}
                  stroke="#f59e0b"
                  strokeWidth="5"
                  strokeLinecap="round"
                />
                <text
                  x={rq.labelPos[0]}
                  y={rq.labelPos[1]}
                  textAnchor="middle"
                  fill="#92400e"
                  fontSize="11"
                  fontWeight="700"
                  paintOrder="stroke"
                  stroke="#ffffff"
                  strokeWidth="3.5"
                >
                  {rq.label}
                </text>
              </g>
            ))}

            {visibility.showSkyPlane && view.roadQuads.map((road, index) => (
              <polygon key={index} points={pointsToSvg(road.slope)} fill="rgba(59,130,246,.09)" stroke="#8db3d3" strokeWidth="1" />
            ))}

            {/* Stacked 3D Isometric Concept Massing */}
            {view.floorShapes.map(
              (fs) =>
                fs && (
                  <g key={fs.key}>
                    {fs.sides.map((quad, si) => (
                      <polygon
                        key={si}
                        points={pointsToSvg(quad)}
                        fill={fs.color}
                        fillOpacity={si % 2 === 0 ? 0.94 : 0.82}
                        stroke="rgba(255,255,255,0.45)"
                        strokeWidth="0.8"
                      />
                    ))}
                    <polygon
                      points={pointsToSvg(fs.top)}
                      fill={fs.isTop ? '#ffffff' : fs.color}
                      stroke={fs.isTop ? view.designStyle.stroke : '#f8fafc'}
                      strokeWidth={fs.isTop ? '1.6' : '0.7'}
                    />
                  </g>
                )
            )}

            {/* Legal Envelope Wireframe */}
            {visibility.showEnvelope && view.profiles.map((ring, index) => (
              <polygon key={index} points={pointsToSvg(ring)} fill="none" stroke="#059669" strokeWidth="1.2" strokeOpacity=".65" />
            ))}
          </svg>
        )}
        <a className="context-attribution" href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a>
        {error && <p role="status" className="map-preview-error">{error}</p>}

        {/* Top-Right 3D Map Launch Pill */}
        <div className="camera-hud">
          <button
            type="button"
            className="cam-btn active"
            onClick={onActivateFull3D}
            disabled={loading}
            title="Launch interactive 3D Bangkok street map with real surrounding buildings"
          >
            {loading ? 'Loading 3D Map…' : 'Open interactive 3D map'}
          </button>
        </div>

        {/* Map Key */}
        <div className={`map-legend ${legendOpen ? 'open' : 'collapsed'}`}>
          <button
            type="button"
            className="legend-title"
            onClick={() => setLegendOpen((open) => !open)}
            aria-expanded={legendOpen}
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
                    borderColor: activeSwatch.stroke,
                  }}
                />
                <span>Proposed Building</span>
              </div>
              <div className="legend-row">
                <span className="swatch envelope" />
                <span>Max Legal Space</span>
              </div>
              <div className="legend-row">
                <span className="swatch sky" />
                <span>2:1 Sunlight Slope</span>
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

        {/* Floating Viewport Switcher */}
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
                style={{ backgroundColor: DESIGN_COLORS[c.id].bg }}
              />
              D{idx + 1}: {c.floorCount}F ·{' '}
              {Math.round(c.totalGfaSqm).toLocaleString('en-US')} m²
            </button>
          ))}
        </div>
      </div>
    );
  }
);
