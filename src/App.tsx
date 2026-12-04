import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ControlPanel } from './components/ControlPanel';
import { InspectorPanel } from './components/InspectorPanel';
import { TopBar } from './components/TopBar';
import { generateConceptDesigns } from './engine/concepts';
import { computeLegalEnvelope } from './engine/envelope';
import { ensureCCW, hasSelfIntersection } from './engine/polygon';
import { PRESET_PLOTS } from './engine/presets';
import { BTS_THONG_LO, ringLngLatToLocal } from './engine/projection';
import {
  evaluateBangkokZoneY9Rules,
  getResolvedFrontages,
} from './engine/regulations';
import { autoDetectRoadContext } from './engine/roadDetector';
import type {
  BuildingTypeId,
  ConceptId,
  EnvelopeResult,
  LngLat,
  ParkingSystemType,
  PlotInput,
  ZoningRulesResult,
} from './engine/types';
import {
  BangkokMap3D,
  type InteractionMode,
  type ViewportDisplayMode,
} from './map/BangkokMap3D';
import type { SceneLayerVisibility } from './map/threeEnvelope';

const MAX_HISTORY = 50;
const NARROW_LAYOUT = '(max-width: 760px)';

function PanelDrawer({ side, compact, onDismiss, children }: {
  side: 'left' | 'right';
  compact: boolean;
  onDismiss: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, [compact]);

  if (!compact) return <>{children}</>;
  const name = side === 'left' ? 'Inputs' : 'Analysis';
  return (
    <dialog
      ref={ref}
      className={`panel-drawer drawer-${side}`}
      aria-label={name}
      onCancel={(event) => { event.preventDefault(); onDismiss(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onDismiss(); }}
    >
      <header className="drawer-header">
        <strong>{name}</strong>
        <button type="button" className="icon-btn" onClick={onDismiss}>Close</button>
      </header>
      {children}
    </dialog>
  );
}

function applyAutoRoadIfEnabled(p: PlotInput): PlotInput {
  if (p.roadAutoDetected === false) return p;
  const detected = autoDetectRoadContext(p.coordinates);
  return {
    ...p,
    roadEdgeIndices: detected.roadEdgeIndices,
    roadFrontages: detected.frontages,
    roadWidthM: detected.roadWidthM,
    roadName: detected.roadName,
    roadAutoDetected: true,
  };
}

export const App: React.FC = () => {
  const [myPlots, setMyPlots] = useState<PlotInput[]>(PRESET_PLOTS);
  const [plot, setPlot] = useState<PlotInput>(PRESET_PLOTS[0]);
  const [past, setPast] = useState<PlotInput[]>([]);
  const [future, setFuture] = useState<PlotInput[]>([]);
  const customPlotCounterRef = useRef<number>(1);

  const [selectedConceptId, setSelectedConceptId] =
    useState<ConceptId>('max-yield');
  const [viewportDisplay, setViewportDisplay] =
    useState<ViewportDisplayMode>('max-yield');
  const [mode, setMode] = useState<InteractionMode>('orbit');
  const [flyToSignal, setFlyToSignal] = useState<number>(0);
  const [compact, setCompact] = useState(() => window.matchMedia(NARROW_LAYOUT).matches);
  const [drawer, setDrawer] = useState<'left' | 'right' | null>(null);
  const [desktopLeftOpen, setDesktopLeftOpen] = useState(true);
  const [desktopRightOpen, setDesktopRightOpen] = useState(true);
  const leftPanelOpen = compact ? drawer === 'left' : desktopLeftOpen;
  const rightPanelOpen = compact ? drawer === 'right' : desktopRightOpen;
  const dismissDrawer = useCallback(() => setDrawer(null), []);

  useEffect(() => {
    const query = window.matchMedia(NARROW_LAYOUT);
    const update = () => { setCompact(query.matches); setDrawer(null); };
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  const [clearExistingBuildings, setClearExistingBuildings] =
    useState<boolean>(true);
  const [visibility, setVisibility] = useState<SceneLayerVisibility>({
    showEnvelope: true,
    showSkyPlane: true,
    showConcept: true,
    showSetbackLines: true,
  });

  const plotRef = useRef<PlotInput>(plot);
  plotRef.current = plot;

  const syncInMyPlots = useCallback((updated: PlotInput) => {
    setMyPlots((list) =>
      list.map((item) => (item.id === updated.id ? updated : item))
    );
  }, []);

  const pushHistorySnapshot = useCallback(() => {
    setPast((prev) => [...prev.slice(-(MAX_HISTORY - 1)), plotRef.current]);
    setFuture([]);
  }, []);

  const applyWithHistory = useCallback(
    (updater: (prev: PlotInput) => PlotInput) => {
      setPast((prev) => [...prev.slice(-(MAX_HISTORY - 1)), plotRef.current]);
      setFuture([]);
      setPlot((prev) => {
        const next = updater(prev);
        syncInMyPlots(next);
        return next;
      });
    },
    [syncInMyPlots]
  );

  const handleUndo = useCallback(() => {
    setPast((prev) => {
      if (prev.length === 0) return prev;
      const previous = prev[prev.length - 1];
      setFuture((f) => [plotRef.current, ...f.slice(0, MAX_HISTORY - 1)]);
      setPlot(previous);
      syncInMyPlots(previous);
      return prev.slice(0, -1);
    });
  }, [syncInMyPlots]);

  const handleRedo = useCallback(() => {
    setFuture((prev) => {
      if (prev.length === 0) return prev;
      const next = prev[0];
      setPast((p) => [...p.slice(-(MAX_HISTORY - 1)), plotRef.current]);
      setPlot(next);
      syncInMyPlots(next);
      return prev.slice(1);
    });
  }, [syncInMyPlots]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const key = e.key.toLowerCase();
      if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
      } else if ((key === 'z' && e.shiftKey) || key === 'y') {
        e.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleUndo, handleRedo]);

  const { roadDetection, rules, envelope, concepts, selfIntersecting } =
    useMemo(() => {
      const origin = plot.coordinates[0] ?? BTS_THONG_LO;
      const rawLocal = ringLngLatToLocal(plot.coordinates, origin);
      const plotLocal = ensureCCW(rawLocal);
      const si =
        plot.coordinates.length < 3 || hasSelfIntersection(rawLocal);
      const rd = autoDetectRoadContext(plot.coordinates);

      if (si) {
        // Bow-tie / self-intersecting boundary: a signed-area evaluation would be
        // bogus (near-zero area, nonsense setbacks). Short-circuit with a clean
        // placeholder so the right panel never shows wrong metrics.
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
    }, [plot]);

  const activeConcept = useMemo(
    () =>
      concepts.find((c) => c.id === selectedConceptId) ?? concepts[0] ?? null,
    [concepts, selectedConceptId]
  );

  const handleSelectPlot = useCallback(
    (selected: PlotInput) => {
      applyWithHistory(() => selected);
      setMode('orbit');
      setFlyToSignal((s) => s + 1);
    },
    [applyWithHistory]
  );

  const handleDeleteCustomPlot = useCallback((id: string) => {
    setMyPlots((list) => {
      const filtered = list.filter((p) => p.id !== id);
      if (plotRef.current.id === id && filtered.length > 0) {
        setPlot(filtered[0]);
        setFlyToSignal((s) => s + 1);
      }
      return filtered;
    });
  }, []);

  const handleUpdateCoordinates = useCallback(
    (coords: LngLat[]) => {
      setPlot((prev) => {
        const next = applyAutoRoadIfEnabled({ ...prev, coordinates: coords });
        syncInMyPlots(next);
        return next;
      });
    },
    [syncInMyPlots]
  );

  const handleInsertVertex = useCallback(
    (afterIndex: number, coord: LngLat) => {
      applyWithHistory((prev) => {
        const nextCoords = [...prev.coordinates];
        nextCoords.splice(afterIndex + 1, 0, coord);
        if (prev.roadAutoDetected !== false) {
          return applyAutoRoadIfEnabled({ ...prev, coordinates: nextCoords });
        }
        const nextRoadEdges: number[] = [];
        for (const edgeIdx of prev.roadEdgeIndices) {
          if (edgeIdx < afterIndex) {
            nextRoadEdges.push(edgeIdx);
          } else if (edgeIdx === afterIndex) {
            nextRoadEdges.push(afterIndex, afterIndex + 1);
          } else {
            nextRoadEdges.push(edgeIdx + 1);
          }
        }
        const deduped = Array.from(new Set(nextRoadEdges));
        const prevByEdge = new Map(
          (prev.roadFrontages ?? []).map((f) => [f.edgeIndex, f])
        );
        return {
          ...prev,
          coordinates: nextCoords,
          roadEdgeIndices: deduped,
          roadFrontages: deduped.map((e) => {
            const sourceIdx =
              e > afterIndex + 1
                ? e - 1
                : e === afterIndex + 1
                  ? afterIndex
                  : e;
            const match = prevByEdge.get(sourceIdx);
            return {
              edgeIndex: e,
              roadName: match?.roadName ?? prev.roadName ?? 'Public Road',
              roadWidthM: match?.roadWidthM ?? prev.roadWidthM,
            };
          }),
        };
      });
    },
    [applyWithHistory]
  );

  const handleDeleteVertex = useCallback(
    (index: number) => {
      applyWithHistory((prev) => {
        if (prev.coordinates.length <= 3) return prev;
        const nextCoords = prev.coordinates.filter((_, i) => i !== index);
        if (prev.roadAutoDetected !== false) {
          return applyAutoRoadIfEnabled({ ...prev, coordinates: nextCoords });
        }
        const nextN = nextCoords.length;
        const nextRoadEdges = prev.roadEdgeIndices
          .map((edgeIdx) => {
            if (edgeIdx === index) return Math.min(index, nextN - 1);
            if (edgeIdx > index) return edgeIdx - 1;
            return edgeIdx;
          })
          .map((i) => ((i % nextN) + nextN) % nextN);

        const deduped = Array.from(new Set(nextRoadEdges));
        const finalEdges = deduped.length > 0 ? deduped : [0];
        return {
          ...prev,
          coordinates: nextCoords,
          roadEdgeIndices: finalEdges,
          roadFrontages: finalEdges.map((e) => ({
            edgeIndex: e,
            roadName: prev.roadName ?? 'Public Road',
            roadWidthM: prev.roadWidthM,
          })),
        };
      });
    },
    [applyWithHistory]
  );

  const handleTranslatePlot = useCallback(
    (dLng: number, dLat: number) => {
      setPlot((prev) => {
        const nextCoords = prev.coordinates.map(
          ([lng, lat]) => [lng + dLng, lat + dLat] as LngLat
        );
        const next = applyAutoRoadIfEnabled({
          ...prev,
          coordinates: nextCoords,
        });
        syncInMyPlots(next);
        return next;
      });
    },
    [syncInMyPlots]
  );

  const handleToggleRoadEdge = useCallback(
    (edgeIndex: number) => {
      applyWithHistory((prev) => {
        const exists = prev.roadEdgeIndices.includes(edgeIndex);
        if (exists && prev.roadEdgeIndices.length === 1) {
          return prev;
        }
        const nextEdges = exists
          ? prev.roadEdgeIndices.filter((i) => i !== edgeIndex)
          : [...prev.roadEdgeIndices, edgeIndex];
        const existingFrontages = new Map(
          getResolvedFrontages(prev).map((f) => [f.edgeIndex, f])
        );
        const nextFrontages = nextEdges.map(
          (e) =>
            existingFrontages.get(e) ?? {
              edgeIndex: e,
              roadName: prev.roadName ?? 'Public Road',
              roadWidthM: prev.roadWidthM,
            }
        );
        const widest = nextFrontages.reduce(
          (best, cur) => (cur.roadWidthM > best.roadWidthM ? cur : best),
          nextFrontages[0]
        );
        return {
          ...prev,
          roadEdgeIndices: nextEdges,
          roadFrontages: nextFrontages,
          roadWidthM: widest ? widest.roadWidthM : prev.roadWidthM,
          roadName: widest ? widest.roadName : prev.roadName,
          roadAutoDetected: false,
        };
      });
    },
    [applyWithHistory]
  );

  const handleFinishDraw = useCallback((coords: LngLat[]) => {
    const detected = autoDetectRoadContext(coords);
    const num = customPlotCounterRef.current++;
    const newPlot: PlotInput = {
      id: `custom-${Date.now()}`,
      name: `My Plot #${num}`,
      subtitle: `${detected.roadName} (${detected.roadWidthM}m) · Auto-detected`,
      coordinates: coords,
      roadEdgeIndices: detected.roadEdgeIndices,
      roadFrontages: detected.frontages,
      roadWidthM: detected.roadWidthM,
      roadName: detected.roadName,
      roadAutoDetected: true,
      isCustom: true,
      buildingType: plotRef.current.buildingType,
      farBonus: { ...plotRef.current.farBonus },
      hasSideOpenings: plotRef.current.hasSideOpenings,
      targetUnitAreaSqm: plotRef.current.targetUnitAreaSqm,
      parkingSystem: plotRef.current.parkingSystem,
    };

    setPast((prev) => [...prev.slice(-(MAX_HISTORY - 1)), plotRef.current]);
    setFuture([]);
    setMyPlots((list) => [newPlot, ...list]);
    setPlot(newPlot);
    setMode('orbit');
  }, []);

  const handleChangeStreetWidth = useCallback(
    (roadName: string, widthM: number) => {
      applyWithHistory((prev) => {
        const resolved = getResolvedFrontages(prev);
        const updatedFrontages = resolved.map((f) =>
          f.roadName === roadName || resolved.length <= 1
            ? { ...f, roadWidthM: widthM }
            : f
        );
        const primaryWidthM =
          updatedFrontages.length > 0
            ? Math.max(...updatedFrontages.map((f) => f.roadWidthM))
            : widthM;
        const widest = updatedFrontages.reduce(
          (best, cur) => (cur.roadWidthM > best.roadWidthM ? cur : best),
          updatedFrontages[0]
        );
        return {
          ...prev,
          roadWidthM: primaryWidthM,
          roadName: widest?.roadName ?? prev.roadName,
          roadFrontages: updatedFrontages,
          roadAutoDetected: false,
        };
      });
    },
    [applyWithHistory]
  );

  const handleResetRoadAuto = useCallback(() => {
    applyWithHistory((prev) =>
      applyAutoRoadIfEnabled({ ...prev, roadAutoDetected: true })
    );
  }, [applyWithHistory]);

  const handleChangeBuildingType = useCallback(
    (buildingType: BuildingTypeId) => {
      applyWithHistory((prev) =>
        prev.buildingType === buildingType
          ? prev
          : { ...prev, buildingType, targetUnitAreaSqm: undefined }
      );
    },
    [applyWithHistory]
  );

  const handleToggleFarBonus = useCallback(
    (key: 'publicPlaza' | 'detentionPond') => {
      applyWithHistory((prev) => ({
        ...prev,
        farBonus: {
          ...prev.farBonus,
          [key]: !prev.farBonus[key],
        },
      }));
    },
    [applyWithHistory]
  );

  const handleToggleSideOpenings = useCallback(() => {
    applyWithHistory((prev) => ({
      ...prev,
      hasSideOpenings: !prev.hasSideOpenings,
    }));
  }, [applyWithHistory]);

  const handleChangeTargetUnitArea = useCallback(
    (sqm: number) => {
      applyWithHistory((prev) => ({
        ...prev,
        targetUnitAreaSqm: sqm,
      }));
    },
    [applyWithHistory]
  );

  const handleChangeParkingSystem = useCallback(
    (parkingSystem: ParkingSystemType) => {
      applyWithHistory((prev) => ({
        ...prev,
        parkingSystem,
      }));
    },
    [applyWithHistory]
  );

  const handleToggleVisibility = useCallback(
    (key: keyof SceneLayerVisibility) => {
      setVisibility((prev) => ({ ...prev, [key]: !prev[key] }));
    },
    []
  );

  const handleToggleClearSite = useCallback(() => {
    setClearExistingBuildings((prev) => !prev);
  }, []);

  const handleSelectViewportDisplay = useCallback(
    (nextMode: ViewportDisplayMode) => {
      setViewportDisplay(nextMode);
      if (nextMode !== 'envelope-only') {
        setSelectedConceptId(nextMode);
        // Always ensure Concept Massing is visible when user picks a Design!
        setVisibility((prev) =>
          prev.showConcept ? prev : { ...prev, showConcept: true }
        );
      }
    },
    []
  );

  const handleRecenter = useCallback(() => {
    setFlyToSignal((s) => s + 1);
  }, []);

  const handleToggleLeftPanel = useCallback(() => {
    if (compact) setDrawer('left');
    else setDesktopLeftOpen((v) => !v);
  }, [compact]);

  const handleToggleRightPanel = useCallback(() => {
    if (compact) setDrawer('right');
    else setDesktopRightOpen((v) => !v);
  }, [compact]);

  const handleStartDrawPlot = useCallback(() => {
    setDrawer(null);
    setMode((m) => (m === 'draw' ? 'orbit' : 'draw'));
  }, []);

  const handleTogglePickRoad = useCallback(() => {
    setDrawer(null);
    setMode((m) => (m === 'pick-road' ? 'orbit' : 'pick-road'));
  }, []);

  return (
    <div className="app-shell">
      <TopBar
        mode={mode}
        canUndo={past.length > 0}
        canRedo={future.length > 0}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onChangeMode={setMode}
        onRecenter={handleRecenter}
        hasSelfIntersectionWarning={selfIntersecting}
        overlapsRoadName={
          roadDetection.overlapsRoad ? roadDetection.overlappingRoadName : null
        }
        leftPanelOpen={leftPanelOpen}
        rightPanelOpen={rightPanelOpen}
        onToggleLeftPanel={handleToggleLeftPanel}
        onToggleRightPanel={handleToggleRightPanel}
      />
      <main className="workspace">
        {leftPanelOpen && (
          <PanelDrawer side="left" compact={compact} onDismiss={dismissDrawer}>
            <ControlPanel
              myPlots={myPlots}
              activePlot={plot}
              roadDetection={roadDetection}
              visibility={visibility}
              clearExistingBuildings={clearExistingBuildings}
              isDrawing={mode === 'draw'}
              isPickingRoad={mode === 'pick-road'}
              onSelectPlot={handleSelectPlot}
              onDeleteCustomPlot={handleDeleteCustomPlot}
              onStartDrawPlot={handleStartDrawPlot}
              onTogglePickRoad={handleTogglePickRoad}
              onChangeBuildingType={handleChangeBuildingType}
              onChangeStreetWidth={handleChangeStreetWidth}
              onResetRoadAuto={handleResetRoadAuto}
              onToggleFarBonus={handleToggleFarBonus}
              onToggleSideOpenings={handleToggleSideOpenings}
              onChangeTargetUnitArea={handleChangeTargetUnitArea}
              onChangeParkingSystem={handleChangeParkingSystem}
              onToggleVisibility={handleToggleVisibility}
              onToggleClearSite={handleToggleClearSite}
            />
          </PanelDrawer>
        )}
        <BangkokMap3D
          plot={plot}
          envelope={envelope}
          concepts={concepts}
          activeConcept={activeConcept}
          viewportDisplay={viewportDisplay}
          visibility={visibility}
          clearExistingBuildings={clearExistingBuildings}
          selfIntersecting={selfIntersecting}
          mode={mode}
          flyToSignal={flyToSignal}
          onSelectViewportDisplay={handleSelectViewportDisplay}
          onChangeMode={setMode}
          onCommitHistorySnapshot={pushHistorySnapshot}
          onUpdateCoordinates={handleUpdateCoordinates}
          onInsertVertex={handleInsertVertex}
          onDeleteVertex={handleDeleteVertex}
          onTranslatePlot={handleTranslatePlot}
          onToggleRoadEdge={handleToggleRoadEdge}
          onFinishDraw={handleFinishDraw}
          layoutKey={`${leftPanelOpen ? 1 : 0}-${rightPanelOpen ? 1 : 0}`}
        />
        {rightPanelOpen && (
          <PanelDrawer side="right" compact={compact} onDismiss={dismissDrawer}>
            <InspectorPanel
              plot={plot}
              rules={rules}
              envelope={envelope}
              concepts={concepts}
              selectedConceptId={selectedConceptId}
              viewportDisplay={viewportDisplay}
              selfIntersecting={selfIntersecting}
              onSelectConcept={setSelectedConceptId}
              onSelectViewportDisplay={handleSelectViewportDisplay}
            />
          </PanelDrawer>
        )}
      </main>
    </div>
  );
};
