import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CornerDownLeft, Search } from 'lucide-react';

export interface CommandItem {
  id: string;
  group: string;
  label: string;
  subtitle?: string;
  keywords?: string;
  icon?: ReactNode;
  shortcut?: string;
  statusDot?: 'working' | 'approval' | 'offline';
  onSelect: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  items: CommandItem[];
  placeholder?: string;
}

export function CommandPalette({
  open,
  onClose,
  items,
  placeholder = 'Jump to agent, channel, setting, or action...',
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIndex(0);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 10);
    return () => window.clearTimeout(timer);
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) => {
      const hay = `${item.label} ${item.subtitle ?? ''} ${item.group} ${item.keywords ?? ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [items, query]);

  const grouped = useMemo(() => {
    const map = new Map<string, Array<{ item: CommandItem; flatIndex: number }>>();
    filtered.forEach((item, flatIndex) => {
      const list = map.get(item.group) ?? [];
      list.push({ item, flatIndex });
      map.set(item.group, list);
    });
    return Array.from(map.entries());
  }, [filtered]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const el = listRef.current?.querySelector(`[data-cmd-index="${activeIndex}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((prev) => (filtered.length > 0 ? (prev + 1) % filtered.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((prev) => (filtered.length > 0 ? (prev - 1 + filtered.length) % filtered.length : 0));
      } else if (e.key === 'Home') {
        e.preventDefault();
        setActiveIndex(0);
      } else if (e.key === 'End') {
        e.preventDefault();
        setActiveIndex(Math.max(0, filtered.length - 1));
      } else if (e.key === 'Enter' && filtered[activeIndex]) {
        e.preventDefault();
        const chosen = filtered[activeIndex];
        onClose();
        chosen.onSelect();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, filtered, activeIndex, onClose]);

  if (!open) return null;

  return (
    <div
      data-testid="command-palette-backdrop"
      className="fixed inset-0 z-[70] flex items-start justify-center pt-[12vh] px-4 cc-backdrop-in"
      style={{
        backgroundColor: 'var(--backdrop-bg)',
        backdropFilter: 'blur(8px)',
        WebkitBackdropFilter: 'blur(8px)',
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command Palette"
        data-testid="command-palette"
        className="w-full max-w-xl rounded-2xl border overflow-hidden cc-modal-in"
        style={{
          backgroundColor: 'var(--bg-panel)',
          borderColor: 'var(--border-default)',
          boxShadow: 'var(--shadow-modal)',
        }}
      >
        <div
          className="flex items-center gap-3 px-4 py-3 border-b"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <Search className="w-4 h-4 shrink-0" style={{ color: 'var(--text-muted)' }} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={placeholder}
            aria-label="Search commands"
            className="flex-1 min-w-0 bg-transparent border-0 outline-none text-[14px]"
            style={{ color: 'var(--text-primary)', boxShadow: 'none' }}
          />
          <kbd
            className="px-1.5 py-0.5 rounded text-[10px] font-mono-tech border shrink-0"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-muted)',
            }}
          >
            Esc
          </kbd>
        </div>

        <div ref={listRef} className="max-h-[54vh] overflow-y-auto p-2 space-y-2">
          {filtered.length === 0 ? (
            <div className="py-10 text-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
              No matching commands or items for &ldquo;{query}&rdquo;.
            </div>
          ) : (
            grouped.map(([group, entries]) => (
              <div key={group} className="space-y-0.5">
                <div className="px-2.5 py-1 cc-section-label">{group}</div>
                {entries.map(({ item, flatIndex }) => {
                  const active = flatIndex === activeIndex;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-cmd-index={flatIndex}
                      onMouseEnter={() => setActiveIndex(flatIndex)}
                      onClick={() => {
                        onClose();
                        item.onSelect();
                      }}
                      className="w-full flex items-center justify-between gap-3 px-2.5 py-2 rounded-lg text-left cursor-pointer transition-colors"
                      style={{
                        backgroundColor: active ? 'var(--accent-bg)' : 'transparent',
                        color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                      }}
                    >
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        {item.icon && (
                          <span
                            className="shrink-0 flex items-center justify-center w-6 h-6 rounded-md border"
                            style={{
                              backgroundColor: active ? 'var(--bg-elevated)' : 'var(--bg-surface)',
                              borderColor: 'var(--border-subtle)',
                              color: active ? 'var(--accent-primary)' : 'var(--text-muted)',
                            }}
                          >
                            {item.icon}
                          </span>
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span
                              className="text-[13px] font-medium truncate"
                              style={{ color: 'var(--text-primary)' }}
                            >
                              {item.label}
                            </span>
                            {item.statusDot && (
                              <span
                                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                  item.statusDot === 'working'
                                    ? 'pip-executing'
                                    : item.statusDot === 'approval'
                                      ? 'pip-awaiting'
                                      : 'pip-offline'
                                }`}
                              />
                            )}
                          </div>
                          {item.subtitle && (
                            <div
                              className="text-[11.5px] truncate"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              {item.subtitle}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {item.shortcut && (
                          <kbd
                            className="px-1.5 py-0.5 rounded text-[10px] font-mono-tech border"
                            style={{
                              backgroundColor: 'var(--bg-elevated)',
                              borderColor: 'var(--border-subtle)',
                              color: 'var(--text-muted)',
                            }}
                          >
                            {item.shortcut}
                          </kbd>
                        )}
                        {active && (
                          <CornerDownLeft className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        <div
          className="px-4 py-2 border-t flex items-center justify-between text-[11px]"
          style={{
            backgroundColor: 'var(--bg-base)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--text-muted)',
          }}
        >
          <span>Use ↑ ↓ to navigate · Enter to open</span>
          <span className="font-mono-tech tabular-nums">{filtered.length} items</span>
        </div>
      </div>
    </div>
  );
}
