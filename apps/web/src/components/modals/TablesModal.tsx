import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  SharedRowRecord,
  SharedTableRecord,
  SweepTablesResult,
  TableColumnDef,
} from '@command-center/shared';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Table2,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../../lib/api.js';

interface TablesModalProps {
  open: boolean;
  onClose: () => void;
}

type ColumnType = TableColumnDef['type'];

interface DraftColumn {
  key: string;
  label: string;
  type: ColumnType;
  optionsText: string;
}

const DEFAULT_STATUS_SUGGESTIONS = [
  'open',
  'pending',
  'in_progress',
  'review',
  'blocked',
  'done',
  'pass',
  'fail',
  'low',
  'medium',
  'high',
];

function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return 'recently';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 30) return `${diffDays}d ago`;
  return new Date(ts).toLocaleDateString();
}

function slugifyKey(label: string, fallbackIndex: number): string {
  const cleaned = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || `col_${fallbackIndex + 1}`;
}

function ttlHoursToExpiresAt(ttlHours: string): string | null {
  const trimmed = ttlHours.trim();
  if (!trimmed) return null;
  const hrs = Number(trimmed);
  if (!Number.isFinite(hrs) || hrs <= 0) return null;
  return new Date(Date.now() + hrs * 3600_000).toISOString();
}

function toDraftColumns(columns: TableColumnDef[]): DraftColumn[] {
  return columns.map((c) => ({
    key: c.key,
    label: c.label,
    type: c.type,
    optionsText: c.options?.join(', ') ?? '',
  }));
}

function parseDraftColumns(drafts: DraftColumn[]): TableColumnDef[] {
  const usedKeys = new Set<string>();
  return drafts
    .filter((d) => d.label.trim().length > 0)
    .map((d, idx) => {
      let key = (d.key.trim() || slugifyKey(d.label, idx)).replace(/[^a-zA-Z0-9_]/g, '_');
      if (!key) key = `col_${idx + 1}`;
      if (usedKeys.has(key)) {
        key = `${key}_${idx + 1}`;
      }
      usedKeys.add(key);
      const options =
        d.type === 'status' && d.optionsText.trim()
          ? d.optionsText
              .split(',')
              .map((o) => o.trim())
              .filter(Boolean)
          : undefined;
      return {
        key,
        label: d.label.trim(),
        type: d.type,
        ...(options && options.length > 0 ? { options } : {}),
      };
    });
}

function isTableExpired(table: SharedTableRecord): boolean {
  if (!table.expiresAt) return false;
  const ts = Date.parse(table.expiresAt);
  return Number.isFinite(ts) && ts <= Date.now();
}

