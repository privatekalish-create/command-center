import { useEffect, useRef, useState } from 'react';
import { Camera, FileText, FolderPlus, Image as ImageIcon, Plus, Video } from 'lucide-react';

interface ComposerActionMenuProps {
  disabled?: boolean;
  onTakePhoto: () => void;
  onInsertImage: () => void;
  onSavePhotoToWorkspace: () => void;
  onInsertFile: () => void;
  onTeachTask: () => void;
  keepOriginal?: boolean;
  onToggleKeepOriginal?: () => void;
}

export function ComposerActionMenu({
  disabled,
  onTakePhoto,
  onInsertImage,
  onSavePhotoToWorkspace,
  onInsertFile,
  onTeachTask,
  keepOriginal = false,
  onToggleKeepOriginal,
}: ComposerActionMenuProps) {
  const [open, setOpen] = useState(false);
  const [focusIdx, setFocusIdx] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const items = [
    {
      id: 'take-photo',
      label: 'Take Photo',
      hint: 'Use camera directly',
      icon: <Camera className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />,
      onSelect: onTakePhoto,
    },
    {
      id: 'photo-library',
      label: 'Attach Image',
      hint: 'Attach PNG, JPG, WebP, GIF to chat',
      icon: <ImageIcon className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />,
      onSelect: onInsertImage,
    },
    {
      id: 'save-workspace-photo',
      label: 'Save Image to Workspace (photos/)',
      hint: 'Store in workspace photos/ folder',
      icon: <FolderPlus className="w-4 h-4 shrink-0" style={{ color: 'var(--status-warning-text, #fbbf24)' }} />,
      onSelect: onSavePhotoToWorkspace,
    },
    {
      id: 'file',
      label: 'Upload File',
      hint: 'PDF, docs, CSV, code',
      icon: <FileText className="w-4 h-4 shrink-0" style={{ color: 'var(--status-success)' }} />,
      onSelect: onInsertFile,
    },
    {
      id: 'teach',
      label: 'Teach a Task',
      hint: 'Record browser or desktop VM workflow',
      icon: <Video className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />,
      onSelect: onTeachTask,
    },
  ];

  useEffect(() => {
    if (!open) return;
    setFocusIdx(0);
    const t = setTimeout(() => {
      itemRefs.current[0]?.focus();
    }, 0);
    const onMouseDown = (ev: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(ev.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      clearTimeout(t);
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  const handleMenuKeyDown = (ev: React.KeyboardEvent<HTMLDivElement>) => {
    if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      const next = (focusIdx + 1) % items.length;
      setFocusIdx(next);
      itemRefs.current[next]?.focus();
    } else if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      const prev = (focusIdx - 1 + items.length) % items.length;
      setFocusIdx(prev);
      itemRefs.current[prev]?.focus();
    } else if (ev.key === 'Home') {
      ev.preventDefault();
      setFocusIdx(0);
      itemRefs.current[0]?.focus();
    } else if (ev.key === 'End') {
      ev.preventDefault();
      const last = items.length - 1;
      setFocusIdx(last);
      itemRefs.current[last]?.focus();
    }
  };

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Add attachment or action"
        title="Take photo, attach image/file, or Teach a Task"
        data-testid="composer-action-menu-trigger"
        onClick={() => setOpen((v) => !v)}
        className="w-11 h-11 sm:w-8 sm:h-8 flex items-center justify-center border rounded-lg cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed cc-hover-surface transition-transform"
        style={{
          backgroundColor: open ? 'var(--accent-bg-strong)' : 'transparent',
          borderColor: open ? 'var(--border-focus)' : 'var(--border-subtle)',
          color: open ? 'var(--accent-primary)' : 'var(--text-secondary)',
        }}
      >
        <Plus className={`w-5 h-5 sm:w-4 sm:h-4 transition-transform ${open ? 'rotate-45' : ''}`} />
      </button>

      {open && (
        <div
          role="menu"
          aria-label="Composer actions"
          onKeyDown={handleMenuKeyDown}
          className="absolute bottom-full left-0 mb-2 w-64 max-w-[calc(100vw-2rem)] border rounded-xl p-1.5 z-40 space-y-0.5 cc-modal-in"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-default)',
            boxShadow: 'var(--shadow-popover)',
          }}
        >
          {items.map((item, idx) => (
            <button
              key={item.id}
              ref={(el) => {
                itemRefs.current[idx] = el;
              }}
              type="button"
              role="menuitem"
              data-testid={`composer-menu-${item.id}`}
              onMouseEnter={() => setFocusIdx(idx)}
              onClick={() => {
                setOpen(false);
                item.onSelect();
              }}
              className="w-full min-h-[44px] sm:min-h-0 flex items-center gap-2.5 px-2.5 py-2 text-left control-radius cursor-pointer outline-none transition-colors"
              style={{
                backgroundColor: focusIdx === idx ? 'var(--accent-bg)' : 'transparent',
                color: 'var(--text-primary)',
              }}
            >
              {item.icon}
              <div className="min-w-0 flex-1">
                <div className="text-xs font-medium leading-tight">{item.label}</div>
                <div className="font-mono-tech text-[9.5px] leading-tight mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  {item.hint}
                </div>
              </div>
            </button>
          ))}

          {onToggleKeepOriginal && (
            <div className="pt-1 mt-1 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={keepOriginal}
                data-testid="composer-menu-keep-original"
                onClick={onToggleKeepOriginal}
                className="w-full min-h-[40px] sm:min-h-0 flex items-center justify-between gap-2 px-2.5 py-1.5 text-left control-radius cursor-pointer cc-hover-surface"
                style={{ color: 'var(--text-primary)' }}
              >
                <div className="min-w-0">
                  <div className="text-[11.5px] font-medium leading-tight">Keep Original</div>
                  <div className="font-mono-tech text-[9.5px] leading-tight mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    {keepOriginal ? 'Full resolution & format' : 'Resize 2048px · JPEG 85%'}
                  </div>
                </div>
                <span
                  className="shrink-0 w-8 h-[18px] rounded-full p-0.5 flex items-center transition-colors"
                  style={{
                    backgroundColor: keepOriginal ? 'var(--accent-primary)' : 'var(--bg-input)',
                    border: '1px solid var(--border-subtle)',
                    justifyContent: keepOriginal ? 'flex-end' : 'flex-start',
                  }}
                >
                  <span
                    className="w-3.5 h-3.5 rounded-full block"
                    style={{
                      backgroundColor: keepOriginal ? '#090a0d' : 'var(--text-muted)',
                    }}
                  />
                </span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
