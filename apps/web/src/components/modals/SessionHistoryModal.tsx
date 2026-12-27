import { useEffect, useState } from 'react';
import type { AgentRecord, AgentSessionRecord, AgentSessionsSnapshot } from '@command-center/shared';
import { History, Loader2, MessageSquarePlus, Minimize2, RotateCcw, Search, Trash2, X } from 'lucide-react';
import { api } from '../../lib/api.js';

interface SessionHistoryModalProps {
  open: boolean;
  agent: AgentRecord | null;
  snapshot: AgentSessionsSnapshot | null;
  onClose: () => void;
  onFreshChat: (carryOverSummary: boolean) => Promise<void>;
  onCompact: (focusNote?: string) => Promise<void>;
  onActivateSession: (sessionId: string) => Promise<void>;
  onDeleteSession: (sessionId: string) => Promise<void>;
}

function formatTokens(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k`;
  return String(n);
}

function formatWhen(iso: string | null): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export function SessionHistoryModal({
  open,
  agent,
  snapshot,
  onClose,
  onFreshChat,
  onCompact,
  onActivateSession,
  onDeleteSession,
}: SessionHistoryModalProps) {
  const [query, setQuery] = useState('');
  const [archived, setArchived] = useState<AgentSessionRecord[]>(snapshot?.archivedSessions ?? []);
  const [searching, setSearching] = useState(false);
  const [focusNote, setFocusNote] = useState('');
  const [carryOver, setCarryOver] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<AgentSessionRecord | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setArchived(snapshot?.archivedSessions ?? []);
  }, [snapshot]);

  useEffect(() => {
    if (!open) {
      setConfirmDelete(null);
      setNotice(null);
      setError(null);
      setQuery('');
      setFocusNote('');
      setCarryOver(false);
    }
  }, [open]);

  useEffect(() => {
    if (!open || !agent) return;
    const t = setTimeout(() => {
      setSearching(true);
      void api
        .getAgentSessions(agent.id, query)
        .then((res) => setArchived(res.archivedSessions))
        .catch(() => {})
        .finally(() => setSearching(false));
    }, 180);
    return () => clearTimeout(t);
  }, [open, agent, query]);

  if (!open || !agent || !snapshot) return null;

  const { activeSession, contextUsage } = snapshot;
  const meterColor =
    contextUsage.level === 'red'
      ? 'var(--status-danger)'
      : contextUsage.level === 'amber'
        ? '#d9a441'
        : 'var(--status-success)';

  const handleCompact = async () => {
    setBusyId('compact');
    setError(null);
    setNotice(null);
    try {
      await onCompact(focusNote.trim() || undefined);
      setFocusNote('');
      setNotice('Context compacted cleanly. Full verbatim transcript remains archived in SQLite.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleFresh = async () => {
    setBusyId('fresh');
    setError(null);
    setNotice(null);
    try {
      await onFreshChat(carryOver);
      setCarryOver(false);
      setNotice(carryOver ? 'Opened fresh chat with handoff summary.' : 'Opened fresh 0-token chat. Previous thread archived.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmDelete) return;
    setBusyId(confirmDelete.id);
    setError(null);
    setNotice(null);
    try {
      await onDeleteSession(confirmDelete.id);
      setNotice(`Permanently deleted "${confirmDelete.title}" (workspace, AGENTS.md, skills & memories untouched).`);
      setConfirmDelete(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 cc-backdrop-in"
      style={{ backgroundColor: 'var(--backdrop-bg)', backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)' }}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Chat sessions for ${agent.name}`}
        className="w-full max-w-3xl max-h-[86vh] flex flex-col border panel-radius overflow-hidden cc-modal-in"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)', color: 'var(--text-primary)', boxShadow: 'var(--shadow-modal)' }}
        onClick={(e) => e.stopPropagation()}
        data-testid="session-history-modal"
      >
        {/* Header */}
        <div
          className="px-5 py-3.5 border-b flex items-center justify-between gap-3"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-8 h-8 rounded-lg flex items-center justify-center border shrink-0" style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)', color: 'var(--accent-primary)' }}>
              <History className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="text-[15px] font-semibold tracking-[-0.015em] truncate" style={{ color: 'var(--text-primary)' }}>
                Chat Sessions — {agent.name}
              </div>
              <div className="text-[12px] truncate" style={{ color: 'var(--text-muted)' }}>
                Scoped to {agent.name}. Workspace files, skills, and memories stay intact.
              </div>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close session history"
            onClick={onClose}
            className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer cc-hover-surface shrink-0"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4 text-xs">
          {notice && (
            <div className="px-3 py-2 border control-radius text-[11px]" style={{ backgroundColor: 'var(--status-success-bg)', borderColor: 'var(--status-success-muted)', color: 'var(--status-success)' }}>
              {notice}
            </div>
          )}
          {error && (
            <div className="px-3 py-2 border control-radius text-[11px]" style={{ backgroundColor: 'var(--status-danger-bg)', borderColor: 'var(--status-danger)', color: 'var(--status-danger)' }}>
              {error}
            </div>
          )}

          {/* Delete Confirmation Card */}
          {confirmDelete && (
            <div
              className="p-3 border control-radius space-y-2"
              style={{ backgroundColor: 'var(--status-danger-bg)', borderColor: 'var(--status-danger)' }}
              data-testid="delete-session-confirm"
            >
              <div className="font-mono-tech text-[11px] font-semibold" style={{ color: 'var(--status-danger)' }}>
                DELETE {confirmDelete.status === 'active' ? 'CURRENT CHAT' : 'ARCHIVED CHAT'}?
              </div>
              <p className="text-[11px]" style={{ color: 'var(--text-primary)' }}>
                Permanently delete <strong>&ldquo;{confirmDelete.title}&rdquo;</strong> ({confirmDelete.messageCount} messages) for <strong>{agent.name}</strong>? Workspace files, <code>AGENTS.md</code>, skills, Vault items, and saved memories will remain intact.
              </p>
              <div className="flex items-center gap-2 justify-end">
                <button
                  type="button"
                  onClick={() => setConfirmDelete(null)}
                  className="px-2.5 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                >
                  CANCEL
                </button>
                <button
                  type="button"
                  disabled={busyId === confirmDelete.id}
                  onClick={() => void handleConfirmDelete()}
                  className="px-2.5 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-50"
                  style={{ backgroundColor: 'var(--status-danger)', borderColor: 'var(--status-danger)', color: '#fff' }}
                >
                  {busyId === confirmDelete.id ? 'DELETING...' : 'CONFIRM DELETE'}
                </button>
              </div>
            </div>
          )}

          {/* Active Session + Context Meter + Manual Compact */}
          <section className="p-3 border control-radius space-y-2.5" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="shrink-0 px-1.5 py-0.5 border font-mono-tech text-[9px] font-semibold" style={{ borderColor: 'var(--status-success)', color: 'var(--status-success)', backgroundColor: 'var(--status-success-bg)' }}>
                    ACTIVE
                  </span>
                  <span className="font-semibold truncate">{activeSession.title}</span>
                </div>
                <div className="font-mono-tech text-[10px] mt-1" style={{ color: 'var(--text-muted)' }}>
                  {contextUsage.conversationalMessageCount ?? activeSession.messageCount} messages · {contextUsage.uncompactedMessageCount} uncompacted · {contextUsage.compactedMessageCount ?? contextUsage.compactedTurnCount} compacted
                  {(contextUsage.systemMessageCount ?? 0) > 0 ? ` · ${contextUsage.systemMessageCount} system` : ''} · Policy: {contextUsage.policySource.toUpperCase()}
                </div>
                {contextUsage.breakdown && (
                  <div className="font-mono-tech text-[9.5px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    Est. breakdown: System/Tools ~{formatTokens(contextUsage.breakdown.systemBaselineTokens)}
                    {contextUsage.breakdown.compactedSummaryTokens > 0
                      ? ` · Summary ~${formatTokens(contextUsage.breakdown.compactedSummaryTokens)}`
                      : ''}
                    {` · Uncompacted ~${formatTokens(contextUsage.breakdown.messagesAndMediaTokens)}`}
                  </div>
                )}
              </div>
              <div className="shrink-0 text-right font-mono-tech text-[10.5px] whitespace-nowrap">
                <div className="flex items-center justify-end gap-1.5" style={{ color: meterColor, fontWeight: 600 }}>
                  <span
                    className="shrink-0 px-1 py-0.5 border text-[8.5px] font-semibold uppercase"
                    style={{
                      borderColor: contextUsage.usageSource === 'provider' ? 'var(--status-success-muted)' : 'var(--border-subtle)',
                      color: contextUsage.usageSource === 'provider' ? 'var(--status-success)' : 'var(--text-muted)',
                    }}
                  >
                    {contextUsage.usageSource === 'provider' ? 'Exact (Provider)' : 'Estimated'}
                  </span>
                  <span>
                    {contextUsage.usageSource === 'provider' ? '' : '~'}
                    {formatTokens(contextUsage.currentTokens)} / {formatTokens(contextUsage.thresholdTokens)} tok
                  </span>
                </div>
                <div style={{ color: 'var(--text-muted)', fontSize: '9.5px' }}>
                  Max {formatTokens(contextUsage.maxContextTokens)} ({contextUsage.percentUsed}%)
                </div>
              </div>
            </div>

            <div className="w-full h-1.5 overflow-hidden" style={{ backgroundColor: 'var(--bg-input)' }}>
              <div
                className="h-full transition-all"
                style={{
                  width: `${Math.min(100, Math.round((contextUsage.currentTokens / Math.max(1, contextUsage.thresholdTokens)) * 100))}%`,
                  backgroundColor: meterColor,
                }}
              />
            </div>

            {activeSession.compactedSummary && (
              <details className="border control-radius px-2.5 py-1.5 text-[10.5px]" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)' }}>
                <summary className="cursor-pointer font-mono-tech text-[10px]" style={{ color: 'var(--accent-primary)' }}>
                  VIEW CURRENT COMPACTED SUMMARY ({activeSession.compactedTurnCount} earlier turns)
                </summary>
                <pre className="mt-1.5 whitespace-pre-wrap font-mono-tech text-[10px] max-h-36 overflow-y-auto" style={{ color: 'var(--text-secondary)' }}>
                  {activeSession.compactedSummary}
                </pre>
              </details>
            )}

            <div className="flex flex-col sm:flex-row gap-2 pt-1">
              <input
                value={focusNote}
                onChange={(e) => setFocusNote(e.target.value)}
                placeholder="Optional focus note to preserve during compaction..."
                className="flex-1 px-2.5 py-1.5 border text-[11px] outline-none"
                style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
              />
              <button
                type="button"
                disabled={busyId !== null || contextUsage.uncompactedMessageCount < 2}
                onClick={() => void handleCompact()}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-40 whitespace-nowrap"
                style={{ backgroundColor: 'var(--accent-bg)', borderColor: 'var(--border-default)', color: 'var(--accent-primary)' }}
              >
                {busyId === 'compact' ? <Loader2 className="w-3 h-3 animate-spin" /> : <Minimize2 className="w-3 h-3" />}
                COMPACT NOW
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
              <label className="flex items-center gap-1.5 text-[11px] cursor-pointer">
                <input type="checkbox" checked={carryOver} onChange={(e) => setCarryOver(e.target.checked)} />
                <span style={{ color: 'var(--text-secondary)' }}>Carry over short handoff summary</span>
              </label>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={busyId !== null}
                  onClick={() => void handleFresh()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer disabled:opacity-40"
                  style={{ backgroundColor: 'var(--status-success-bg)', borderColor: 'var(--status-success)', color: 'var(--status-success)' }}
                >
                  {busyId === 'fresh' ? <Loader2 className="w-3 h-3 animate-spin" /> : <MessageSquarePlus className="w-3 h-3" />}
                  FRESH CHAT
                </button>
                <button
                  type="button"
                  disabled={busyId !== null}
                  onClick={() => setConfirmDelete(activeSession)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer disabled:opacity-40"
                  style={{ borderColor: 'var(--status-danger)', color: 'var(--status-danger)' }}
                >
                  <Trash2 className="w-3 h-3" />
                  DELETE CURRENT
                </button>
              </div>
            </div>
          </section>

          {/* Archived History */}
          <section className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="font-mono-tech text-[10.5px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                ARCHIVED CHATS ({archived.length})
              </div>
              <div className="relative w-56">
                <Search className="w-3 h-3 absolute left-2 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-muted)' }} />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search history..."
                  className="w-full pl-6 pr-2 py-1 border text-[10.5px] outline-none"
                  style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                />
              </div>
            </div>

            {searching ? (
              <div className="text-[11px] py-3 text-center" style={{ color: 'var(--text-muted)' }}>
                Searching...
              </div>
            ) : archived.length === 0 ? (
              <div className="p-3 border text-[11px] text-center" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
                No archived chats for {agent.name} yet. Clicking Fresh Chat archives your active thread here.
              </div>
            ) : (
              <div className="space-y-1.5">
                {archived.map((s) => (
                  <div
                    key={s.id}
                    className="p-2.5 border control-radius flex items-start justify-between gap-2"
                    style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="font-semibold truncate">{s.title}</span>
                        {s.compactedSummary && (
                          <span className="px-1 py-0.5 border font-mono-tech text-[8.5px]" style={{ borderColor: 'var(--border-default)', color: 'var(--accent-primary)' }}>
                            COMPACTED
                          </span>
                        )}
                      </div>
                      <div className="font-mono-tech text-[9.5px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                        {s.messageCount} msgs · {formatWhen(s.archivedAt ?? s.updatedAt)}
                      </div>
                      {s.preview && (
                        <div className="text-[10.5px] truncate mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                          {s.preview}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        disabled={busyId !== null}
                        onClick={() => {
                          setBusyId(s.id);
                          void onActivateSession(s.id)
                            .then(() => {
                              setNotice(`Reopened "${s.title}".`);
                            })
                            .catch((err) => setError(err instanceof Error ? err.message : String(err)))
                            .finally(() => setBusyId(null));
                        }}
                        className="inline-flex items-center gap-1 px-2 py-1 border control-radius font-mono-tech text-[9.5px] cursor-pointer disabled:opacity-40"
                        style={{ borderColor: 'var(--border-default)', color: 'var(--accent-primary)' }}
                      >
                        <RotateCcw className="w-3 h-3" />
                        REOPEN
                      </button>
                      <button
                        type="button"
                        disabled={busyId !== null}
                        onClick={() => setConfirmDelete(s)}
                        className="p-1 border control-radius cursor-pointer disabled:opacity-40"
                        style={{ borderColor: 'var(--border-subtle)', color: 'var(--status-danger)' }}
                        title="Delete archived chat"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
