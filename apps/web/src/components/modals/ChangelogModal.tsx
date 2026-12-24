import type { ChangelogEntry } from '@command-center/shared';
import { CheckCircle2, Download, History, RefreshCw, X } from 'lucide-react';
import type { DesktopUpdateState } from '../../types/desktop.js';

interface ChangelogModalProps {
  open: boolean;
  onClose: () => void;
  version: string;
  entries: ChangelogEntry[];
  updateState?: DesktopUpdateState | null;
  onCheckForUpdates?: () => void;
  onInstallUpdate?: () => void;
  onToggleAutoUpdate?: (enabled: boolean) => void;
}

export function ChangelogModal({
  open,
  onClose,
  version,
  entries,
  updateState,
  onCheckForUpdates,
  onInstallUpdate,
  onToggleAutoUpdate,
}: ChangelogModalProps) {
  if (!open) return null;

  const isChecking = updateState?.status === 'checking';
  const isAvailable = updateState?.status === 'available';
  const isInstalling = updateState?.status === 'installing';
  const isError = updateState?.status === 'error';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Changelog & Version History"
        className="w-full max-w-2xl max-h-[88vh] flex flex-col border panel-radius overflow-hidden"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}
      >
        <div
          className="shrink-0 px-4 py-3 border-b flex items-center justify-between"
          style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-2">
            <History className="w-4 h-4" style={{ color: 'var(--accent-primary)' }} />
            <h2
              className="font-mono-tech text-xs font-semibold tracking-[0.16em]"
              style={{ color: 'var(--accent-primary)' }}
            >
              CHANGELOG &amp; VERSION HISTORY
            </h2>
          </div>
          <button
            type="button"
            aria-label="Close changelog modal"
            onClick={onClose}
            className="p-1 cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
          {/* Running version & update status card */}
          <div
            className="p-3.5 border control-radius space-y-2.5"
            style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2">
                  <span
                    className="font-mono-tech text-sm font-bold"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    Command Center v{version}
                  </span>
                  <span
                    className="px-1.5 py-0.5 border font-mono-tech text-[9.5px] font-semibold"
                    style={{
                      backgroundColor: 'var(--status-success-bg)',
                      borderColor: 'var(--status-success-muted)',
                      color: 'var(--status-success)',
                    }}
                  >
                    INSTALLED
                  </span>
                </div>
                {updateState?.currentBuildId && (
                  <div className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                    Build ID: {updateState.currentBuildId}
                  </div>
                )}
              </div>

              {updateState?.supported && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={isChecking || isInstalling}
                    onClick={onCheckForUpdates}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-50"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--accent-primary)',
                    }}
                  >
                    <RefreshCw className={`w-3 h-3 ${isChecking ? 'animate-spin' : ''}`} />
                    {isChecking ? 'CHECKING...' : 'CHECK UPDATES'}
                  </button>
                  {isAvailable && (
                    <button
                      type="button"
                      disabled={isInstalling}
                      onClick={onInstallUpdate}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-50"
                      style={{
                        backgroundColor: 'var(--status-success-bg)',
                        borderColor: 'var(--status-success)',
                        color: 'var(--status-success)',
                      }}
                    >
                      <Download className="w-3 h-3" />
                      INSTALL &amp; RESTART
                    </button>
                  )}
                </div>
              )}
            </div>

            {updateState?.supported && (
              <div
                className="pt-2 border-t flex flex-wrap items-center justify-between gap-2 text-[11px]"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <div
                  className="flex items-center gap-1.5 font-mono-tech text-[10px]"
                  style={{
                    color: isError
                      ? 'var(--status-danger)'
                      : isAvailable
                        ? 'var(--status-success)'
                        : 'var(--text-secondary)',
                  }}
                >
                  {!isError && !isAvailable && (
                    <CheckCircle2 className="w-3.5 h-3.5" style={{ color: 'var(--status-success)' }} />
                  )}
                  <span>
                    {isAvailable
                      ? `Update ready: v${updateState.availableVersion ?? ''} (${updateState.availableBuildId ?? ''})`
                      : isInstalling
                        ? 'Installing update and restarting...'
                        : isChecking
                          ? 'Checking local release feed...'
                          : updateState.message || 'Up to date'}
                  </span>
                </div>

                <label
                  className="inline-flex items-center gap-1.5 font-mono-tech text-[10px] cursor-pointer"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  <input
                    type="checkbox"
                    checked={updateState.autoUpdateOnLaunch}
                    onChange={(e) => onToggleAutoUpdate?.(e.target.checked)}
                  />
                  Auto-update on launch
                </label>
              </div>
            )}
          </div>

          {/* Release History */}
          <div className="space-y-3">
            {entries.map((entry) => {
              const isCurrent = entry.version === version;
              return (
                <article
                  key={entry.version}
                  className="p-3.5 border control-radius space-y-2"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: isCurrent ? 'var(--border-focus)' : 'var(--border-subtle)',
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span
                        className="px-2 py-0.5 border font-mono-tech text-[11px] font-bold"
                        style={{
                          backgroundColor: isCurrent ? 'var(--accent-bg-strong)' : 'var(--bg-panel)',
                          borderColor: isCurrent ? 'var(--border-focus)' : 'var(--border-subtle)',
                          color: isCurrent ? 'var(--accent-primary)' : 'var(--text-primary)',
                        }}
                      >
                        v{entry.version}
                      </span>
                      <span className="font-semibold text-[13px]" style={{ color: 'var(--text-primary)' }}>
                        {entry.title}
                      </span>
                      {isCurrent && (
                        <span
                          className="font-mono-tech text-[9.5px] px-1.5 py-0.5 border"
                          style={{
                            borderColor: 'var(--status-success-muted)',
                            color: 'var(--status-success)',
                          }}
                        >
                          CURRENT
                        </span>
                      )}
                    </div>
                    <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      {entry.date}
                    </span>
                  </div>

                  {entry.changes.added && entry.changes.added.length > 0 && (
                    <div className="space-y-1">
                      <div
                        className="font-mono-tech text-[9.5px] font-semibold tracking-wider"
                        style={{ color: 'var(--status-success)' }}
                      >
                        ADDED
                      </div>
                      <ul className="list-disc pl-4 space-y-0.5" style={{ color: 'var(--text-secondary)' }}>
                        {entry.changes.added.map((line, i) => (
                          <li key={i}>{line}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {entry.changes.changed && entry.changes.changed.length > 0 && (
                    <div className="space-y-1">
                      <div
                        className="font-mono-tech text-[9.5px] font-semibold tracking-wider"
                        style={{ color: 'var(--accent-primary)' }}
                      >
                        CHANGED
                      </div>
                      <ul className="list-disc pl-4 space-y-0.5" style={{ color: 'var(--text-secondary)' }}>
                        {entry.changes.changed.map((line, i) => (
                          <li key={i}>{line}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {entry.changes.fixed && entry.changes.fixed.length > 0 && (
                    <div className="space-y-1">
                      <div
                        className="font-mono-tech text-[9.5px] font-semibold tracking-wider"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        FIXED
                      </div>
                      <ul className="list-disc pl-4 space-y-0.5" style={{ color: 'var(--text-secondary)' }}>
                        {entry.changes.fixed.map((line, i) => (
                          <li key={i}>{line}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
