import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Link } from 'react-router';

export type MenuItem = {
  key: string;
  label: ReactNode;
  /** Link target; items without `to` are actions (`onSelect`). */
  to?: string;
  onSelect?: () => void;
  current?: boolean;
  disabled?: boolean;
  danger?: boolean;
};

/**
 * Button with a menu of links or actions (menu button pattern): Enter/Space/↓ opens and focuses the
 * first item, ↑/↓/Home/End move, Esc closes and returns focus, Tab or a click outside closes.
 */
export function MenuButton({
  label,
  ariaLabel,
  className,
  items,
  align = 'start',
  menuLabel,
}: {
  label: ReactNode;
  ariaLabel?: string;
  className?: string;
  items: MenuItem[];
  align?: 'start' | 'end';
  menuLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const focusItem = (i: number) => {
    const els = menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]');
    if (!els?.length) return;
    els[(i + els.length) % els.length]?.focus();
  };

  useEffect(() => {
    if (!open) return;
    focusItem(0);
    const onDown = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const onMenuKey = (e: KeyboardEvent) => {
    const els = [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const i = els.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'ArrowDown') focusItem(i + 1);
    else if (e.key === 'ArrowUp') focusItem(i - 1);
    else if (e.key === 'Home') focusItem(0);
    else if (e.key === 'End') focusItem(els.length - 1);
    else if (e.key === 'Escape') {
      setOpen(false);
      button.current?.focus();
    } else if (e.key === 'Tab') {
      setOpen(false);
      return;
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div className={`menu-wrap menu-${align}`} ref={wrap}>
      <button
        ref={button}
        type="button"
        className={className}
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        {label}
      </button>
      {open && (
        <div
          id={id}
          ref={menu}
          role="menu"
          aria-label={menuLabel}
          className="menu"
          onKeyDown={onMenuKey}
        >
          {items.map((it) =>
            it.to !== undefined ? (
              <Link
                key={it.key}
                to={it.to}
                role="menuitem"
                tabIndex={-1}
                aria-current={it.current ? 'true' : undefined}
                className="menu-item"
                onClick={() => setOpen(false)}
              >
                {it.label}
              </Link>
            ) : (
              <button
                key={it.key}
                type="button"
                role="menuitem"
                tabIndex={-1}
                disabled={it.disabled}
                className={`menu-item${it.danger ? ' danger' : ''}`}
                onClick={() => {
                  setOpen(false);
                  button.current?.focus();
                  it.onSelect?.();
                }}
              >
                {it.label}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}
