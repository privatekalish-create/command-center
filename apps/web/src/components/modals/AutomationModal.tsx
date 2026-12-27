import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentRecord, RoutineRecord, WebhookRecord } from '@command-center/shared';
import { Clock, Copy, Play, Plus, Trash2, Webhook, X } from 'lucide-react';
import { api } from '../../lib/api.js';

interface AutomationModalProps {
  open: boolean;
  agents: AgentRecord[];
  onClose: () => void;
  onRoutinesChanged: () => Promise<void>;
}

export function AutomationModal({ open, agents, onClose, onRoutinesChanged }: AutomationModalProps) {
  const [tab, setTab] = useState<'routines' | 'webhooks'>('routines');
  const [routines, setRoutines] = useState<RoutineRecord[]>([]);
  const [webhooks, setWebhooks] = useState<WebhookRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Routine form
  const [addingRoutine, setAddingRoutine] = useState(false);
  const [rName, setRName] = useState('');
  const [rAgentId, setRAgentId] = useState('');
  const [rCron, setRCron] = useState('0 9 * * *');
  const [rPrompt, setRPrompt] = useState('Check status and report actionable changes only. If nothing needs attention, call report_quiet_exit.');
  const [rQuiet, setRQuiet] = useState(true);

  // Webhook form
  const [addingHook, setAddingHook] = useState(false);
  const [wName, setWName] = useState('');
  const [wAgentId, setWAgentId] = useState('');
  const [wTemplate, setWTemplate] = useState('Inspect incoming webhook event and alert only if actionable:\n{{payload}}');
  const [wQuiet, setWQuiet] = useState(true);
  const [createdSecret, setCreatedSecret] = useState<{ slug: string; secret: string } | null>(null);

  const loadAll = useCallback(async () => {
    const [r, w] = await Promise.all([api.listRoutines(), api.listWebhooks()]);
    setRoutines(r);
    setWebhooks(w);
  }, []);

  const agentsRef = useRef(agents);
  agentsRef.current = agents;
  const loadAllRef = useRef(loadAll);
  loadAllRef.current = loadAll;

  useEffect(() => {
    if (!open) return;
    setError(null);
    setNotice(null);
    setCreatedSecret(null);
    const firstId = agentsRef.current[0]?.id || '';
    setRAgentId((prev) => prev || firstId);
    setWAgentId((prev) => prev || firstId);
    void loadAllRef.current();
  }, [open]);

  useEffect(() => {
    if (!open || agents.length === 0) return;
    setRAgentId((prev) => prev || agents[0].id);
    setWAgentId((prev) => prev || agents[0].id);
  }, [open, agents]);

  if (!open) return null;

  const agentName = (id: string) => agents.find((a) => a.id === id)?.name ?? id;

  const handleCreateRoutine = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await api.createRoutine({
        name: rName.trim(),
        agentId: rAgentId,
        cronExpr: rCron.trim(),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
        promptMd: rPrompt.trim(),
        quietExitEnabled: rQuiet,
        enabled: true,
      });
      setAddingRoutine(false);
      setRName('');
      await loadAll();
      await onRoutinesChanged();
      setNotice('Cron routine scheduled.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleToggleRoutine = async (r: RoutineRecord) => {
    await api.updateRoutine(r.id, { enabled: !r.enabled });
    await loadAll();
    await onRoutinesChanged();
  };

  const handleRunRoutine = async (r: RoutineRecord) => {
    await api.runRoutineNow(r.id);
    setNotice(`Triggered routine "${r.name}" in background.`);
    await loadAll();
  };

  const handleDeleteRoutine = async (id: string) => {
    await api.deleteRoutine(id);
    await loadAll();
    await onRoutinesChanged();
  };

  const handleCreateWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const { webhook, secret } = await api.createWebhook({
        name: wName.trim(),
        agentId: wAgentId,
        promptTemplate: wTemplate.trim(),
        quietExitEnabled: wQuiet,
        enabled: true,
      });
      setAddingHook(false);
      setWName('');
      setCreatedSecret({ slug: webhook.slug, secret });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleToggleWebhook = async (w: WebhookRecord) => {
    await api.updateWebhook(w.id, { enabled: !w.enabled });
    await loadAll();
  };

  const handleDeleteWebhook = async (id: string) => {
    await api.deleteWebhook(id);
    await loadAll();
  };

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
        aria-label="Routines and Local Webhooks"
        className="w-full max-w-4xl max-h-[88vh] flex flex-col border panel-radius overflow-hidden cc-modal-in"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)', boxShadow: 'var(--shadow-modal)' }}
      >
        <div
          className="shrink-0 px-5 py-3.5 border-b flex items-center justify-between gap-3"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold tracking-[-0.015em]" style={{ color: 'var(--text-primary)' }}>
              Automations &amp; Webhooks
            </h2>
            <p className="text-[12px] mt-0.5 truncate" style={{ color: 'var(--text-muted)' }}>
              Scheduled cron routines with optional quiet_exit and local tainted webhooks.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close automation modal"
            onClick={onClose}
            className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer cc-hover-surface shrink-0"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="shrink-0 flex border-b px-5 gap-4" style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-surface)' }}>
          {(['routines', 'webhooks'] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              className="py-2 font-mono-tech text-[10.5px] font-semibold tracking-[0.14em] uppercase border-b-2 cursor-pointer flex items-center gap-1.5"
              style={{
                borderColor: tab === t ? 'var(--accent-primary)' : 'transparent',
                color: tab === t ? 'var(--accent-primary)' : 'var(--text-muted)',
              }}
            >
              {t === 'routines' ? <Clock className="w-3.5 h-3.5" /> : <Webhook className="w-3.5 h-3.5" />}
              {t === 'routines' ? `ROUTINES (${routines.length})` : `WEBHOOKS (${webhooks.length})`}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3 text-xs">
          {error && (
            <div className="p-2 border" style={{ backgroundColor: 'var(--status-danger-bg)', borderColor: 'var(--status-danger)', color: 'var(--status-danger-text)' }}>
              {error}
            </div>
          )}
          {notice && (
            <div className="p-2 border font-mono-tech" style={{ backgroundColor: 'var(--status-success-bg)', borderColor: 'var(--status-success-muted)', color: 'var(--status-success)' }}>
              ✓ {notice}
            </div>
          )}

          {createdSecret && (
            <div className="p-3 border space-y-2" style={{ backgroundColor: 'var(--accent-bg)', borderColor: 'var(--accent-primary)' }}>
              <div className="font-mono-tech text-[10px] font-semibold" style={{ color: 'var(--accent-primary)' }}>
                SAVE THIS WEBHOOK SECRET NOW (SHOWN ONCE):
              </div>
              <div className="flex items-center gap-2 font-mono-tech text-[11px]">
                <code className="flex-1 p-1.5 bg-black/50 border truncate" style={{ borderColor: 'var(--border-subtle)', color: 'var(--status-success)' }}>
                  {createdSecret.secret}
                </code>
                <button
                  type="button"
                  onClick={() => void navigator.clipboard?.writeText(createdSecret.secret)}
                  className="px-2 py-1 border cursor-pointer"
                  style={{ borderColor: 'var(--border-default)', color: 'var(--accent-primary)' }}
                  title="Copy secret"
                >
                  <Copy className="w-3.5 h-3.5" />
                </button>
              </div>
              <pre className="p-2 bg-black/50 font-mono-tech text-[10px] overflow-x-auto" style={{ color: 'var(--text-secondary)' }}>
{`POST ${window.location.origin}/hooks/${createdSecret.slug}
Header: X-Webhook-Secret: ${createdSecret.secret}`}
              </pre>
            </div>
          )}

          {tab === 'routines' ? (
            !addingRoutine ? (
              <>
                {routines.length === 0 ? (
                  <div className="p-6 text-center border font-mono-tech text-[11px]" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
                    No cron routines scheduled yet.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {routines.map((r) => (
                      <div key={r.id} className="p-3 border control-radius flex items-start justify-between gap-2" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className={`w-2 h-2 rounded-full ${r.enabled ? 'pip-executing' : 'pip-offline'}`} />
                            <span className="font-semibold text-sm" style={{ color: 'var(--text-primary)' }}>{r.name}</span>
                            <code className="font-mono-tech text-[10px] px-1.5 py-0.5 border" style={{ borderColor: 'var(--border-subtle)', color: 'var(--accent-primary)' }}>
                              {r.cronExpr}
                            </code>
                            <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>{agentName(r.agentId)}</span>
                            {r.quietExitEnabled && (
                              <span className="font-mono-tech text-[9px] px-1 border" style={{ borderColor: 'var(--status-success-muted)', color: 'var(--status-success)' }}>
                                QUIET EXIT
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>{r.promptMd}</div>
                          <div className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                            LAST: {r.lastStatus ?? 'never'} · NEXT: {r.nextRunAt ? new Date(r.nextRunAt).toLocaleString() : '—'}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button type="button" onClick={() => void handleRunRoutine(r)} className="inline-flex items-center gap-1 px-2 py-1 border font-mono-tech text-[10px] cursor-pointer" style={{ borderColor: 'var(--status-success-muted)', color: 'var(--status-success)' }}>
                            <Play className="w-3 h-3" /> RUN
                          </button>
                          <button type="button" onClick={() => void handleToggleRoutine(r)} className="px-2 py-1 border font-mono-tech text-[10px] cursor-pointer" style={{ borderColor: 'var(--border-subtle)', color: 'var(--accent-primary)' }}>
                            {r.enabled ? 'PAUSE' : 'ENABLE'}
                          </button>
                          <button type="button" onClick={() => void handleDeleteRoutine(r.id)} className="p-1 border cursor-pointer" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                <button type="button" onClick={() => setAddingRoutine(true)} className="w-full py-2 border control-radius flex items-center justify-center gap-1.5 font-mono-tech text-[11px] font-semibold cursor-pointer" style={{ backgroundColor: 'var(--accent-bg)', borderColor: 'var(--border-default)', color: 'var(--accent-primary)' }}>
                  <Plus className="w-3.5 h-3.5" /> SCHEDULE ROUTINE
                </button>
              </>
            ) : (
              <form onSubmit={(e) => void handleCreateRoutine(e)} className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <label className="space-y-1">
                    <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>NAME</span>
                    <input required value={rName} onChange={(e) => setRName(e.target.value)} className="w-full px-2.5 py-1.5 border outline-none" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} placeholder="Morning Triage" />
                  </label>
                  <label className="space-y-1">
                    <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>AGENT</span>
                    <select value={rAgentId} onChange={(e) => setRAgentId(e.target.value)} className="w-full px-2 py-1.5 border outline-none" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}>
                      {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>CRON (5-FIELD)</span>
                    <input required value={rCron} onChange={(e) => setRCron(e.target.value)} className="w-full px-2.5 py-1.5 border outline-none font-mono-tech" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
                  </label>
                </div>
                <label className="block space-y-1">
                  <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>ROUTINE PROMPT</span>
                  <textarea required rows={3} value={rPrompt} onChange={(e) => setRPrompt(e.target.value)} className="w-full px-2.5 py-1.5 border outline-none" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={rQuiet} onChange={(e) => setRQuiet(e.target.checked)} />
                  <span style={{ color: 'var(--text-secondary)' }}>Allow silent quiet_exit when nothing requires attention</span>
                </label>
                <div className="flex justify-end gap-2 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                  <button type="button" onClick={() => setAddingRoutine(false)} className="px-3 py-1.5 border font-mono-tech text-[10px] cursor-pointer" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>CANCEL</button>
                  <button type="submit" className="px-4 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer" style={{ backgroundColor: 'var(--accent-bg-strong)', borderColor: 'var(--border-focus)', color: 'var(--accent-primary)' }}>CREATE</button>
                </div>
              </form>
            )
          ) : !addingHook ? (
            <>
              {webhooks.length === 0 ? (
                <div className="p-6 text-center border font-mono-tech text-[11px]" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
                  No local HTTP webhooks registered yet.
                </div>
              ) : (
                <div className="space-y-2">
                  {webhooks.map((w) => (
                    <div key={w.id} className="p-3 border control-radius flex items-start justify-between gap-2" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className={`w-2 h-2 rounded-full ${w.enabled ? 'pip-executing' : 'pip-offline'}`} />
                          <span className="font-semibold text-sm" style={{ color: 'var(--text-primary)' }}>{w.name}</span>
                          <code className="font-mono-tech text-[10px] px-1.5 py-0.5 border" style={{ borderColor: 'var(--border-subtle)', color: 'var(--accent-primary)' }}>
                            POST /hooks/{w.slug}
                          </code>
                        </div>
                        <div className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                          AGENT: {agentName(w.agentId)} · TRIGGERS: {w.triggerCount} · TAINT: ALWAYS ON
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button type="button" onClick={() => void handleToggleWebhook(w)} className="px-2 py-1 border font-mono-tech text-[10px] cursor-pointer" style={{ borderColor: 'var(--border-subtle)', color: 'var(--accent-primary)' }}>
                          {w.enabled ? 'PAUSE' : 'ENABLE'}
                        </button>
                        <button type="button" onClick={() => void handleDeleteWebhook(w.id)} className="p-1 border cursor-pointer" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              <button type="button" onClick={() => setAddingHook(true)} className="w-full py-2 border control-radius flex items-center justify-center gap-1.5 font-mono-tech text-[11px] font-semibold cursor-pointer" style={{ backgroundColor: 'var(--accent-bg)', borderColor: 'var(--border-default)', color: 'var(--accent-primary)' }}>
                <Plus className="w-3.5 h-3.5" /> CREATE LOCAL WEBHOOK
              </button>
            </>
          ) : (
            <form onSubmit={(e) => void handleCreateWebhook(e)} className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>WEBHOOK NAME</span>
                  <input required value={wName} onChange={(e) => setWName(e.target.value)} className="w-full px-2.5 py-1.5 border outline-none" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} placeholder="GitHub Alert" />
                </label>
                <label className="space-y-1">
                  <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>TARGET AGENT</span>
                  <select value={wAgentId} onChange={(e) => setWAgentId(e.target.value)} className="w-full px-2 py-1.5 border outline-none" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}>
                    {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>
                </label>
              </div>
              <label className="block space-y-1">
                <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>PROMPT TEMPLATE ({'{{payload}}'})</span>
                <textarea required rows={3} value={wTemplate} onChange={(e) => setWTemplate(e.target.value)} className="w-full px-2.5 py-1.5 border outline-none font-mono-tech text-[11px]" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={wQuiet} onChange={(e) => setWQuiet(e.target.checked)} />
                <span style={{ color: 'var(--text-secondary)' }}>Allow silent quiet_exit</span>
              </label>
              <div className="flex justify-end gap-2 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                <button type="button" onClick={() => setAddingHook(false)} className="px-3 py-1.5 border font-mono-tech text-[10px] cursor-pointer" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>CANCEL</button>
                <button type="submit" className="px-4 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer" style={{ backgroundColor: 'var(--accent-bg-strong)', borderColor: 'var(--border-focus)', color: 'var(--accent-primary)' }}>CREATE</button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
