import { useEffect, useRef, useState } from 'react';
import {
  ACCESSORY_IDS,
  ACCESSORY_LABELS,
  BODY_TONE_IDS,
  BODY_TONE_RAMPS,
  CURATED_PALETTES,
  EYE_STYLE_IDS,
  EYE_STYLE_LABELS,
  generateLocalEndpointImage,
  generatePortraitFromPrompt,
  getPaletteById,
  HAIR_COLOR_SWATCHES,
  HAIR_STYLE_IDS,
  HAIR_STYLE_LABELS,
  MAX_MIRRORED_PNG_BYTES,
  normalizeSeed,
  OUTFIT_COLOR_SWATCHES,
  OUTFIT_IDS,
  OUTFIT_LABELS,
  PORTRAIT_STATES,
  quantizeImageFileToPortrait,
  resolveEffectivePalette,
  utf8ByteLength,
  validateLocalEndpointUrl,
  type LocalImageEndpointKind,
  type PixelPalette,
  type PixelPortraitConfig,
  type PortraitState,
} from '../../lib/pixelPortraits/index.js';
import { AgentAvatarIcon } from '../icons/AgentAvatarIcon.js';
import { ChevronLeft, ChevronRight, Dices, ImageUp, RefreshCw, Save, Sparkles, Terminal } from 'lucide-react';

export interface PortraitStudioProps {
  draftPortrait: PixelPortraitConfig;
  onChange: (next: PixelPortraitConfig) => void;
  agentId?: string | null;
  agentName?: string;
  canSaveDirectly: boolean;
  onSaveToAgent?: () => Promise<void>;
  savingToAgent?: boolean;
  saveNotice?: string | null;
  saveError?: string | null;
}

const STATE_LABELS: Record<PortraitState, string> = {
  idle: 'IDLE',
  working: 'WORKING',
  waiting: 'WAITING',
  error: 'ERROR',
};

function cycleItem<T>(list: readonly T[], current: T, delta: -1 | 1): T {
  const idx = list.indexOf(current);
  if (idx < 0) return list[0];
  const nextIdx = (idx + delta + list.length) % list.length;
  return list[nextIdx];
}

function randomPick<T>(list: readonly T[]): T {
  return list[Math.floor(Math.random() * list.length) % list.length];
}

