import { useEffect, useRef, useState } from 'react';
import type { AgentRecord, ChannelWithMembers } from '@command-center/shared';
import { Hash, X } from 'lucide-react';
import { api } from '../../lib/api.js';

interface ChannelModalProps {
  open: boolean;
  agents: AgentRecord[];
  onClose: () => void;
  onCreated: (channel: ChannelWithMembers) => void;
}

export function ChannelModal({ open, agents, onClose, onCreated }: ChannelModalProps) {
  const [name, setName] = useState('');
  const [coordinatorId, setCoordinatorId] = useState('');
  const [memberIds, setMemberIds] = useState<string[]>([]);
  const [maxHops, setMaxHops] = useState(4);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const agentsRef = useRef(agents);
  agentsRef.current = agents;

  useEffect(() => {
    if (!open) return;
    setError(null);
    setName('');
    setMaxHops(4);
    const list = agentsRef.current;
    const coord = list[0]?.id ?? '';
    setCoordinatorId(coord);
    setMemberIds(list.map((a) => a.id));
  }, [open]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !coordinatorId) return;
    setSaving(true);
    setError(null);
    try {
      const channel = await api.createChannel({
        name: name.trim().replace(/^#+/, ''),
        coordinatorAgentId: coordinatorId,
        memberAgentIds: Array.from(new Set([coordinatorId, ...memberIds])),
        maxHandoffHops: maxHops,
      });
      onCreated(channel);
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
        aria-label="Create Multi-Agent Channel"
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
                Create Channel
              </h2>
              <p className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
                Multi-agent collaboration room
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

          <div className="flex justify-end gap-2 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
            <button type="button" onClick={onClose} className="px-3 py-1.5 border font-mono-tech text-[10px] cursor-pointer" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>CANCEL</button>
            <button type="submit" disabled={saving} className="px-4 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer" style={{ backgroundColor: 'var(--accent-bg-strong)', borderColor: 'var(--border-focus)', color: 'var(--accent-primary)' }}>
              {saving ? 'CREATING...' : 'CREATE ROOM'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