export function TablesModal({ open, onClose }: TablesModalProps) {
  const [tables, setTables] = useState<SharedTableRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [rows, setRows] = useState<SharedRowRecord[]>([]);
  const [loadingTables, setLoadingTables] = useState(false);

  // Master list search, batch select, and sweep preview
  const [tableSearch, setTableSearch] = useState('');
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const [sweepPreview, setSweepPreview] = useState<SweepTablesResult | null>(null);
  const [sweepIncludeEmpty, setSweepIncludeEmpty] = useState(false);
  const [sweepBusy, setSweepBusy] = useState(false);

  // Create table form
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [newIsScratch, setNewIsScratch] = useState(false);
  const [newTtlHours, setNewTtlHours] = useState('');
  const [newColumns, setNewColumns] = useState<DraftColumn[]>([
    { key: 'item', label: 'Item', type: 'text', optionsText: '' },
    { key: 'owner', label: 'Owner', type: 'text', optionsText: '' },
    { key: 'status', label: 'Status', type: 'status', optionsText: 'open, in_progress, done' },
  ]);

  // Detail pane: schema editor (collapsed by default), row filter, sort, add row, inline edit
  const [schemaOpen, setSchemaOpen] = useState(false);
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editIsScratch, setEditIsScratch] = useState(false);
  const [editTtlAction, setEditTtlAction] = useState<'keep' | 'none' | '1' | '6' | '24' | '168'>('keep');
  const [editColumns, setEditColumns] = useState<DraftColumn[]>([]);
  const [savingSchema, setSavingSchema] = useState(false);

  const [rowSearch, setRowSearch] = useState('');
  const [sortColKey, setSortColKey] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [rowDraft, setRowDraft] = useState<Record<string, string>>({});
  const [editingCell, setEditingCell] = useState<{ rowId: string; colKey: string; value: string } | null>(null);

  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadTables = useCallback(async () => {
    setLoadingTables(true);
    try {
      const list = await api.listTables();
      setTables(list);
      setSelectedId((prev) => (prev && list.some((t) => t.id === prev) ? prev : list[0]?.id ?? null));
      setCheckedIds((prev) => {
        const valid = new Set(list.map((t) => t.id));
        const next = new Set<string>();
        for (const id of prev) {
          if (valid.has(id)) next.add(id);
        }
        return next;
      });
    } finally {
      setLoadingTables(false);
    }
  }, []);

  const loadRows = useCallback(async (tableId: string) => {
    const res = await api.listTableRows(tableId);
    setRows(res.rows);
  }, []);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setNotice(null);
    setSweepPreview(null);
    setCreating(false);
    setSchemaOpen(false);
    void loadTables();
  }, [open, loadTables]);

  useEffect(() => {
    if (!open || !selectedId) {
      setRows([]);
      return;
    }
    setRowSearch('');
    setSortColKey(null);
    setEditingCell(null);
    setRowDraft({});
    void loadRows(selectedId);
  }, [open, selectedId, loadRows]);

  const activeTable = useMemo(
    () => tables.find((t) => t.id === selectedId) ?? null,
    [tables, selectedId],
  );

  // Sync schema editor draft when active table changes
  useEffect(() => {
    if (!activeTable) return;
    setEditName(activeTable.name);
    setEditDescription(activeTable.description ?? '');
    setEditIsScratch(Boolean(activeTable.isScratch));
    setEditTtlAction('keep');
    setEditColumns(toDraftColumns(activeTable.columns));
    setSchemaOpen(false);
  }, [activeTable?.id]);

  const filteredTables = useMemo(() => {
    const q = tableSearch.trim().toLowerCase();
    if (!q) return tables;
    return tables.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.slug.toLowerCase().includes(q) ||
        (t.description ?? '').toLowerCase().includes(q),
    );
  }, [tables, tableSearch]);

  const filteredAndSortedRows = useMemo(() => {
    const q = rowSearch.trim().toLowerCase();
    let list = rows;
    if (q) {
      list = rows.filter((r) => {
        if (r.createdBy.toLowerCase().includes(q)) return true;
        return Object.values(r.data).some((v) =>
          v !== null && v !== undefined && String(v).toLowerCase().includes(q),
        );
      });
    }
    if (!sortColKey) return list;
    const col = activeTable?.columns.find((c) => c.key === sortColKey);
    const dir = sortDir === 'asc' ? 1 : -1;
    return [...list].sort((a, b) => {
      const av = a.data[sortColKey];
      const bv = b.data[sortColKey];
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      if (col?.type === 'number') {
        const na = Number(av);
        const nb = Number(bv);
        if (Number.isFinite(na) && Number.isFinite(nb)) return (na - nb) * dir;
      }
      return String(av).localeCompare(String(bv), undefined, { numeric: true, sensitivity: 'base' }) * dir;
    });
  }, [rows, rowSearch, sortColKey, sortDir, activeTable?.columns]);

  if (!open) return null;

  const parseCellValueForColumn = (col: TableColumnDef, raw: string): { ok: true; value: unknown } | { ok: false; error: string } => {
    const trimmed = raw.trim();
    if (trimmed === '') return { ok: true, value: null };
    if (col.type === 'number') {
      const parsed = Number(trimmed);
      if (!Number.isFinite(parsed)) {
        return { ok: false, error: `Column "${col.label}" must be a valid finite number.` };
      }
      return { ok: true, value: parsed };
    }
    if ((col.type as string) === 'boolean') {
      return { ok: true, value: trimmed.toLowerCase() === 'true' };
    }
    return { ok: true, value: raw };
  };

  const handleCreateTable = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const cols = parseDraftColumns(newColumns);
    if (!newName.trim() || cols.length === 0) {
      setError('Table name and at least one column are required.');
      return;
    }
    try {
      const expiresAt = newTtlHours ? ttlHoursToExpiresAt(newTtlHours) : null;
      const created = await api.createTable({
        name: newName.trim(),
        description: newDescription.trim(),
        columns: cols,
        isScratch: newIsScratch,
        ...(expiresAt ? { expiresAt } : {}),
      });
      setCreating(false);
      setNewName('');
      setNewDescription('');
      setNewIsScratch(false);
      setNewTtlHours('');
      await loadTables();
      setSelectedId(created.id);
      setNotice(`Created table "${created.name}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveSchema = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeTable) return;
    setError(null);
    setNotice(null);
    const cols = parseDraftColumns(editColumns);
    if (!editName.trim() || cols.length === 0) {
      setError('Table name and at least one column are required.');
      return;
    }
    setSavingSchema(true);
    try {
      const patch: Parameters<typeof api.updateTable>[1] = {
        name: editName.trim(),
        description: editDescription.trim(),
        columns: cols,
        isScratch: editIsScratch,
      };
      if (editTtlAction === 'none') {
        patch.expiresAt = null;
      } else if (editTtlAction !== 'keep') {
        patch.expiresAt = ttlHoursToExpiresAt(editTtlAction);
      }
      const updated = await api.updateTable(activeTable.id, patch);
      await loadTables();
      await loadRows(updated.id);
      setSchemaOpen(false);
      setNotice(`Saved schema changes for "${updated.name}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingSchema(false);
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
      const parsed = parseCellValueForColumn(col, raw);
      if (!parsed.ok) {
        setError(parsed.error);
        return;
      }
      payload[col.key] = parsed.value;
    }
    if (Object.keys(payload).length === 0) {
      setError('Enter at least one field value to add a row.');
      return;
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

  const handleCommitInlineEdit = async () => {
    if (!activeTable || !editingCell) return;
    const row = rows.find((r) => r.id === editingCell.rowId);
    const col = activeTable.columns.find((c) => c.key === editingCell.colKey);
    if (!row || !col) {
      setEditingCell(null);
      return;
    }
    const parsed = parseCellValueForColumn(col, editingCell.value);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    const nextData = { ...row.data, [col.key]: parsed.value };
    setError(null);
    try {
      await api.upsertTableRow(activeTable.id, {
        rowId: row.id,
        data: nextData,
        createdBy: 'operator',
      });
      setEditingCell(null);
      await loadRows(activeTable.id);
      await loadTables();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleToggleSort = (colKey: string) => {
    if (sortColKey !== colKey) {
      setSortColKey(colKey);
      setSortDir('asc');
    } else if (sortDir === 'asc') {
      setSortDir('desc');
    } else {
      setSortColKey(null);
    }
  };

  const handleDeleteSelected = async () => {
    if (checkedIds.size === 0) return;
    setSweepBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.sweepTables({
        tableIds: Array.from(checkedIds),
        dryRun: false,
      });
      setCheckedIds(new Set());
      setSweepPreview(null);
      await loadTables();
      setNotice(`Deleted ${res.deletedCount} selected table(s).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSweepBusy(false);
    }
  };

  const handlePreviewSweep = async (includeEmpty = sweepIncludeEmpty) => {
    setSweepBusy(true);
    setError(null);
    setNotice(null);
    try {
      const preview = await api.sweepTables({
        deleteScratch: true,
        deleteExpired: true,
        ...(includeEmpty ? { deleteEmpty: true } : {}),
        dryRun: true,
      });
      setSweepPreview(preview);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSweepBusy(false);
    }
  };

  const handleConfirmSweep = async () => {
    setSweepBusy(true);
    setError(null);
    try {
      const res = await api.sweepTables({
        deleteScratch: true,
        deleteExpired: true,
        ...(sweepIncludeEmpty ? { deleteEmpty: true } : {}),
        dryRun: false,
      });
      setSweepPreview(null);
      await loadTables();
      setNotice(
        res.deletedCount > 0
          ? `Cleaned up ${res.deletedCount} temporary/expired table(s).`
          : 'No scratch or expired tables needed cleanup.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSweepBusy(false);
    }
  };

  const toggleChecked = (id: string) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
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
        data-testid="tables-modal"
        className="w-full max-w-6xl h-[88vh] flex flex-col border panel-radius overflow-hidden cc-modal-in"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)', boxShadow: 'var(--shadow-modal)' }}
      >
        {/* Top Modal Header */}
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
                Structured SQLite ledgers shared across you and your agents — click any cell to edit inline.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              data-testid="tables-sweep-btn"
              disabled={sweepBusy}
              onClick={() => void handlePreviewSweep(sweepIncludeEmpty)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 border control-radius text-[11px] font-medium cursor-pointer cc-hover-surface disabled:opacity-45"
              style={{ borderColor: 'var(--border-default)', color: 'var(--text-secondary)' }}
              title="Preview and remove scratch or expired tables"
            >
              <Sparkles className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
              Clean Up Scratch / Empty
            </button>
            <button
              type="button"
              data-testid="tables-new-btn"
              onClick={() => setCreating((v) => !v)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 border control-radius text-[11px] font-semibold cursor-pointer"
              style={{ backgroundColor: 'var(--accent-bg)', borderColor: 'var(--accent-primary)', color: 'var(--accent-primary)' }}
            >
              <Plus className="w-3.5 h-3.5" />
              New Table
            </button>
            <button type="button" aria-label="Close tables modal" onClick={onClose} className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer cc-hover-surface shrink-0" style={{ color: 'var(--text-muted)' }}>
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Sweep Preview Banner */}
        {sweepPreview && (
          <div
            data-testid="tables-sweep-preview"
            className="shrink-0 px-5 py-3 border-b flex flex-wrap items-center justify-between gap-3 text-xs"
            style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-default)' }}
          >
            <div className="space-y-1 min-w-0">
              <div className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                {sweepPreview.deletedCount > 0
                  ? `Ready to clean up ${sweepPreview.deletedCount} table(s) (${sweepPreview.keptCount} kept):`
                  : `All clean — 0 scratch or expired tables found (${sweepPreview.keptCount} tables kept).`}
              </div>
              {sweepPreview.deletedTables.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {sweepPreview.deletedTables.map((dt) => (
                    <span
                      key={dt.id}
                      className="px-2 py-0.5 border control-radius text-[11px]"
                      style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-panel)', color: 'var(--text-secondary)' }}
                    >
                      {dt.name} ({dt.reason} · {dt.rowCount} rows)
                    </span>
                  ))}
                </div>
              )}
              <label className="inline-flex items-center gap-1.5 text-[11px] cursor-pointer pt-0.5" style={{ color: 'var(--text-muted)' }}>
                <input
                  type="checkbox"
                  checked={sweepIncludeEmpty}
                  onChange={(e) => {
                    const next = e.target.checked;
                    setSweepIncludeEmpty(next);
                    void handlePreviewSweep(next);
                  }}
                />
                <span>Also include empty durable tables (0 rows)</span>
              </label>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setSweepPreview(null)}
                className="px-2.5 py-1 border control-radius text-[11px] cursor-pointer"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="tables-sweep-confirm-btn"
                disabled={sweepBusy || sweepPreview.deletedCount === 0}
                onClick={() => void handleConfirmSweep()}
                className="px-3 py-1 border control-radius text-[11px] font-semibold cursor-pointer disabled:opacity-40"
                style={{ backgroundColor: 'var(--status-danger)', borderColor: 'var(--status-danger)', color: '#fff' }}
              >
                {sweepBusy ? 'Cleaning...' : `Delete ${sweepPreview.deletedCount} Table(s)`}
              </button>
            </div>
          </div>
        )}

        {/* Master-Detail Body */}
        <div className="flex-1 min-h-0 flex flex-col sm:flex-row overflow-hidden text-xs">
          {/* Left Master List */}
          <div className="sm:w-72 shrink-0 border-b sm:border-b-0 sm:border-r flex flex-col overflow-hidden" style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-base)' }}>
            <div className="p-3 border-b space-y-2" style={{ borderColor: 'var(--border-subtle)' }}>
              <div className="relative">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-muted)' }} />
                <input
                  type="search"
                  data-testid="tables-search-input"
                  value={tableSearch}
                  onChange={(e) => setTableSearch(e.target.value)}
                  placeholder="Search tables..."
                  className="w-full pl-8 pr-2.5 py-1.5 border control-radius text-xs outline-none"
                  style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                />
              </div>
              {checkedIds.size > 0 && (
                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {checkedIds.size} selected
                  </span>
                  <button
                    type="button"
                    data-testid="tables-delete-selected-btn"
                    disabled={sweepBusy}
                    onClick={() => void handleDeleteSelected()}
                    className="inline-flex items-center gap-1 px-2 py-1 border control-radius text-[11px] font-medium cursor-pointer disabled:opacity-45"
                    style={{ backgroundColor: 'var(--status-danger-bg)', borderColor: 'var(--status-danger)', color: 'var(--status-danger-text)' }}
                  >
                    <Trash2 className="w-3 h-3" />
                    Delete Selected ({checkedIds.size})
                  </button>
                </div>
              )}
            </div>

            <div className="flex-1 overflow-y-auto p-2.5 space-y-1.5">
              {loadingTables && tables.length === 0 ? (
                <div className="p-4 text-center text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  Loading tables...
                </div>
              ) : filteredTables.length === 0 ? (
                <div className="p-4 text-center text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {tables.length === 0 ? 'No tables yet. Click New Table to start.' : 'No tables match your search.'}
                </div>
              ) : (
                filteredTables.map((t) => {
                  const active = selectedId === t.id;
                  const checked = checkedIds.has(t.id);
                  const expired = isTableExpired(t);
                  return (
                    <div
                      key={t.id}
                      data-testid={`table-card-${t.slug}`}
                      className="flex items-start gap-2 p-2.5 border control-radius transition-colors"
                      style={{
                        backgroundColor: active ? 'var(--accent-bg)' : 'var(--bg-panel)',
                        borderColor: active ? 'var(--accent-primary)' : 'var(--border-subtle)',
                      }}
                    >
                      <input
                        type="checkbox"
                        aria-label={`Select table ${t.name}`}
                        data-testid={`table-select-${t.slug}`}
                        checked={checked}
                        onChange={() => toggleChecked(t.id)}
                        className="mt-1 cursor-pointer shrink-0"
                      />
                      <button
                        type="button"
                        onClick={() => setSelectedId(t.id)}
                        className="flex-1 min-w-0 text-left cursor-pointer space-y-1"
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="font-semibold truncate text-[12.5px]" style={{ color: 'var(--text-primary)' }}>
                            {t.name}
                          </span>
                          {t.isScratch && (
                            <span
                              data-testid={`table-scratch-badge-${t.slug}`}
                              className="shrink-0 px-1.5 py-0.5 border font-mono-tech text-[9px] uppercase"
                              style={{
                                borderColor: expired ? 'var(--status-danger)' : 'var(--status-warning-border)',
                                backgroundColor: expired ? 'var(--status-danger-bg)' : 'var(--status-warning-bg)',
                                color: expired ? 'var(--status-danger-text)' : 'var(--status-warning-text)',
                              }}
                            >
                              {expired ? 'Expired' : 'Scratch'}
                            </span>
                          )}
                        </div>
                        <div className="font-mono-tech text-[10px] truncate" style={{ color: 'var(--text-muted)' }}>
                          {t.slug}
                        </div>
                        <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                          {t.columns.length} {t.columns.length === 1 ? 'column' : 'columns'} · {t.rowCount}{' '}
                          {t.rowCount === 1 ? 'row' : 'rows'} · updated {formatRelativeTime(t.updatedAt)}
                        </div>
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Right Detail Pane */}
          <div className="flex-1 min-w-0 overflow-y-auto p-4 sm:p-5 space-y-4">
            {notice && (
              <div className="px-3 py-2 border control-radius text-[11.5px] flex items-center justify-between gap-2" style={{ backgroundColor: 'var(--status-success-bg)', borderColor: 'var(--status-success-muted)', color: 'var(--status-success)' }}>
                <span>{notice}</span>
                <button type="button" onClick={() => setNotice(null)} className="cursor-pointer"><X className="w-3.5 h-3.5" /></button>
              </div>
            )}
            {error && (
              <div className="px-3 py-2 border control-radius text-[11.5px] flex items-center justify-between gap-2" style={{ backgroundColor: 'var(--status-danger-bg)', borderColor: 'var(--status-danger)', color: 'var(--status-danger-text)' }}>
                <span>{error}</span>
                <button type="button" onClick={() => setError(null)} className="cursor-pointer"><X className="w-3.5 h-3.5" /></button>
              </div>
            )}

            {/* Create Table Drawer */}
            {creating && (
              <form
                onSubmit={(e) => void handleCreateTable(e)}
                data-testid="create-table-form"
                className="p-4 border control-radius space-y-3"
                style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--accent-primary)' }}
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[13px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                    Create New Table
                  </h3>
                  <button type="button" onClick={() => setCreating(false)} className="cursor-pointer" style={{ color: 'var(--text-muted)' }}>
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="space-y-1">
                    <span className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>Table Name</span>
                    <input
                      required
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      placeholder="e.g. Vendor Leads"
                      className="w-full px-2.5 py-1.5 border control-radius outline-none"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>Description (optional)</span>
                    <input
                      value={newDescription}
                      onChange={(e) => setNewDescription(e.target.value)}
                      placeholder="What this table tracks in plain language"
                      className="w-full px-2.5 py-1.5 border control-radius outline-none"
                      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                    />
                  </label>
                </div>

                {/* Column Builder */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>Columns</span>
                    <button
                      type="button"
                      onClick={() =>
                        setNewColumns((prev) => [
                          ...prev,
                          { key: '', label: '', type: 'text', optionsText: '' },
                        ])
                      }
                      className="inline-flex items-center gap-1 px-2 py-0.5 border control-radius text-[11px] cursor-pointer"
                      style={{ borderColor: 'var(--border-default)', color: 'var(--accent-primary)' }}
                    >
                      <Plus className="w-3 h-3" /> Add Column
                    </button>
                  </div>
                  <div className="space-y-1.5">
                    {newColumns.map((col, idx) => (
                      <div key={idx} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                        <input
                          value={col.label}
                          onChange={(e) =>
                            setNewColumns((prev) =>
                              prev.map((c, i) => (i === idx ? { ...c, label: e.target.value, key: slugifyKey(e.target.value, i) } : c)),
                            )
                          }
                          placeholder="Column name"
                          className="sm:col-span-4 px-2 py-1 border control-radius outline-none"
                          style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                        />
                        <select
                          value={col.type}
                          onChange={(e) =>
                            setNewColumns((prev) =>
                              prev.map((c, i) => (i === idx ? { ...c, type: e.target.value as ColumnType } : c)),
                            )
                          }
                          className="sm:col-span-3 px-2 py-1 border control-radius outline-none"
                          style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                        >
                          <option value="text">Text</option>
                          <option value="number">Number</option>
                          <option value="status">Status</option>
                          <option value="date">Date</option>
                        </select>
                        <input
                          value={col.optionsText}
                          disabled={col.type !== 'status'}
                          onChange={(e) =>
                            setNewColumns((prev) =>
                              prev.map((c, i) => (i === idx ? { ...c, optionsText: e.target.value } : c)),
                            )
                          }
                          placeholder={col.type === 'status' ? 'Options (e.g. open, done)' : 'No options needed'}
                          className="sm:col-span-4 px-2 py-1 border control-radius outline-none disabled:opacity-45"
                          style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                        />
                        <button
                          type="button"
                          disabled={newColumns.length <= 1}
                          onClick={() => setNewColumns((prev) => prev.filter((_, i) => i !== idx))}
                          className="sm:col-span-1 p-1 cursor-pointer disabled:opacity-30 justify-self-end"
                          style={{ color: 'var(--text-muted)' }}
                          title="Remove column"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Scratch / Temporary + TTL */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                  <div className="flex flex-wrap items-center gap-4">
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        data-testid="create-table-scratch-toggle"
                        checked={newIsScratch}
                        onChange={(e) => setNewIsScratch(e.target.checked)}
                      />
                      <span style={{ color: 'var(--text-primary)' }}>Scratch / Temporary table</span>
                    </label>
                    <label className="inline-flex items-center gap-2">
                      <span style={{ color: 'var(--text-muted)' }}>Auto-expire:</span>
                      <select
                        value={newTtlHours}
                        onChange={(e) => setNewTtlHours(e.target.value)}
                        className="px-2 py-1 border control-radius outline-none"
                        style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                      >
                        <option value="">Never</option>
                        <option value="1">After 1 hour</option>
                        <option value="6">After 6 hours</option>
                        <option value="24">After 24 hours</option>
                        <option value="168">After 7 days</option>
                      </select>
                    </label>
                  </div>
                  <div className="flex items-center gap-2">
                    <button type="button" onClick={() => setCreating(false)} className="px-3 py-1.5 border control-radius cursor-pointer" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
                      Cancel
                    </button>
                    <button type="submit" className="px-3.5 py-1.5 border control-radius font-semibold cursor-pointer" style={{ backgroundColor: 'var(--accent-bg-strong)', borderColor: 'var(--accent-primary)', color: 'var(--accent-primary)' }}>
                      Create Table
                    </button>
                  </div>
                </div>
              </form>
            )}

            {!activeTable ? (
              <div className="p-10 border control-radius text-center space-y-2" style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}>
                <Table2 className="w-8 h-8 mx-auto opacity-45" style={{ color: 'var(--accent-primary)' }} />
                <div className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
                  No Shared Table Selected
                </div>
                <p className="text-[12px] max-w-md mx-auto" style={{ color: 'var(--text-muted)' }}>
                  Create a table to share structured rows (leads, checklists, test results, budgets) between you and your agents.
                </p>
              </div>
            ) : (
              <>
                {/* Detail Header */}
                <div className="p-4 border control-radius space-y-2.5" style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="text-[15px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                          {activeTable.name}
                        </h3>
                        <span className="px-1.5 py-0.5 border font-mono-tech text-[10px]" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
                          {activeTable.slug}
                        </span>
                        {activeTable.isScratch && (
                          <span
                            className="px-2 py-0.5 border font-mono-tech text-[9.5px] uppercase"
                            style={{
                              borderColor: isTableExpired(activeTable) ? 'var(--status-danger)' : 'var(--status-warning-border)',
                              backgroundColor: isTableExpired(activeTable) ? 'var(--status-danger-bg)' : 'var(--status-warning-bg)',
                              color: isTableExpired(activeTable) ? 'var(--status-danger-text)' : 'var(--status-warning-text)',
                            }}
                          >
                            {isTableExpired(activeTable) ? 'Scratch · Expired' : 'Scratch / Temporary'}
                          </span>
                        )}
                        {activeTable.expiresAt && (
                          <span className="inline-flex items-center gap-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            <Clock className="w-3 h-3" />
                            Expires {new Date(activeTable.expiresAt).toLocaleString()}
                          </span>
                        )}
                      </div>
                      <p className="text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                        {activeTable.description?.trim()
                          ? activeTable.description
                          : `${activeTable.columns.length} columns · ${rows.length} rows · updated ${formatRelativeTime(activeTable.updatedAt)}`}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        data-testid="table-schema-toggle-btn"
                        aria-expanded={schemaOpen}
                        onClick={() => setSchemaOpen((v) => !v)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 border control-radius text-[11px] font-medium cursor-pointer"
                        style={{
                          backgroundColor: schemaOpen ? 'var(--accent-bg)' : 'var(--bg-input)',
                          borderColor: schemaOpen ? 'var(--accent-primary)' : 'var(--border-subtle)',
                          color: schemaOpen ? 'var(--accent-primary)' : 'var(--text-secondary)',
                        }}
                      >
                        {schemaOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                        Schema Editor
                      </button>
                      <button
                        type="button"
                        onClick={() => void api.deleteTable(activeTable.id).then(loadTables)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 border control-radius text-[11px] cursor-pointer"
                        style={{ borderColor: 'var(--status-danger)', color: 'var(--status-danger-text)' }}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Delete
                      </button>
                    </div>
                  </div>

                  {/* Readable Column-Type Pills */}
                  <div className="flex flex-wrap gap-1.5 pt-1" data-testid="table-column-pills">
                    {activeTable.columns.map((col) => (
                      <span
                        key={col.key}
                        className="px-2 py-0.5 border control-radius text-[11px]"
                        style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                      >
                        <strong style={{ color: 'var(--text-primary)' }}>{col.label}</strong>{' '}
                        <span style={{ color: 'var(--text-muted)' }}>
                          ({col.type}{col.options?.length ? `: ${col.options.join(', ')}` : ''})
                        </span>
                      </span>
                    ))}
                  </div>
                </div>

                {/* Collapsible Schema Editor (Collapsed by default) */}
                {schemaOpen && (
                  <form
                    onSubmit={(e) => void handleSaveSchema(e)}
                    data-testid="table-schema-editor"
                    className="p-4 border control-radius space-y-3"
                    style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-default)' }}
                  >
                    <div className="text-[12px] font-semibold" style={{ color: 'var(--accent-primary)' }}>
                      Schema &amp; Table Settings
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <label className="space-y-1">
                        <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>Name</span>
                        <input
                          required
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                          className="w-full px-2.5 py-1.5 border control-radius outline-none"
                          style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>Description</span>
                        <input
                          value={editDescription}
                          onChange={(e) => setEditDescription(e.target.value)}
                          className="w-full px-2.5 py-1.5 border control-radius outline-none"
                          style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                        />
                      </label>
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>Columns</span>
                        <button
                          type="button"
                          onClick={() =>
                            setEditColumns((prev) => [...prev, { key: '', label: '', type: 'text', optionsText: '' }])
                          }
                          className="inline-flex items-center gap-1 px-2 py-0.5 border control-radius text-[11px] cursor-pointer"
                          style={{ borderColor: 'var(--border-default)', color: 'var(--accent-primary)' }}
                        >
                          <Plus className="w-3 h-3" /> Add Column
                        </button>
                      </div>
                      {editColumns.map((col, idx) => (
                        <div key={idx} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                          <input
                            value={col.label}
                            onChange={(e) =>
                              setEditColumns((prev) =>
                                prev.map((c, i) => (i === idx ? { ...c, label: e.target.value } : c)),
                              )
                            }
                            placeholder="Label"
                            className="sm:col-span-4 px-2 py-1 border control-radius outline-none"
                            style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                          />
                          <select
                            value={col.type}
                            onChange={(e) =>
                              setEditColumns((prev) =>
                                prev.map((c, i) => (i === idx ? { ...c, type: e.target.value as ColumnType } : c)),
                              )
                            }
                            className="sm:col-span-3 px-2 py-1 border control-radius outline-none"
                            style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                          >
                            <option value="text">Text</option>
                            <option value="number">Number</option>
                            <option value="status">Status</option>
                            <option value="date">Date</option>
                          </select>
                          <input
                            value={col.optionsText}
                            disabled={col.type !== 'status'}
                            onChange={(e) =>
                              setEditColumns((prev) =>
                                prev.map((c, i) => (i === idx ? { ...c, optionsText: e.target.value } : c)),
                              )
                            }
                            placeholder={col.type === 'status' ? 'Options (comma-separated)' : 'N/A'}
                            className="sm:col-span-4 px-2 py-1 border control-radius outline-none disabled:opacity-45"
                            style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                          />
                          <button
                            type="button"
                            disabled={editColumns.length <= 1}
                            onClick={() => setEditColumns((prev) => prev.filter((_, i) => i !== idx))}
                            className="sm:col-span-1 p-1 cursor-pointer disabled:opacity-30 justify-self-end"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                      <div className="flex flex-wrap items-center gap-4">
                        <label className="inline-flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={editIsScratch}
                            onChange={(e) => setEditIsScratch(e.target.checked)}
                          />
                          <span style={{ color: 'var(--text-primary)' }}>Scratch / Temporary table</span>
                        </label>
                        <label className="inline-flex items-center gap-2">
                          <span style={{ color: 'var(--text-muted)' }}>Expiration:</span>
                          <select
                            value={editTtlAction}
                            onChange={(e) => setEditTtlAction(e.target.value as typeof editTtlAction)}
                            className="px-2 py-1 border control-radius outline-none"
                            style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                          >
                            <option value="keep">Keep current</option>
                            <option value="none">No expiration</option>
                            <option value="1">1 hour from now</option>
                            <option value="6">6 hours from now</option>
                            <option value="24">24 hours from now</option>
                            <option value="168">7 days from now</option>
                          </select>
                        </label>
                      </div>
                      <button
                        type="submit"
                        disabled={savingSchema}
                        className="px-3.5 py-1.5 border control-radius font-semibold cursor-pointer disabled:opacity-45"
                        style={{ backgroundColor: 'var(--accent-bg-strong)', borderColor: 'var(--accent-primary)', color: 'var(--accent-primary)' }}
                      >
                        {savingSchema ? 'Saving...' : 'Save Schema'}
                      </button>
                    </div>
                  </form>
                )}

                {/* Add Row Form (Typed Inputs) */}
                <form
                  onSubmit={(e) => void handleAddRow(e)}
                  data-testid="table-add-row-form"
                  className="p-3 border control-radius space-y-2"
                  style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)' }}
                >
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                      + Add Row
                    </span>
                    <div className="relative w-full sm:w-56">
                      <Search className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-muted)' }} />
                      <input
                        type="search"
                        data-testid="table-row-search-input"
                        value={rowSearch}
                        onChange={(e) => setRowSearch(e.target.value)}
                        placeholder="Filter rows..."
                        className="w-full pl-7 pr-2 py-1 border control-radius text-[11px] outline-none"
                        style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-2 items-center">
                    {activeTable.columns.map((col) => {
                      const val = rowDraft[col.key] ?? '';
                      if ((col.type as string) === 'boolean') {
                        return (
                          <select
                            key={col.key}
                            aria-label={`Add ${col.label}`}
                            value={val}
                            onChange={(e) => setRowDraft((prev) => ({ ...prev, [col.key]: e.target.value }))}
                            className="flex-1 min-w-[120px] px-2 py-1.5 border control-radius outline-none text-[11.5px]"
                            style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                          >
                            <option value="">{col.label} (boolean)</option>
                            <option value="true">true</option>
                            <option value="false">false</option>
                          </select>
                        );
                      }
                      if (col.type === 'status' && col.options && col.options.length > 0) {
                        return (
                          <select
                            key={col.key}
                            aria-label={`Add ${col.label}`}
                            value={val}
                            onChange={(e) => setRowDraft((prev) => ({ ...prev, [col.key]: e.target.value }))}
                            className="flex-1 min-w-[120px] px-2 py-1.5 border control-radius outline-none text-[11.5px]"
                            style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                          >
                            <option value="">{col.label} (select)</option>
                            {col.options.map((opt) => (
                              <option key={opt} value={opt}>{opt}</option>
                            ))}
                          </select>
                        );
                      }
                      if (col.type === 'status') {
                        const listId = `status-opts-${activeTable.id}-${col.key}`;
                        return (
                          <div key={col.key} className="flex-1 min-w-[120px]">
                            <input
                              type="text"
                              list={listId}
                              aria-label={`Add ${col.label}`}
                              value={val}
                              onChange={(e) => setRowDraft((prev) => ({ ...prev, [col.key]: e.target.value }))}
                              placeholder={`${col.label} (status)`}
                              className="w-full px-2 py-1.5 border control-radius outline-none text-[11.5px]"
                              style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                            />
                            <datalist id={listId}>
                              {DEFAULT_STATUS_SUGGESTIONS.map((s) => (
                                <option key={s} value={s} />
                              ))}
                            </datalist>
                          </div>
                        );
                      }
                      return (
                        <input
                          key={col.key}
                          aria-label={`Add ${col.label}`}
                          type={col.type === 'number' ? 'number' : col.type === 'date' ? 'date' : 'text'}
                          step={col.type === 'number' ? 'any' : undefined}
                          value={val}
                          onChange={(e) => setRowDraft((prev) => ({ ...prev, [col.key]: e.target.value }))}
                          placeholder={`${col.label} (${col.type})`}
                          className="flex-1 min-w-[120px] px-2 py-1.5 border control-radius outline-none text-[11.5px]"
                          style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                        />
                      );
                    })}
                    <button
                      type="submit"
                      data-testid="table-add-row-submit"
                      className="inline-flex items-center gap-1 px-3 py-1.5 border control-radius text-[11px] font-semibold cursor-pointer"
                      style={{ backgroundColor: 'var(--status-success-bg)', borderColor: 'var(--status-success)', color: 'var(--status-success)' }}
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add Row
                    </button>
                  </div>
                </form>

                {/* Data Grid */}
                <div className="overflow-x-auto border control-radius" style={{ borderColor: 'var(--border-subtle)' }}>
                  <table className="w-full border-collapse text-left text-[12px]">
                    <thead>
                      <tr style={{ backgroundColor: 'var(--accent-bg)' }}>
                        {activeTable.columns.map((col) => {
                          const isSorted = sortColKey === col.key;
                          return (
                            <th key={col.key} className="px-3 py-2 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
                              <button
                                type="button"
                                onClick={() => handleToggleSort(col.key)}
                                className="inline-flex items-center gap-1 font-mono-tech text-[10.5px] uppercase cursor-pointer"
                                style={{ color: 'var(--accent-primary)' }}
                              >
                                <span>{col.label}</span>
                                {isSorted ? (
                                  sortDir === 'asc' ? <ArrowUp className="w-3 h-3" /> : <ArrowDown className="w-3 h-3" />
                                ) : (
                                  <ArrowUpDown className="w-3 h-3 opacity-45" />
                                )}
                              </button>
                            </th>
                          );
                        })}
                        <th className="px-3 py-2 border-b font-mono-tech text-[10.5px] uppercase" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
                          Updated By
                        </th>
                        <th className="px-2 py-2 border-b w-10" style={{ borderColor: 'var(--border-subtle)' }} />
                      </tr>
                    </thead>
                    <tbody>
                      {filteredAndSortedRows.length === 0 ? (
                        <tr>
                          <td colSpan={activeTable.columns.length + 2} className="px-4 py-8 text-center text-[12px]" style={{ color: 'var(--text-muted)' }}>
                            {rows.length === 0
                              ? 'No rows in this table yet. Use the "+ Add Row" bar above to insert one.'
                              : 'No rows match your current filter.'}
                          </td>
                        </tr>
                      ) : (
                        filteredAndSortedRows.map((row) => (
                          <tr key={row.id} className="border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                            {activeTable.columns.map((col) => {
                              const isEditing = editingCell?.rowId === row.id && editingCell.colKey === col.key;
                              const rawDisplay = row.data[col.key] == null ? '' : String(row.data[col.key]);
                              return (
                                <td key={col.key} className="px-3 py-2 align-middle" style={{ color: 'var(--text-primary)' }}>
                                  {isEditing ? (
                                    <div className="flex items-center gap-1">
                                      {(col.type as string) === 'boolean' ? (
                                        <select
                                          autoFocus
                                          value={editingCell.value}
                                          onChange={(e) => setEditingCell({ ...editingCell, value: e.target.value })}
                                          onKeyDown={(e) => {
                                            if (e.key === 'Escape') setEditingCell(null);
                                            if (e.key === 'Enter') void handleCommitInlineEdit();
                                          }}
                                          className="px-1.5 py-0.5 border control-radius text-xs outline-none"
                                          style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--accent-primary)', color: 'var(--text-primary)' }}
                                        >
                                          <option value="">-- Clear --</option>
                                          <option value="true">true</option>
                                          <option value="false">false</option>
                                        </select>
                                      ) : col.type === 'status' && col.options && col.options.length > 0 ? (
                                        <select
                                          autoFocus
                                          value={editingCell.value}
                                          onChange={(e) => setEditingCell({ ...editingCell, value: e.target.value })}
                                          onKeyDown={(e) => {
                                            if (e.key === 'Escape') setEditingCell(null);
                                            if (e.key === 'Enter') void handleCommitInlineEdit();
                                          }}
                                          className="px-1.5 py-0.5 border control-radius text-xs outline-none"
                                          style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--accent-primary)', color: 'var(--text-primary)' }}
                                        >
                                          <option value="">-- Clear --</option>
                                          {col.options.map((opt) => (
                                            <option key={opt} value={opt}>{opt}</option>
                                          ))}
                                        </select>
                                      ) : (
                                        <input
                                          autoFocus
                                          type={col.type === 'number' ? 'number' : col.type === 'date' ? 'date' : 'text'}
                                          step={col.type === 'number' ? 'any' : undefined}
                                          value={editingCell.value}
                                          onChange={(e) => setEditingCell({ ...editingCell, value: e.target.value })}
                                          onKeyDown={(e) => {
                                            if (e.key === 'Escape') setEditingCell(null);
                                            if (e.key === 'Enter') void handleCommitInlineEdit();
                                          }}
                                          className="w-full min-w-[90px] px-1.5 py-0.5 border control-radius text-xs outline-none"
                                          style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--accent-primary)', color: 'var(--text-primary)' }}
                                        />
                                      )}
                                      <button
                                        type="button"
                                        aria-label="Save cell"
                                        onClick={() => void handleCommitInlineEdit()}
                                        className="p-0.5 cursor-pointer"
                                        style={{ color: 'var(--status-success)' }}
                                      >
                                        <Check className="w-3.5 h-3.5" />
                                      </button>
                                      <button
                                        type="button"
                                        aria-label="Cancel cell edit"
                                        onClick={() => setEditingCell(null)}
                                        className="p-0.5 cursor-pointer"
                                        style={{ color: 'var(--text-muted)' }}
                                      >
                                        <X className="w-3.5 h-3.5" />
                                      </button>
                                    </div>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => setEditingCell({ rowId: row.id, colKey: col.key, value: rawDisplay })}
                                      className="group inline-flex items-center gap-1.5 text-left w-full cursor-pointer rounded px-1 -mx-1 py-0.5 hover:bg-white/5"
                                      title="Click to edit cell"
                                    >
                                      <span className={rawDisplay ? '' : 'opacity-40 italic'}>
                                        {rawDisplay || 'empty'}
                                      </span>
                                      <Pencil className="w-2.5 h-2.5 opacity-0 group-hover:opacity-60 shrink-0" style={{ color: 'var(--text-muted)' }} />
                                    </button>
                                  )}
                                </td>
                              );
                            })}
                            <td className="px-3 py-2 font-mono-tech text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                              {row.createdBy}
                            </td>
                            <td className="px-2 py-2 text-right">
                              <button
                                type="button"
                                aria-label="Delete row"
                                onClick={() => void api.deleteTableRow(activeTable.id, row.id).then(() => loadRows(activeTable.id)).then(loadTables)}
                                className="p-1 cursor-pointer hover:opacity-80"
                                style={{ color: 'var(--text-muted)' }}
                                title="Delete row"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </td>
                          </tr>
                        ))
                      )}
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
