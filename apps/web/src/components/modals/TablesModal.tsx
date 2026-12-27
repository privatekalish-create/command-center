import { useCallback, useEffect, useState } from 'react';
import type { SharedRowRecord, SharedTableRecord } from '@command-center/shared';
import { Plus, Table2, Trash2, X } from 'lucide-react';
import { api } from '../../lib/api.js';

interface TablesModalProps {
  open: boolean;
  onClose: () => void;
}

export function TablesModal({ open, onClose }: TablesModalProps) {
  const [tables, setTables] = useState<SharedTableRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [rows, setRows] = useState<SharedRowRecord[]>([]);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newCols, setNewCols] = useState('item, owner, status');
  const [rowDraft, setRowDraft] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  const loadTables = useCallback(async () => {
    const list = await api.listTables();
    setTables(list);
    setSelectedId((prev) => (prev && list.some((t) => t.id === prev) ? prev : list[0]?.id ?? null));
  }, []);

  const loadRows = useCallback(async (tableId: string) => {
    const res = await api.listTableRows(tableId);
    setRows(res.rows);
  }, []);

  useEffect(() => {
    if (!open) return;
    setError(null);
    void loadTables();
  }, [open, loadTables]);

  useEffect(() => {
    if (!open || !selectedId) {
      setRows([]);
      return;
    }
    void loadRows(selectedId);
  }, [open, selectedId, loadRows]);

  if (!open) return null;

  const activeTable = tables.find((t) => t.id === selectedId) ?? null;

  const handleCreateTable = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const cols = newCols
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((label) => ({
        key: label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'col',
        label,
        type: 'text' as const,
      }));
    if (!newName.trim() || cols.length === 0) return;
    try {
      const created = await api.createTable({ name: newName.trim(), description: '', columns: cols });
      setCreating(false);
      setNewName('');
      await loadTables();
      setSelectedId(created.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleAddRow = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeTable) return;
    setError(null);
    const payload: Record<string, unknown> = {};
    for (const col of activeTable.columns) {
      const raw = rowDraft[col.key] ?? '';
      if (raw.trim() === '') continue;
      if (col.type === 'number') {
        const parsed = Number(raw);
        if (!Number.isFinite(parsed)) {
          setError(`Column "${col.label}" must be a valid finite number.`);
          return;
        }
        payload[col.key] = parsed;
      } else {
        payload[col.key] = raw;
      }
    }
    try {
      await api.upsertTableRow(activeTable.id, { data: payload, createdBy: 'operator' });
      setRowDraft({});
      await loadRows(activeTable.id);
      await loadTables();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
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
        aria-label="Shared Structured Tables"
        className="w-full max-w-5xl max-h-[88vh] flex flex-col border panel-radius overflow-hidden cc-modal-in"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)', boxShadow: 'var(--shadow-modal)' }}
      >
        <div className="shrink-0 px-5 py-3.5 border-b flex items-center justify-between gap-3" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-8 h-8 rounded-lg flex items-center justify-center border shrink-0" style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)', color: 'var(--accent-primary)' }}>
              <Table2 className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold tracking-[-0.015em]" style={{ color: 'var(--text-primary)' }}>
                Shared Tables
              </h2>
              <p className="text-[12px] truncate" style={{ color: 'var(--text-muted)' }}>
                Structured SQLite ledgers readable &amp; editable by you and your agents.
              </p>
            </div>
          </div>
          <button type="button" aria-label="Close tables modal" onClick={onClose} className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer cc-hover-surface shrink-0" style={{ color: 'var(--text-muted)' }}>
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 flex flex-col sm:flex-row overflow-hidden text-xs">
          {/* Table List */}
          <div className="sm:w-56 shrink-0 border-b sm:border-b-0 sm:border-r p-3 space-y-2 overflow-y-auto" style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-base)' }}>
            {tables.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setSelectedId(t.id)}
                className="w-full text-left px-2.5 py-2 border control-radius cursor-pointer"
                style={{
                  backgroundColor: selectedId === t.id ? 'var(--accent-bg)' : 'transparent',
                  borderColor: selectedId === t.id ? 'var(--accent-primary)' : 'transparent',
                }}
              >
                <div className="font-semibold truncate" style={{ color: 'var(--text-primary)' }}>{t.name}</div>
                <div className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                  {t.slug} · {t.rowCount} rows
                </div>
              </button>
            ))}
            <button type="button" onClick={() => setCreating((v) => !v)} className="w-full py-1.5 border control-radius font-mono-tech text-[10px] cursor-pointer flex items-center justify-center gap-1" style={{ borderColor: 'var(--border-default)', color: 'var(--accent-primary)' }}>
              <Plus className="w-3 h-3" /> NEW TABLE
            </button>
          </div>

          {/* Active Table Body */}
          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            {error && <div className="p-2 border" style={{ backgroundColor: 'var(--status-danger-bg)', borderColor: 'var(--status-danger)', color: 'var(--status-danger-text)' }}>{error}</div>}

            {creating && (
              <form onSubmit={(e) => void handleCreateTable(e)} className="p-3 border space-y-2.5" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-default)' }}>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <input required value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Table Name (e.g. Research Matrix)" className="px-2.5 py-1.5 border outline-none" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
                  <input required value={newCols} onChange={(e) => setNewCols(e.target.value)} placeholder="Columns (comma-separated)" className="px-2.5 py-1.5 border outline-none font-mono-tech" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
                </div>
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setCreating(false)} className="px-2.5 py-1 border font-mono-tech text-[10px] cursor-pointer" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>CANCEL</button>
                  <button type="submit" className="px-3 py-1 border font-mono-tech text-[10px] font-semibold cursor-pointer" style={{ borderColor: 'var(--accent-primary)', color: 'var(--accent-primary)' }}>CREATE</button>
                </div>
              </form>
            )}

            {!activeTable ? (
              <div className="p-6 text-center font-mono-tech text-[11px]" style={{ color: 'var(--text-muted)' }}>
                No shared tables yet. Click <strong>NEW TABLE</strong> to create one.
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono-tech text-[11px] font-semibold" style={{ color: 'var(--accent-primary)' }}>
                    {activeTable.name.toUpperCase()} ({rows.length} rows)
                  </span>
                  <button type="button" onClick={() => void api.deleteTable(activeTable.id).then(loadTables)} className="inline-flex items-center gap-1 px-2 py-1 border font-mono-tech text-[10px] cursor-pointer" style={{ borderColor: 'var(--status-danger)', color: 'var(--status-danger-text)' }}>
                    <Trash2 className="w-3 h-3" /> DELETE
                  </button>
                </div>

                {/* Add Row Form */}
                {error && (
                  <div className="px-2.5 py-1.5 border text-[11px]" style={{ borderColor: 'var(--status-danger)', backgroundColor: 'var(--status-danger-bg)', color: 'var(--status-danger-text)' }}>
                    {error}
                  </div>
                )}
                <form onSubmit={(e) => void handleAddRow(e)} className="flex flex-wrap gap-2 items-center p-2 border" style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}>
                  {activeTable.columns.map((col) => (
                    <input
                      key={col.key}
                      type={col.type === 'number' ? 'number' : col.type === 'date' ? 'date' : 'text'}
                      step={col.type === 'number' ? 'any' : undefined}
                      value={rowDraft[col.key] ?? ''}
                      onChange={(e) => setRowDraft((prev) => ({ ...prev, [col.key]: e.target.value }))}
                      placeholder={`${col.label} (${col.type})`}
                      className="flex-1 min-w-[110px] px-2 py-1 border outline-none text-[11px]"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                    />
                  ))}
                  <button type="submit" className="px-3 py-1 border font-mono-tech text-[10px] font-semibold cursor-pointer" style={{ borderColor: 'var(--status-success)', color: 'var(--status-success)' }}>
                    ADD ROW
                  </button>
                </form>

                <div className="overflow-x-auto border" style={{ borderColor: 'var(--border-subtle)' }}>
                  <table className="w-full border-collapse text-left text-[11.5px]">
                    <thead>
                      <tr style={{ backgroundColor: 'var(--accent-bg)' }}>
                        {activeTable.columns.map((col) => (
                          <th key={col.key} className="px-3 py-2 border-b font-mono-tech text-[10px] uppercase" style={{ borderColor: 'var(--border-subtle)', color: 'var(--accent-primary)' }}>
                            {col.label}
                          </th>
                        ))}
                        <th className="px-3 py-2 border-b font-mono-tech text-[10px] uppercase" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>By</th>
                        <th className="px-2 py-2 border-b" style={{ borderColor: 'var(--border-subtle)' }} />
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row) => (
                        <tr key={row.id} className="border-t" style={{ borderColor: 'var(--accent-bg)' }}>
                          {activeTable.columns.map((col) => (
                            <td key={col.key} className="px-3 py-2" style={{ color: 'var(--text-primary)' }}>
                              {String(row.data[col.key] ?? '')}
                            </td>
                          ))}
                          <td className="px-3 py-2 font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>
                            {row.createdBy}
                          </td>
                          <td className="px-2 py-2 text-right">
                            <button type="button" onClick={() => void api.deleteTableRow(activeTable.id, row.id).then(() => loadRows(activeTable.id)).then(loadTables)} className="cursor-pointer" style={{ color: 'var(--text-muted)' }}>
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
