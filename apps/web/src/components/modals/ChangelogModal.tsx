import { useEffect, useState } from 'react';
import type { ChangelogEntry } from '@command-center/shared';
import { BellRing, CheckCircle2, Download, History, RefreshCw, X } from 'lucide-react';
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
  const [autoOpenOnUpgrade, setAutoOpenOnUpgrade] = useState(true);

  useEffect(() => {
    try {
      const pref = localStorage.getItem('cc_changelog_auto_open_on_upgrade');
      if (pref === '0') setAutoOpenOnUpgrade(false);
    } catch {
      // ignore storage failures
    }
  }, []);

  const handleMarkSeen = () => {
    try {
      localStorage.setItem('cc_last_seen_changelog_version', version);
      localStorage.setItem('cc_changelog_auto_open_on_upgrade', autoOpenOnUpgrade ? '1' : '0');
    } catch {
      // ignore
    }
    onClose();
  };

  if (!open) return null;

  const isChecking = updateState?.status === 'checking';
  const isAvailable = updateState?.status === 'available';
  const isInstalling = updateState?.status === 'installing';
  const isError = updateState?.status === 'error';
  const sortedEntries = [...entries].sort((a, b) => {
    const pa = a.version.split('.').map(Number);
    const pb = b.version.split('.').map(Number);
    for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
      const diff = (pb[i] ?? 0) - (pa[i] ?? 0);
      if (diff !== 0) return diff;
    }
    return 0;
  });
  const latestVersion = sortedEntries[0]?.version ?? version;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 cc-backdrop-in"
      style={{ backgroundColor: 'var(--backdrop-bg)', backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Changelog & Version History"
        className="w-full max-w-3xl max-h-[88vh] flex flex-col border panel-radius overflow-hidden cc-modal-in"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)', boxShadow: 'var(--shadow-modal)' }}
      >
        <div
          className="shrink-0 px-5 py-3.5 border-b flex items-center justify-between gap-3"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-3 min-w-0">
            <div
              className="w-8 h-8 rounded-lg flex items-center justify-center border shrink-0"
              style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)', color: 'var(--accent-primary)', boxShadow: 'var(--highlight-top)' }}
            >
              <History className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold tracking-[-0.015em]" style={{ color: 'var(--text-primary)' }}>
                Changelog
              </h2>
              <p className="text-[12px] truncate" style={{ color: 'var(--text-muted)' }}>
                Version history and desktop updater status
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <label
              className="inline-flex items-center gap-1.5 font-mono-tech text-[9.5px] cursor-pointer"
              style={{ color: 'var(--text-muted)' }}
            >
              <input
                type="checkbox"
                checked={autoOpenOnUpgrade}
                onChange={(e) => setAutoOpenOnUpgrade(e.target.checked)}
              />
              AUTO-OPEN
            </label>
            <button
              type="button"
              onClick={handleMarkSeen}
              aria-label="Close changelog modal"
              className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer cc-hover-surface"
              style={{ color: 'var(--text-muted)' }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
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
            {sortedEntries.map((entry) => {
              const isLatest = entry.version === latestVersion;
              const isCurrent = entry.version === version;
              return (
                <article
                  key={entry.version}
                  data-testid={isLatest ? 'changelog-latest-entry' : undefined}
                  className="p-3.5 border control-radius space-y-2"
                  style={{
                    backgroundColor: isLatest ? 'var(--accent-bg)' : 'var(--bg-elevated)',
                    borderColor: isLatest ? 'var(--accent-primary)' : isCurrent ? 'var(--border-focus)' : 'var(--border-subtle)',
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span
                        className="px-2 py-0.5 border font-mono-tech text-[11px] font-bold"
                        style={{
                          backgroundColor: isLatest ? 'var(--accent-bg-strong)' : 'var(--bg-panel)',
                          borderColor: isLatest ? 'var(--accent-primary)' : 'var(--border-subtle)',
                          color: isLatest ? 'var(--accent-primary)' : 'var(--text-primary)',
                        }}
                      >
                        v{entry.version}
                      </span>
                      <span className="font-semibold text-[13px]" style={{ color: 'var(--text-primary)' }}>
                        {entry.title}
                      </span>
                      {isLatest && (
                        <span
                          data-testid="changelog-whats-new-badge"
                          className="inline-flex items-center gap-1 font-mono-tech text-[9.5px] px-1.5 py-0.5 border"
                          style={{
                            borderColor: 'var(--accent-primary)',
                            backgroundColor: 'var(--accent-bg-strong)',
                            color: 'var(--accent-primary)',
                          }}
                        >
                          <BellRing className="w-2.5 h-2.5" />
                          WHAT&apos;S NEW
                        </span>
                      )}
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
