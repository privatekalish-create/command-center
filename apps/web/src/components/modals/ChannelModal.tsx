import { useEffect, useRef, useState } from 'react';
import type { AgentRecord, ChannelWithMembers } from '@command-center/shared';
import { Eraser, Hash, Trash2, X } from 'lucide-react';
import { api } from '../../lib/api.js';

interface ChannelModalProps {
  open: boolean;
  agents: AgentRecord[];
  editingChannel?: ChannelWithMembers | null;
  onClose: () => void;
  onCreated: (channel: ChannelWithMembers) => void;
  onUpdated?: (channel: ChannelWithMembers) => void;
  onCleared?: (channelId: string) => void;
  onDeleted?: (channelId: string) => void;
}

export function ChannelModal({
  open,
  agents,
  editingChannel = null,
  onClose,
  onCreated,
  onUpdated,
  onCleared,
  onDeleted,
}: ChannelModalProps) {
  const [name, setName] = useState('');
  const [coordinatorId, setCoordinatorId] = useState('');
  const [memberIds, setMemberIds] = useState<string[]>([]);
  const [maxHops, setMaxHops] = useState(4);
  const [saving, setSaving] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const agentsRef = useRef(agents);
  agentsRef.current = agents;

  useEffect(() => {
    if (!open) return;
    setError(null);
    setConfirmClear(false);
    setConfirmDelete(false);
    if (editingChannel) {
      setName(editingChannel.name);
      setCoordinatorId(editingChannel.coordinatorAgentId ?? editingChannel.memberAgentIds[0] ?? agentsRef.current[0]?.id ?? '');
      setMemberIds(editingChannel.memberAgentIds);
      setMaxHops(editingChannel.maxHandoffHops ?? 4);
    } else {
      setName('');
      setMaxHops(4);
      const list = agentsRef.current;
      const coord = list[0]?.id ?? '';
      setCoordinatorId(coord);
      setMemberIds(list.map((a) => a.id));
    }
  }, [open, editingChannel]);

  if (!open) return null;

  const isEdit = Boolean(editingChannel);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !coordinatorId) return;
    setSaving(true);
    setError(null);
    try {
      const payload = {
        name: name.trim().replace(/^#+/, ''),
        coordinatorAgentId: coordinatorId,
        memberAgentIds: Array.from(new Set([coordinatorId, ...memberIds])),
        maxHandoffHops: maxHops,
      };
      if (editingChannel) {
        const updated = await api.updateChannel(editingChannel.id, payload);
        onUpdated?.(updated);
      } else {
        const channel = await api.createChannel(payload);
        onCreated(channel);
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleClear = async () => {
    if (!editingChannel) return;
    setSaving(true);
    setError(null);
    try {
      await api.clearChannelMessages(editingChannel.id);
      onCleared?.(editingChannel.id);
      setConfirmClear(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!editingChannel) return;
    setSaving(true);
    setError(null);
    try {
      await api.deleteChannel(editingChannel.id);
      onDeleted?.(editingChannel.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 cc-backdrop-in"
      style={{ backgroundColor: 'var(--backdrop-bg)', backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={isEdit ? `Manage Channel #${editingChannel?.name}` : 'Create Multi-Agent Channel'}
        className="w-full max-w-lg border panel-radius overflow-hidden cc-modal-in"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)', boxShadow: 'var(--shadow-modal)' }}
      >
        <div className="px-5 py-3.5 border-b flex items-center justify-between gap-3" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-8 h-8 rounded-lg flex items-center justify-center border shrink-0" style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)', color: 'var(--accent-primary)' }}>
              <Hash className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold tracking-[-0.015em]" style={{ color: 'var(--text-primary)' }}>
                {isEdit ? `Channel Settings — #${editingChannel?.name}` : 'Create Channel'}
              </h2>
              <p className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
                {isEdit
                  ? 'Manage room members, coordinator, messages, or delete this channel'
                  : 'Multi-agent collaboration room'}
              </p>
            </div>
          </div>
          <button type="button" aria-label="Close channel modal" onClick={onClose} className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer cc-hover-surface" style={{ color: 'var(--text-muted)' }}>
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-5 space-y-3.5 text-xs">
          {error && (
            <div className="p-2 border" style={{ backgroundColor: 'var(--status-danger-bg)', borderColor: 'var(--status-danger)', color: 'var(--status-danger-text)' }}>
              {error}
            </div>
          )}

          <label className="block space-y-1">
            <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>CHANNEL NAME</span>
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="research-bay"
              className="w-full px-2.5 py-1.5 border outline-none"
              style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
            />
          </label>

          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1">
              <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>COORDINATOR</span>
              <select
                value={coordinatorId}
                onChange={(e) => setCoordinatorId(e.target.value)}
                className="w-full px-2 py-1.5 border outline-none"
                style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
              >
                {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </label>
            <label className="space-y-1">
              <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>MAX HANDOFF HOPS</span>
              <input
                type="number"
                min={1}
                max={10}
                value={maxHops}
                onChange={(e) => setMaxHops(Math.max(1, Math.min(10, Number(e.target.value) || 4)))}
                className="w-full px-2.5 py-1.5 border outline-none font-mono-tech"
                style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
              />
            </label>
          </div>

          <div className="space-y-1.5">
            <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>SPECIALIST MEMBERS</span>
            <div className="flex flex-wrap gap-2">
              {agents.map((a) => {
                const isCoord = a.id === coordinatorId;
                const checked = isCoord || memberIds.includes(a.id);
                return (
                  <label
                    key={a.id}
                    className="inline-flex items-center gap-1.5 px-2 py-1 border font-mono-tech text-[10px] cursor-pointer"
                    style={{
                      borderColor: checked ? 'var(--status-success)' : 'var(--border-subtle)',
                      color: checked ? 'var(--status-success)' : 'var(--text-secondary)',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={isCoord}
                      onChange={() =>
                        setMemberIds((prev) => (prev.includes(a.id) ? prev.filter((id) => id !== a.id) : [...prev, a.id]))
                      }
                    />
                    {a.name}
                  </label>
                );
              })}
            </div>
          </div>

          {isEdit && editingChannel && (
            <div
              className="p-3 border panel-radius space-y-2.5"
              style={{ borderColor: 'var(--status-danger)', backgroundColor: 'var(--status-danger-bg)' }}
            >
              <div className="font-mono-tech text-[10px] uppercase tracking-wider font-semibold" style={{ color: 'var(--status-danger-text)' }}>
                Channel Actions (Agents are NOT deleted)
              </div>
              <p className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                Clearing messages or deleting <strong style={{ color: 'var(--text-primary)' }}>#{editingChannel.name}</strong> only affects this channel. Member agents, their Persona/MEMORY, and their workspaces remain untouched.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                {!confirmClear ? (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => { setConfirmClear(true); setConfirmDelete(false); }}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer"
                    style={{ borderColor: 'var(--border-default)', backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                  >
                    <Eraser className="w-3 h-3" />
                    CLEAR MESSAGES
                  </button>
                ) : (
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-primary)' }}>
                      Clear #{editingChannel.name}?
                    </span>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => setConfirmClear(false)}
                      className="px-2 py-1 border font-mono-tech text-[9.5px] cursor-pointer"
                      style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                    >
                      CANCEL
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleClear()}
                      className="px-2 py-1 border font-mono-tech text-[9.5px] font-semibold cursor-pointer"
                      style={{ backgroundColor: 'var(--accent-bg-strong)', borderColor: 'var(--border-focus)', color: 'var(--accent-primary)' }}
                    >
                      CONFIRM CLEAR
                    </button>
                  </div>
                )}

                {!confirmDelete ? (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => { setConfirmDelete(true); setConfirmClear(false); }}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 border control-radius font-mono-tech text-[10px] cursor-pointer"
                    style={{ borderColor: 'var(--status-danger)', backgroundColor: 'var(--bg-surface)', color: 'var(--status-danger-text)' }}
                  >
                    <Trash2 className="w-3 h-3" />
                    DELETE CHANNEL
                  </button>
                ) : (
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono-tech text-[10px] font-semibold" style={{ color: 'var(--status-danger-text)' }}>
                      Delete channel #{editingChannel.name}?
                    </span>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => setConfirmDelete(false)}
                      className="px-2 py-1 border font-mono-tech text-[9.5px] cursor-pointer"
                      style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                    >
                      CANCEL
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleDelete()}
                      className="px-2 py-1 border font-mono-tech text-[9.5px] font-semibold cursor-pointer"
                      style={{ backgroundColor: 'var(--status-danger)', borderColor: 'var(--status-danger)', color: '#fff' }}
                    >
                      DELETE CHANNEL
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
            <button type="button" onClick={onClose} className="px-3 py-1.5 border font-mono-tech text-[10px] cursor-pointer" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>CANCEL</button>
            <button type="submit" disabled={saving} className="px-4 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer" style={{ backgroundColor: 'var(--accent-bg-strong)', borderColor: 'var(--border-focus)', color: 'var(--accent-primary)' }}>
              {saving ? 'SAVING...' : isEdit ? 'SAVE CHANNEL' : 'CREATE ROOM'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