function formatBytesKb(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export function PortraitStudio({
  draftPortrait,
  onChange,
  agentId,
  agentName,
  canSaveDirectly,
  onSaveToAgent,
  savingToAgent = false,
  saveNotice = null,
  saveError = null,
}: PortraitStudioProps) {
  const [previewState, setPreviewState] = useState<PortraitState>('idle');
  const [promptInput, setPromptInput] = useState<string>(draftPortrait.meta.prompt ?? '');
  const [seedInput, setSeedInput] = useState<string>(
    draftPortrait.meta.seed !== undefined ? String(draftPortrait.meta.seed) : '',
  );
  const [promptPaletteOverride, setPromptPaletteOverride] = useState<string>('');
  const [lastSourceImageUrl, setLastSourceImageUrl] = useState<string | null>(null);
  const [quantizing, setQuantizing] = useState(false);
  const [studioError, setStudioError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const [endpointOpen, setEndpointOpen] = useState(false);
  const [endpointKind, setEndpointKind] = useState<LocalImageEndpointKind>('openai_images');
  const [endpointUrl, setEndpointUrl] = useState('http://127.0.0.1:7860');
  const [endpointModel, setEndpointModel] = useState('');
  const [endpointGenerating, setEndpointGenerating] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const prevAgentIdRef = useRef<string | null | undefined>(agentId);
  const lastLocalMetaAtRef = useRef<string | null>(null);

  const emitChange = (next: PixelPortraitConfig) => {
    lastLocalMetaAtRef.current = next.meta.updatedAt;
    onChange(next);
  };

  // Sync studio inputs when switching agents or when parent initializes/updates draftPortrait externally
  useEffect(() => {
    const agentChanged = prevAgentIdRef.current !== agentId;
    const externalMetaChange =
      draftPortrait.meta.updatedAt !== lastLocalMetaAtRef.current &&
      draftPortrait.meta.source !== 'seeded';
    if (agentChanged || externalMetaChange) {
      prevAgentIdRef.current = agentId;
      setPromptInput(draftPortrait.meta.prompt ?? '');
      setSeedInput(draftPortrait.meta.seed !== undefined ? String(draftPortrait.meta.seed) : '');
      if (agentChanged) {
        setPromptPaletteOverride('');
        setLastSourceImageUrl(null);
      }
      setStudioError(null);
    }
  }, [agentId, draftPortrait.meta.prompt, draftPortrait.meta.seed, draftPortrait.meta.source, draftPortrait.meta.updatedAt]);

  const applyLayerEdit = (
    updater: (layers: PixelPortraitConfig['layers']) => PixelPortraitConfig['layers'],
    basePaletteOverride?: PixelPalette,
  ) => {
    setStudioError(null);
    setLastSourceImageUrl(null);
    const nextLayers = updater(draftPortrait.layers);
    const basePalette = basePaletteOverride ?? getPaletteById(draftPortrait.paletteId);
    const effectivePalette = resolveEffectivePalette(basePalette, nextLayers);
    emitChange({
      version: 1,
      paletteId: effectivePalette.id,
      palette: effectivePalette,
      layers: nextLayers,
      customSpriteDataUrl: null,
      meta: {
        source: 'customizer',
        updatedAt: new Date().toISOString(),
      },
    });
  };

  const applyPaletteChange = async (nextPaletteId: string) => {
    setStudioError(null);
    const basePalette = getPaletteById(nextPaletteId);
    const effectivePalette = resolveEffectivePalette(basePalette, draftPortrait.layers);

    if (draftPortrait.customSpriteDataUrl && lastSourceImageUrl) {
      setQuantizing(true);
      try {
        const quantized = await quantizeImageFileToPortrait(lastSourceImageUrl, effectivePalette);
        emitChange({
          ...draftPortrait,
          paletteId: effectivePalette.id,
          palette: effectivePalette,
          customSpriteDataUrl: quantized.pngDataUrl,
          meta: {
            ...draftPortrait.meta,
            updatedAt: new Date().toISOString(),
          },
        });
      } catch (err) {
        setStudioError(err instanceof Error ? err.message : String(err));
      } finally {
        setQuantizing(false);
      }
      return;
    }

    emitChange({
      ...draftPortrait,
      paletteId: effectivePalette.id,
      palette: effectivePalette,
      meta: {
        ...draftPortrait.meta,
        source: draftPortrait.customSpriteDataUrl ? draftPortrait.meta.source : 'customizer',
        updatedAt: new Date().toISOString(),
      },
    });
  };

  const handleRandomizeLayers = () => {
    setStudioError(null);
    setLastSourceImageUrl(null);
    const nextPalette = randomPick(CURATED_PALETTES);
    const nextLayers = {
      bodyTone: randomPick(BODY_TONE_IDS),
      eyes: randomPick(EYE_STYLE_IDS),
      hairStyle: randomPick(HAIR_STYLE_IDS),
      hairColor: randomPick(HAIR_COLOR_SWATCHES).hex,
      outfit: randomPick(OUTFIT_IDS),
      outfitColor: randomPick(OUTFIT_COLOR_SWATCHES).hex,
      accessory: randomPick(ACCESSORY_IDS),
    };
    const effectivePalette = resolveEffectivePalette(nextPalette, nextLayers);
    emitChange({
      version: 1,
      paletteId: effectivePalette.id,
      palette: effectivePalette,
      layers: nextLayers,
      customSpriteDataUrl: null,
      meta: {
        source: 'customizer',
        updatedAt: new Date().toISOString(),
      },
    });
  };

  const runPromptGeneration = (explicitSeed?: number) => {
    setStudioError(null);
    setLastSourceImageUrl(null);
    const trimmedPrompt = promptInput.trim();
    const resolvedSeed =
      explicitSeed ??
      (seedInput.trim().length > 0
        ? normalizeSeed(seedInput.trim(), trimmedPrompt)
        : normalizeSeed(undefined, trimmedPrompt || agentName || 'command-center-agent'));

    const result = generatePortraitFromPrompt({
      prompt: trimmedPrompt,
      seed: resolvedSeed,
      paletteId: promptPaletteOverride || undefined,
    });
    setSeedInput(String(result.seed));
    emitChange({
      ...result.config,
      customSpriteDataUrl: null,
    });
  };

  const handleRandomizeSeed = () => {
    const freshSeed = Math.floor(1 + Math.random() * 999_999_999);
    setSeedInput(String(freshSeed));
    runPromptGeneration(freshSeed);
  };

  const handleClearCustomSprite = () => {
    setStudioError(null);
    setLastSourceImageUrl(null);
    emitChange({
      ...draftPortrait,
      customSpriteDataUrl: null,
      meta: {
        ...draftPortrait.meta,
        source: 'customizer',
        updatedAt: new Date().toISOString(),
      },
    });
  };

  const handleImageSource = async (
    source: Blob | string,
    metaSource: 'uploaded-image' | 'local-endpoint',
    endpoint?: string,
  ) => {
    setStudioError(null);
    setQuantizing(true);
    try {
      let sourceUrl: string;
      if (typeof source === 'string') {
        sourceUrl = source;
      } else {
        sourceUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => {
            if (typeof reader.result === 'string') resolve(reader.result);
            else reject(new Error('Failed to read image file'));
          };
          reader.onerror = () => reject(new Error('Failed to read image file'));
          reader.readAsDataURL(source);
        });
      }

      const effectivePalette = resolveEffectivePalette(
        getPaletteById(promptPaletteOverride || draftPortrait.paletteId),
        draftPortrait.layers,
      );
      const quantized = await quantizeImageFileToPortrait(sourceUrl, effectivePalette);
      setLastSourceImageUrl(sourceUrl);
      emitChange({
        ...draftPortrait,
        paletteId: effectivePalette.id,
        palette: effectivePalette,
        customSpriteDataUrl: quantized.pngDataUrl,
        meta: {
          source: metaSource,
          prompt: promptInput.trim() || undefined,
          endpointUrl: endpoint,
          updatedAt: new Date().toISOString(),
        },
      });
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : String(err));
    } finally {
      setQuantizing(false);
    }
  };

  const handleGenerateFromEndpoint = async () => {
    setStudioError(null);
    const validation = validateLocalEndpointUrl(endpointUrl);
    if (!validation.ok) {
      setStudioError(validation.reason);
      return;
    }
    setEndpointGenerating(true);
    try {
      const seedNum = seedInput.trim() ? normalizeSeed(seedInput.trim(), promptInput) : undefined;
      const res = await generateLocalEndpointImage({
        endpointUrl: endpointUrl.trim(),
        kind: endpointKind,
        prompt: promptInput.trim() || `${agentName || 'tactical'} 16-bit rpg pixel portrait`,
        seed: seedNum,
        model: endpointModel.trim() || undefined,
      });
      await handleImageSource(res.dataUrl, 'local-endpoint', endpointUrl.trim());
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : String(err));
    } finally {
      setEndpointGenerating(false);
    }
  };

  const customBytes = draftPortrait.customSpriteDataUrl
    ? utf8ByteLength(draftPortrait.customSpriteDataUrl)
    : 0;

  const layerRows: readonly {
    key: string;
    label: string;
    display: string;
    prevTestId: string;
    nextTestId: string;
    onPrev: () => void;
    onNext: () => void;
  }[] = [
    {
      key: 'bodyTone',
      label: 'Skin / Body',
      display: BODY_TONE_RAMPS[draftPortrait.layers.bodyTone]?.label ?? draftPortrait.layers.bodyTone,
      prevTestId: 'portrait-body-prev',
      nextTestId: 'portrait-body-next',
      onPrev: () =>
        applyLayerEdit((l) => ({
          ...l,
          bodyTone: cycleItem(BODY_TONE_IDS, l.bodyTone, -1),
        })),
      onNext: () =>
        applyLayerEdit((l) => ({
          ...l,
          bodyTone: cycleItem(BODY_TONE_IDS, l.bodyTone, 1),
        })),
    },
    {
      key: 'eyes',
      label: 'Eyes',
      display: EYE_STYLE_LABELS[draftPortrait.layers.eyes] ?? draftPortrait.layers.eyes,
      prevTestId: 'portrait-eyes-prev',
      nextTestId: 'portrait-eyes-next',
      onPrev: () =>
        applyLayerEdit((l) => ({
          ...l,
          eyes: cycleItem(EYE_STYLE_IDS, l.eyes, -1),
        })),
      onNext: () =>
        applyLayerEdit((l) => ({
          ...l,
          eyes: cycleItem(EYE_STYLE_IDS, l.eyes, 1),
        })),
    },
    {
      key: 'hairStyle',
      label: 'Hair Style',
      display: HAIR_STYLE_LABELS[draftPortrait.layers.hairStyle] ?? draftPortrait.layers.hairStyle,
      prevTestId: 'portrait-hair-prev',
      nextTestId: 'portrait-hair-next',
      onPrev: () =>
        applyLayerEdit((l) => ({
          ...l,
          hairStyle: cycleItem(HAIR_STYLE_IDS, l.hairStyle, -1),
        })),
      onNext: () =>
        applyLayerEdit((l) => ({
          ...l,
          hairStyle: cycleItem(HAIR_STYLE_IDS, l.hairStyle, 1),
        })),
    },
    {
      key: 'outfit',
      label: 'Outfit',
      display: OUTFIT_LABELS[draftPortrait.layers.outfit] ?? draftPortrait.layers.outfit,
      prevTestId: 'portrait-outfit-prev',
      nextTestId: 'portrait-outfit-next',
      onPrev: () =>
        applyLayerEdit((l) => ({
          ...l,
          outfit: cycleItem(OUTFIT_IDS, l.outfit, -1),
        })),
      onNext: () =>
        applyLayerEdit((l) => ({
          ...l,
          outfit: cycleItem(OUTFIT_IDS, l.outfit, 1),
        })),
    },
    {
      key: 'accessory',
      label: 'Hat / Gear',
      display: ACCESSORY_LABELS[draftPortrait.layers.accessory] ?? draftPortrait.layers.accessory,
      prevTestId: 'portrait-accessory-prev',
      nextTestId: 'portrait-accessory-next',
      onPrev: () =>
        applyLayerEdit((l) => ({
          ...l,
          accessory: cycleItem(ACCESSORY_IDS, l.accessory, -1),
        })),
      onNext: () =>
        applyLayerEdit((l) => ({
          ...l,
          accessory: cycleItem(ACCESSORY_IDS, l.accessory, 1),
        })),
    },
    {
      key: 'palette',
      label: '16-Bit Palette',
      display: `${getPaletteById(draftPortrait.paletteId).label} (${draftPortrait.palette.colors.length}c)`,
      prevTestId: 'portrait-palette-prev',
      nextTestId: 'portrait-palette-next',
      onPrev: () => {
        const ids = CURATED_PALETTES.map((p) => p.id);
        void applyPaletteChange(cycleItem(ids, draftPortrait.paletteId, -1));
      },
      onNext: () => {
        const ids = CURATED_PALETTES.map((p) => p.id);
        void applyPaletteChange(cycleItem(ids, draftPortrait.paletteId, 1));
      },
    },
  ];

  return (
    <div
      className="p-3.5 border control-radius space-y-3.5"
      style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}
    >
      {/* Header + Save to Agent action */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="font-mono-tech text-[10px] tracking-[0.14em]" style={{ color: 'var(--accent-primary)' }}>
            16-BIT PIXEL PORTRAIT STUDIO (48×48 RPG BUST)
          </div>
          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            Customize layered bust traits, generate from a prompt, or quantize an image into a 16–32 color sprite.
          </div>
        </div>

        <div className="flex items-center gap-2">
          {canSaveDirectly ? (
            <button
              type="button"
              data-testid="portrait-save-btn"
              disabled={savingToAgent || quantizing}
              onClick={() => void onSaveToAgent?.()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-50"
              style={{
                backgroundColor: 'var(--accent-bg-strong)',
                borderColor: 'var(--border-focus)',
                color: 'var(--accent-primary)',
              }}
            >
              <Save className="w-3 h-3" />
              {savingToAgent ? 'SAVING...' : 'Save to Agent'}
            </button>
          ) : (
            <div className="flex items-center gap-1.5">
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
                Create agent first or click Create to save portrait
              </span>
            </div>
          )}
        </div>
      </div>

      {(studioError || saveError) && (
        <div
          className="px-2.5 py-1.5 border text-[11px]"
          style={{
            backgroundColor: 'var(--status-danger-bg)',
            borderColor: 'var(--status-danger)',
            color: 'var(--status-danger)',
          }}
        >
          {studioError || saveError}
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

      {/* Top row: Live 96px Preview + Layer Customizer */}
      <div className="grid grid-cols-1 md:grid-cols-[190px_1fr] gap-3.5 items-start">
        {/* Live Preview Column */}
        <div
          className="p-3 border control-radius flex flex-col items-center gap-2.5"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <AgentAvatarIcon
            portraitConfig={draftPortrait}
            portraitState={previewState}
            size={96}
            showBadge
            title={`${agentName || 'Agent'} — ${STATE_LABELS[previewState]} preview`}
          />

          <div className="grid grid-cols-2 gap-1 w-full" role="group" aria-label="Portrait animation state preview">
            {PORTRAIT_STATES.map((st) => {
              const active = previewState === st;
              return (
                <button
                  key={st}
                  type="button"
                  data-testid={`portrait-state-${st}`}
                  aria-pressed={active}
                  onClick={() => setPreviewState(st)}
                  className="px-1.5 py-1 border font-mono-tech text-[9.5px] cursor-pointer"
                  style={{
                    backgroundColor: active ? 'var(--accent-bg-strong)' : 'var(--bg-input)',
                    borderColor: active ? 'var(--border-focus)' : 'var(--border-subtle)',
                    color:
                      active
                        ? st === 'working'
                          ? 'var(--status-success)'
                          : st === 'waiting'
                            ? 'var(--status-warning-text)'
                            : st === 'error'
                              ? 'var(--status-danger)'
                              : 'var(--accent-primary)'
                        : 'var(--text-muted)',
                  }}
                >
                  {STATE_LABELS[st]}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            data-testid="portrait-randomize-btn"
            onClick={handleRandomizeLayers}
            className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 border control-radius font-mono-tech text-[10px] cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-primary)',
            }}
          >
            <Dices className="w-3.5 h-3.5" />
            Randomize
          </button>

          {draftPortrait.customSpriteDataUrl && (
            <div className="w-full space-y-1.5 pt-1 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
              <div className="font-mono-tech text-[9.5px] text-center" style={{ color: 'var(--text-muted)' }}>
                PNG {formatBytesKb(customBytes)} / {formatBytesKb(MAX_MIRRORED_PNG_BYTES)} mirror limit
              </div>
              <button
                type="button"
                data-testid="portrait-clear-custom-btn"
                onClick={handleClearCustomSprite}
                className="w-full px-2 py-1 border control-radius font-mono-tech text-[9.5px] cursor-pointer"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
              >
                Use Layered Bust
              </button>
            </div>
          )}
        </div>

        {/* Layered Customizer + Swatches */}
        <div className="space-y-2.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {layerRows.map((row) => (
              <div
                key={row.key}
                className="flex items-center justify-between gap-1.5 px-2 py-1.5 border control-radius"
                style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
              >
                <button
                  type="button"
                  data-testid={row.prevTestId}
                  aria-label={`Previous ${row.label}`}
                  onClick={row.onPrev}
                  className="w-6 h-6 flex items-center justify-center border control-radius cursor-pointer shrink-0"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <div className="min-w-0 text-center flex-1">
                  <div className="font-mono-tech text-[9px] uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                    {row.label}
                  </div>
                  <div className="text-[11px] font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                    {row.display}
                  </div>
                </div>
                <button
                  type="button"
                  data-testid={row.nextTestId}
                  aria-label={`Next ${row.label}`}
                  onClick={row.onNext}
                  className="w-6 h-6 flex items-center justify-center border control-radius cursor-pointer shrink-0"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>

          {/* Swatch Pickers */}
          <div
            className="p-2.5 border control-radius space-y-2"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono-tech text-[9.5px] uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                Palette Swatches
              </span>
              <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Palette swatches">
                {CURATED_PALETTES.map((pal) => {
                  const selected = draftPortrait.paletteId === pal.id;
                  return (
                    <button
                      key={pal.id}
                      type="button"
                      data-testid={`portrait-palette-swatch-${pal.id}`}
                      aria-label={`Palette ${pal.label}`}
                      aria-pressed={selected}
                      title={pal.label}
                      onClick={() => void applyPaletteChange(pal.id)}
                      className="flex items-center gap-0.5 p-0.5 border cursor-pointer"
                      style={{
                        backgroundColor: selected ? 'var(--accent-bg-strong)' : 'var(--bg-input)',
                        borderColor: selected ? 'var(--border-focus)' : 'var(--border-subtle)',
                      }}
                    >
                      <span className="w-2.5 h-3" style={{ backgroundColor: pal.colors[pal.slots.outfitMid] }} />
                      <span className="w-2.5 h-3" style={{ backgroundColor: pal.colors[pal.slots.accentBright] }} />
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono-tech text-[9.5px] uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                Hair Color
              </span>
              <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Hair color swatches">
                {HAIR_COLOR_SWATCHES.map((sw) => {
                  const selected = draftPortrait.layers.hairColor.toLowerCase() === sw.hex.toLowerCase();
                  return (
                    <button
                      key={sw.hex}
                      type="button"
                      data-testid={`portrait-hair-swatch-${sw.hex.slice(1)}`}
                      aria-label={`Hair color ${sw.label}`}
                      aria-pressed={selected}
                      title={sw.label}
                      onClick={() => applyLayerEdit((l) => ({ ...l, hairColor: sw.hex }))}
                      className="w-4 h-4 border cursor-pointer"
                      style={{
                        backgroundColor: sw.hex,
                        borderColor: selected ? 'var(--accent-primary)' : 'var(--border-default)',
                        boxShadow: selected ? '0 0 0 1px var(--accent-primary)' : undefined,
                      }}
                    />
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono-tech text-[9.5px] uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                Outfit Color
              </span>
              <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Outfit color swatches">
                {OUTFIT_COLOR_SWATCHES.map((sw) => {
                  const selected = draftPortrait.layers.outfitColor.toLowerCase() === sw.hex.toLowerCase();
                  return (
                    <button
                      key={sw.hex}
                      type="button"
                      data-testid={`portrait-outfit-swatch-${sw.hex.slice(1)}`}
                      aria-label={`Outfit color ${sw.label}`}
                      aria-pressed={selected}
                      title={sw.label}
                      onClick={() => applyLayerEdit((l) => ({ ...l, outfitColor: sw.hex }))}
                      className="w-4 h-4 border cursor-pointer"
                      style={{
                        backgroundColor: sw.hex,
                        borderColor: selected ? 'var(--accent-primary)' : 'var(--border-default)',
                        boxShadow: selected ? '0 0 0 1px var(--accent-primary)' : undefined,
                      }}
                    />
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Prompt Generator */}
      <div
        className="p-2.5 border control-radius space-y-2"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex items-center gap-1.5 font-mono-tech text-[10px] tracking-wider" style={{ color: 'var(--accent-primary)' }}>
          <Sparkles className="w-3 h-3" />
          PROMPT-BASED GENERATOR (DETERMINISTIC SEEDED)
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-[1fr_110px_150px] gap-2">
          <input
            type="text"
            data-testid="portrait-prompt-input"
            aria-label="Portrait description prompt"
            value={promptInput}
            onChange={(e) => setPromptInput(e.target.value)}
            placeholder="e.g. goggled mechanic in workshop coveralls, emerald lab researcher..."
            className="w-full px-2.5 py-1.5 border outline-none text-[11px]"
            style={{
              backgroundColor: 'var(--bg-input)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          />
          <input
            type="text"
            data-testid="portrait-seed-input"
            aria-label="Portrait generation seed"
            value={seedInput}
            onChange={(e) => setSeedInput(e.target.value)}
            placeholder="Seed (optional)"
            className="w-full px-2 py-1.5 border outline-none font-mono-tech text-[10.5px]"
            style={{
              backgroundColor: 'var(--bg-input)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          />
          <select
            data-testid="portrait-palette-select"
            aria-label="Portrait palette picker"
            value={promptPaletteOverride}
            onChange={(e) => {
              const nextOverride = e.target.value;
              setPromptPaletteOverride(nextOverride);
              if (nextOverride) {
                void applyPaletteChange(nextOverride);
              }
            }}
            className="w-full px-2 py-1.5 border outline-none text-[11px]"
            style={{
              backgroundColor: 'var(--bg-input)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            <option value="">Auto (match prompt)</option>
            {CURATED_PALETTES.map((pal) => (
              <option key={pal.id} value={pal.id}>
                {pal.label}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="portrait-regenerate-btn"
            onClick={() => runPromptGeneration()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer"
            style={{
              backgroundColor: 'var(--accent-bg)',
              borderColor: 'var(--border-focus)',
              color: 'var(--accent-primary)',
            }}
          >
            <RefreshCw className="w-3 h-3" />
            Regenerate
          </button>
          <button
            type="button"
            data-testid="portrait-randomize-seed-btn"
            onClick={handleRandomizeSeed}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            <Dices className="w-3 h-3" />
            Randomize Seed
          </button>
          <button
            type="button"
            data-testid="portrait-local-endpoint-toggle"
            aria-expanded={endpointOpen}
            onClick={() => setEndpointOpen((v) => !v)}
            className="ml-auto inline-flex items-center gap-1.5 px-2.5 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer"
            style={{
              backgroundColor: endpointOpen ? 'var(--accent-bg)' : 'var(--bg-input)',
              borderColor: endpointOpen ? 'var(--border-focus)' : 'var(--border-subtle)',
              color: endpointOpen ? 'var(--accent-primary)' : 'var(--text-muted)',
            }}
          >
            <Terminal className="w-3 h-3" />
            {endpointOpen ? 'Hide Local Image Endpoint' : 'Local Image Endpoint (Optional)'}
          </button>
        </div>

        {endpointOpen && (
          <div
            className="p-2.5 border control-radius space-y-2 mt-1"
            style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
              Optionally generate from a local/LAN OpenAI-compatible <code>/v1/images/generations</code> or Automatic1111 <code>/sdapi/v1/txt2img</code> server and quantize to 48×48.
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-[150px_1fr_130px] gap-2">
              <select
                aria-label="Local image endpoint protocol"
                value={endpointKind}
                onChange={(e) => setEndpointKind(e.target.value as LocalImageEndpointKind)}
                className="px-2 py-1 border text-[10.5px] outline-none"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                <option value="openai_images">OpenAI (/v1/images/generations)</option>
                <option value="a1111_txt2img">A1111 (/sdapi/v1/txt2img)</option>
              </select>
              <input
                type="url"
                aria-label="Local image endpoint URL"
                value={endpointUrl}
                onChange={(e) => setEndpointUrl(e.target.value)}
                placeholder="http://127.0.0.1:7860"
                className="px-2 py-1 border font-mono-tech text-[10.5px] outline-none"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              />
              <input
                type="text"
                aria-label="Optional image model name"
                value={endpointModel}
                onChange={(e) => setEndpointModel(e.target.value)}
                placeholder="Model (optional)"
                className="px-2 py-1 border font-mono-tech text-[10.5px] outline-none"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              />
            </div>
            <button
              type="button"
              data-testid="portrait-endpoint-generate-btn"
              disabled={endpointGenerating || quantizing}
              onClick={() => void handleGenerateFromEndpoint()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer disabled:opacity-50"
              style={{
                backgroundColor: 'var(--accent-bg)',
                borderColor: 'var(--border-focus)',
                color: 'var(--accent-primary)',
              }}
            >
              <Sparkles className="w-3 h-3" />
              {endpointGenerating ? 'GENERATING...' : 'Generate from Endpoint'}
            </button>
          </div>
        )}
      </div>

      {/* Upload / Drag-and-Drop Quantizer */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          const file = e.dataTransfer.files?.[0];
          if (file) {
            void handleImageSource(file, 'uploaded-image');
          }
        }}
        className="px-3 py-2 border border-dashed control-radius flex flex-wrap items-center justify-between gap-2"
        style={{
          backgroundColor: dragOver ? 'var(--accent-bg)' : 'var(--bg-surface)',
          borderColor: dragOver ? 'var(--border-focus)' : 'var(--border-subtle)',
        }}
      >
        <div className="flex items-center gap-2 min-w-0">
          <ImageUp className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />
          <div className="text-[10.5px] truncate" style={{ color: 'var(--text-secondary)' }}>
            {quantizing
              ? 'Quantizing image to 48×48 16-bit sprite...'
              : 'Upload or drop PNG/JPEG/WebP/GIF to pixelate & quantize onto active palette'}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            data-testid="portrait-file-input"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) {
                void handleImageSource(file, 'uploaded-image');
              }
              e.target.value = '';
            }}
          />
          <button
            type="button"
            disabled={quantizing}
            onClick={() => fileInputRef.current?.click()}
            className="px-2.5 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer disabled:opacity-50"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-primary)',
            }}
          >
            Choose Image
          </button>
        </div>
      </div>
    </div>
  );
}
