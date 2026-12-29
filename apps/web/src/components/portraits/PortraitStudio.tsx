import { useEffect, useState } from 'react';
import { Check, RotateCcw, Save, Sparkles } from 'lucide-react';
import {
  PORTRAIT_3D_CATALOG,
  PORTRAIT_3D_STATES,
  getPortrait3dModelMeta,
  portrait3dRenderer,
  type Portrait3dModelId,
  type Portrait3dState,
} from '../../lib/portraits3d/index.js';
import { AgentAvatarIcon } from '../icons/AgentAvatarIcon.js';

export interface PortraitStudioProps {
  selectedModelId: Portrait3dModelId;
  onSelectModel: (modelId: Portrait3dModelId) => void;
  agentId?: string | null;
  agentName?: string;
  onSaveToAgent?: () => Promise<void>;
  savingPortrait?: boolean;
  saveNotice?: string | null;
  saveError?: string | null;
}

const DEFAULT_ORBIT_YAW = 0;
const DEFAULT_ORBIT_PITCH = 0;

const STATE_META: Record<
  Portrait3dState,
  { label: string; hint: string; accentVar: string }
> = {
  idle: {
    label: 'IDLE',
    hint: 'Calm breathing & natural micro-blinks',
    accentVar: 'var(--accent-primary)',
  },
  working: {
    label: 'WORKING / TYPING',
    hint: 'Focused forward lean, typing cadence & live console glow',
    accentVar: 'var(--status-success)',
  },
  waiting_approval: {
    label: 'WAITING APPROVAL',
    hint: 'Attentive head lift & amber rim signal',
    accentVar: 'var(--status-warning-text)',
  },
};

