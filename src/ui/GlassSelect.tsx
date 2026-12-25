import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';

export interface GlassSelectOption {
  value: string;
  label: string;
  subtitle?: string;
  badge?: string;
}

interface GlassSelectProps {
  value: string;
  options: GlassSelectOption[];
  onChange: (value: string) => void;
  ariaLabel?: string;
  placeholder?: string;
  triggerClassName?: string;
  footerAction?: {
    label: string;
    onClick: () => void;
  };
}

export function GlassSelect({
  value,
  options,
  onChange,
  ariaLabel,
  placeholder = '请选择',
  triggerClassName = '',
  footerAction,
}: GlassSelectProps) {
  const [open, setOpen] = useState(false);
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const selected = options.find((opt) => opt.value === value) ?? options[0];

  const updatePosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const minWidth = Math.max(rect.width, 220);
    const maxWidth = Math.min(window.innerWidth - 16, Math.max(rect.width, 280));
    const width = Math.min(maxWidth, minWidth);
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    setMenuStyle({
      position: 'fixed',
      top: rect.bottom + 6,
      left,
      width,
      zIndex: 9999,
    });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
      }
    };

    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current?.contains(target) ||
        menuRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open, updatePosition]);

  return (
    <div className="relative w-full">
      <button
        ref={triggerRef}
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`flex w-full items-center justify-between gap-2 text-left outline-none transition-all cursor-pointer ${triggerClassName}`}
      >
        <span className="min-w-0 flex-1 truncate">
          {selected ? (
            selected.subtitle ? (
              <>
                <span>{selected.label}</span>
                <span className="ml-1.5 font-normal text-[var(--text-2)]">
                  {selected.subtitle}
                </span>
              </>
            ) : (
              selected.label
            )
          ) : (
            placeholder
          )}
        </span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-[var(--text-3)] transition-transform duration-200 ${
            open ? 'rotate-180 text-[var(--accent)]' : ''
          }`}
        />
      </button>

      {/* Rendered into document.body via Portal so no ancestor backdrop-filter can block Chromium's blur */}
      {open &&
        menuStyle &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            aria-label={ariaLabel}
            style={menuStyle}
            className="glass-popover overflow-hidden rounded-[20px]"
          >
            <div className="max-h-56 overflow-y-auto p-1.5 space-y-0.5">
              {options.map((opt) => {
                const isSelected = opt.value === selected?.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onClick={() => {
                      onChange(opt.value);
                      setOpen(false);
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-2xl px-2.5 py-2 text-left transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-[#0071e3]/[0.14] text-[var(--text)] dark:bg-[#0a84ff]/[0.2]'
                        : 'text-[var(--text)] hover:bg-[var(--fill)]'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-medium">{opt.label}</span>
                        {opt.badge && (
                          <span className="rounded-full bg-[#5e5ce6]/14 px-1.5 py-0.5 text-[9.5px] font-medium text-[var(--indigo)] shrink-0">
                            {opt.badge}
                          </span>
                        )}
                      </div>
                      {opt.subtitle && (
                        <div className="truncate font-mono text-[10.5px] text-[var(--text-2)]">
                          {opt.subtitle}
                        </div>
                      )}
                    </div>
                    {isSelected && (
                      <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                    )}
                  </button>
                );
              })}
            </div>

            {footerAction && (
              <div className="border-t border-[var(--hairline)] p-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    footerAction.onClick();
                  }}
                  className="flex w-full items-center justify-center rounded-xl px-2.5 py-1.5 text-[11px] font-medium text-[var(--accent)] hover:bg-[#0071e3]/[0.1] transition-colors cursor-pointer"
                >
                  {footerAction.label}
                </button>
              </div>
            )}
          </div>,
          document.body
        )}
    </div>
  );
}
