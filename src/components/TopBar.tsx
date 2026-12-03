import React from 'react';
import {
  AlertTriangle,
  Compass,
  Crosshair,
  PanelLeft,
  PanelRight,
  PenTool,
  Redo2,
  Route,
  SquarePen,
  Undo2,
} from 'lucide-react';
import type { InteractionMode } from '../map/BangkokMap3D';

interface TopBarProps {
  mode: InteractionMode;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onChangeMode: (mode: InteractionMode) => void;
  onRecenter: () => void;
  hasSelfIntersectionWarning: boolean;
  overlapsRoadName: string | null;
  leftPanelOpen: boolean;
  rightPanelOpen: boolean;
  onToggleLeftPanel: () => void;
  onToggleRightPanel: () => void;
}

export const TopBar: React.FC<TopBarProps> = React.memo(({
  mode,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onChangeMode,
  onRecenter,
  hasSelfIntersectionWarning,
  overlapsRoadName,
  leftPanelOpen,
  rightPanelOpen,
  onToggleLeftPanel,
  onToggleRightPanel,
}) => {
  return (
    <>
      <header className="topbar">
        <div className="topbar-brand">
          <button
            type="button"
            className={`panel-toggle-btn ${leftPanelOpen ? 'active' : ''}`}
            onClick={onToggleLeftPanel}
            aria-pressed={leftPanelOpen}
            title="Toggle Inputs panel"
          >
            <PanelLeft size={15} />
          </button>
          <div
            className="zone-badge"
            title="Bangkok Comprehensive Plan B.E. 2556 · Clause 16"
          >
            ย.9
          </div>
          <div className="topbar-brand-text">
            <h1 className="topbar-title">Bangkok Zoning Studio</h1>
            <p className="topbar-sub">
              Zone ย.9 · Thonglor / Watthana · BMA 2556
            </p>
          </div>
        </div>

        <div className="topbar-center">
          <div
            className="topbar-modes"
            role="group"
            aria-label="Map interaction mode"
          >
            <button
              type="button"
              className={`mode-btn ${mode === 'orbit' ? 'active' : ''}`}
              onClick={() => onChangeMode('orbit')}
              title="View & orbit 3D scene cleanly (Esc)"
            >
              <Compass size={14} />
              <span>View</span>
            </button>
            <button
              type="button"
              className={`mode-btn ${mode === 'edit' ? 'active' : ''}`}
              onClick={() => onChangeMode('edit')}
              title="Reshape plot corners, add/delete vertices, or move plot"
            >
              <SquarePen size={14} />
              <span>Edit Shape</span>
            </button>
            <button
              type="button"
              className={`mode-btn ${mode === 'draw' ? 'active' : ''}`}
              onClick={() => onChangeMode('draw')}
              title="Draw any custom polygon plot on the Bangkok map"
            >
              <PenTool size={14} />
              <span>Draw Plot</span>
            </button>
            <button
              type="button"
              className={`mode-btn ${mode === 'pick-road' ? 'active' : ''}`}
              onClick={() => onChangeMode('pick-road')}
              title="Click plot edges to set which sides front a public road"
            >
              <Route size={14} />
              <span>Road Edges</span>
            </button>
          </div>

          <div className="history-btns">
            <button
              type="button"
              className="icon-btn icon-btn-compact"
              onClick={onUndo}
              disabled={!canUndo}
              title="Undo last edit (⌘Z / Ctrl+Z)"
            >
              <Undo2 size={14} />
            </button>
            <button
              type="button"
              className="icon-btn icon-btn-compact"
              onClick={onRedo}
              disabled={!canRedo}
              title="Redo edit (⇧⌘Z / Ctrl+Y)"
            >
              <Redo2 size={14} />
            </button>
          </div>
        </div>

        <div className="topbar-actions">
          {overlapsRoadName && (
            <span className="warn-pill">Overlaps {overlapsRoadName}</span>
          )}
          {hasSelfIntersectionWarning && (
            <span className="warn-pill">
              <AlertTriangle size={12} />
              <span>Crossing edges</span>
            </span>
          )}
          <button
            type="button"
            className="icon-btn"
            onClick={onRecenter}
            title="Focus camera on current site (Key: R)"
          >
            <Crosshair size={14} />
            <span>Focus Site</span>
          </button>
          <button
            type="button"
            className={`panel-toggle-btn ${rightPanelOpen ? 'active' : ''}`}
            onClick={onToggleRightPanel}
            aria-pressed={rightPanelOpen}
            title="Toggle Analysis panel"
          >
            <PanelRight size={15} />
          </button>
        </div>
      </header>
      {hasSelfIntersectionWarning && (
        <div className="topbar-alert-banner" role="alert">
          <AlertTriangle size={14} />
          <span>
            <strong>Self-intersecting boundary:</strong> Drag vertices so edges
            do not cross. Legal envelope and 3D concept massing are paused.
          </span>
          {canUndo && (
            <button type="button" className="topbar-alert-undo" onClick={onUndo}>
              <Undo2 size={12} />
              <span>Undo last edit</span>
            </button>
          )}
        </div>
      )}
    </>
  );
});