export function PortraitStudio({
  selectedModelId,
  onSelectModel,
  agentId,
  agentName,
  onSaveToAgent,
  savingPortrait = false,
  saveNotice = null,
  saveError = null,
}: PortraitStudioProps) {
  const [previewState, setPreviewState] = useState<Portrait3dState>('idle');
  const [orbitYaw, setOrbitYaw] = useState<number>(DEFAULT_ORBIT_YAW);
  const [orbitPitch, setOrbitPitch] = useState<number>(DEFAULT_ORBIT_PITCH);
  const [isCompactViewport, setIsCompactViewport] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    return window.matchMedia('(max-width: 599px)').matches;
  });

  useEffect(() => {
    void portrait3dRenderer.preloadAllModels();
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mql = window.matchMedia('(max-width: 599px)');
    const onChange = (ev: MediaQueryListEvent) => setIsCompactViewport(ev.matches);
    setIsCompactViewport(mql.matches);
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', onChange);
      return () => mql.removeEventListener('change', onChange);
    }
    mql.addListener(onChange);
    return () => mql.removeListener(onChange);
  }, []);

  const selectedMeta = getPortrait3dModelMeta(selectedModelId);
  const canSaveDirectly = Boolean(agentId && onSaveToAgent);
  const isOrbited =
    Math.abs(orbitYaw - DEFAULT_ORBIT_YAW) > 0.015 ||
    Math.abs(orbitPitch - DEFAULT_ORBIT_PITCH) > 0.015;

  const handleResetView = () => {
    setOrbitYaw(DEFAULT_ORBIT_YAW);
    setOrbitPitch(DEFAULT_ORBIT_PITCH);
  };

  return (
    <div
      className="cc-portrait-studio p-3.5 border control-radius space-y-3.5"
      style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}
    >
      {/* Header + Save to Agent */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div
            className="flex items-center gap-1.5 font-mono-tech text-[10px] tracking-[0.14em]"
            style={{ color: 'var(--accent-primary)' }}
          >
            <Sparkles className="w-3 h-3 shrink-0" />
            <span>3D HYPER-REALISTIC PORTRAIT STUDIO</span>
          </div>
          <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
            Inspect all {PORTRAIT_3D_CATALOG.length} offline 3D character models, drag to orbit, and test Idle / Working / Waiting Approval states.
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {canSaveDirectly ? (
            <button
              type="button"
              data-testid="portrait-save-btn"
              disabled={savingPortrait}
              onClick={() => void onSaveToAgent?.()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-50"
              style={{
                backgroundColor: 'var(--accent-bg-strong)',
                borderColor: 'var(--border-focus)',
                color: 'var(--accent-primary)',
              }}
            >
              <Save className="w-3 h-3" />
              {savingPortrait ? 'SAVING...' : 'Save to Agent'}
            </button>
          ) : (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="portrait-save-btn"
                disabled
                title="Create agent first or click Create to save portrait"
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 border control-radius font-mono-tech text-[10px] opacity-50 cursor-not-allowed"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-muted)',
                }}
              >
                <Save className="w-3 h-3" />
                Save to Agent
              </button>
              <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                Applied when agent is created
              </span>
            </div>
          )}
        </div>
      </div>

      {saveError && (
        <div
          className="px-2.5 py-1.5 border text-[11px]"
          style={{
            backgroundColor: 'var(--status-danger-bg)',
            borderColor: 'var(--status-danger)',
            color: 'var(--status-danger)',
          }}
        >
          {saveError}
        </div>
      )}

      {saveNotice && !saveError && (
        <div
          className="px-2.5 py-1.5 border text-[11px]"
          style={{
            backgroundColor: 'var(--status-success-bg)',
            borderColor: 'var(--status-success-muted)',
            color: 'var(--status-success)',
          }}
        >
          {saveNotice}
        </div>
      )}

      {/* Main Split: Interactive 3D Stage + Character Model Gallery */}
      <div className="cc-portrait-studio-layout grid grid-cols-1 md:grid-cols-[216px_1fr] gap-3.5 items-start">
        {/* Left: Live Interactive 3D Preview + State Preview Switcher */}
        <div
          className="cc-portrait-studio-stage p-3 border control-radius flex flex-col items-center gap-2.5"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <div
            data-testid="portrait-studio-preview"
            className="cc-portrait-studio-preview flex items-center justify-center"
          >
            <AgentAvatarIcon
              modelId={selectedModelId}
              portraitState={previewState}
              status={
                previewState === 'waiting_approval'
                  ? 'awaiting_auth'
                  : previewState === 'working'
                    ? 'executing'
                    : 'idle'
              }
              size={isCompactViewport ? 148 : 180}
              showBadge
              interactiveOrbit
              orbitYaw={orbitYaw}
              orbitPitch={orbitPitch}
              onOrbitChange={(yaw, pitch) => {
                setOrbitYaw(yaw);
                setOrbitPitch(pitch);
              }}
              title={`${agentName || selectedMeta.label} — Drag to orbit 3D portrait`}
            />
          </div>

          <div className="w-full flex items-center justify-between gap-2 text-[10px]">
            <span className="font-mono-tech truncate" style={{ color: 'var(--text-secondary)' }}>
              {selectedMeta.label}
            </span>
            <button
              type="button"
              data-testid="portrait-reset-view-btn"
              onClick={handleResetView}
              disabled={!isOrbited}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 border control-radius font-mono-tech text-[9.5px] cursor-pointer disabled:opacity-45 disabled:cursor-default shrink-0"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
              title="Reset 3D camera angle"
            >
              <RotateCcw className="w-2.5 h-2.5" />
              Reset View
            </button>
          </div>

          {/* State Preview Switcher */}
          <div className="w-full space-y-1">
            <div
              className="font-mono-tech text-[9px] uppercase tracking-wider"
              style={{ color: 'var(--text-muted)' }}
            >
              Animation State Preview
            </div>
            <div
              className="grid grid-cols-1 gap-1 w-full"
              role="group"
              aria-label="Portrait animation state preview"
            >
              {PORTRAIT_3D_STATES.map((st) => {
                const active = previewState === st;
                const meta = STATE_META[st];
                return (
                  <button
                    key={st}
                    type="button"
                    data-testid={`portrait-state-btn-${st}`}
                    aria-pressed={active}
                    onClick={() => setPreviewState(st)}
                    className="w-full px-2 py-1.5 border control-radius text-left cursor-pointer transition-colors"
                    style={{
                      backgroundColor: active ? 'var(--accent-bg-strong)' : 'var(--bg-input)',
                      borderColor: active ? 'var(--border-focus)' : 'var(--border-subtle)',
                    }}
                  >
                    <div
                      className="font-mono-tech text-[9.5px] font-semibold"
                      style={{ color: active ? meta.accentVar : 'var(--text-secondary)' }}
                    >
                      {meta.label}
                    </div>
                    <div className="text-[10px] leading-tight mt-0.5" style={{ color: 'var(--text-muted)' }}>
                      {meta.hint}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Right: Selectable Character Model Gallery */}
        <div className="space-y-2 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span
              className="font-mono-tech text-[10px] uppercase tracking-wider"
              style={{ color: 'var(--text-muted)' }}
            >
              Selectable 3D Character Models ({PORTRAIT_3D_CATALOG.length})
            </span>
            <span className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
              100% Offline 3D Assets
            </span>
          </div>

          <div className="md:max-h-[420px] md:overflow-y-auto md:pr-1">
            <div
              className="cc-portrait-gallery grid grid-cols-1 sm:grid-cols-2 gap-2.5"
              role="radiogroup"
              aria-label="Select 3D portrait model"
            >
              {PORTRAIT_3D_CATALOG.map((model) => {
                const isSelected = model.id === selectedModelId;
                return (
                  <button
                    key={model.id}
                    type="button"
                    data-testid={`portrait-model-card-${model.id}`}
                    aria-pressed={isSelected}
                    onClick={() => onSelectModel(model.id)}
                    className="cc-portrait-model-card text-left p-2.5 border control-radius flex items-start gap-2.5 cursor-pointer transition-colors min-w-0"
                    style={{
                      backgroundColor: isSelected ? 'var(--accent-bg)' : 'var(--bg-surface)',
                      borderColor: isSelected ? 'var(--border-focus)' : 'var(--border-subtle)',
                      boxShadow: isSelected
                        ? '0 0 0 1px color-mix(in srgb, var(--accent-primary) 35%, transparent)'
                        : undefined,
                    }}
                  >
                    <div className="shrink-0 pt-0.5">
                      <AgentAvatarIcon
                        modelId={model.id}
                        portraitState={isSelected ? previewState : 'idle'}
                        status={
                          isSelected && previewState === 'waiting_approval'
                            ? 'awaiting_auth'
                            : isSelected && previewState === 'working'
                              ? 'executing'
                              : 'idle'
                        }
                        size={64}
                      />
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-start justify-between gap-1.5">
                        <div className="min-w-0">
                          <div
                            className="text-[12px] font-semibold leading-snug truncate"
                            style={{ color: isSelected ? 'var(--accent-primary)' : 'var(--text-primary)' }}
                          >
                            {model.label}
                          </div>
                          <span
                            className="inline-block mt-0.5 px-1.5 py-0.5 border rounded font-mono-tech text-[9px] uppercase tracking-wider"
                            style={{
                              borderColor: 'var(--border-subtle)',
                              backgroundColor: 'var(--bg-panel)',
                              color: model.accentHex,
                            }}
                          >
                            {model.archetype}
                          </span>
                        </div>
                        {isSelected && (
                          <span
                            className="inline-flex items-center justify-center w-4 h-4 rounded-full shrink-0"
                            style={{
                              backgroundColor: 'var(--accent-primary)',
                              color: '#090a0d',
                            }}
                            aria-label="Selected model"
                          >
                            <Check className="w-2.5 h-2.5 stroke-[3]" />
                          </span>
                        )}
                      </div>
                      <p
                        className="text-[10.5px] leading-snug line-clamp-3"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {model.description}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
