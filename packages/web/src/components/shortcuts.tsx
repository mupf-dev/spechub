import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { t, type MessageKey } from '../i18n';

/** A shortcut: space-separated key sequence, e.g. "g p", "?" or "e". */
export type Shortcut = { keys: string; label: MessageKey; run: () => void };

type Registry = { add: (s: Shortcut) => () => void; list: () => Shortcut[] };
const Ctx = createContext<Registry | null>(null);

function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

export function ShortcutProvider({ children }: { children: ReactNode }) {
  const items = useRef(new Set<Shortcut>());
  const [helpOpen, setHelpOpen] = useState(false);
  const registry = useRef<Registry>({
    add: (s) => {
      items.current.add(s);
      return () => items.current.delete(s);
    },
    list: () => [...items.current],
  });

  useEffect(() => {
    let buffer = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
      if (document.querySelector('dialog[open]') && e.key !== '?') return;
      if (e.key === '?') {
        e.preventDefault();
        setHelpOpen((o) => !o);
        return;
      }
      if (e.key.length !== 1) return;
      buffer = buffer ? `${buffer} ${e.key}` : e.key;
      clearTimeout(timer);
      const all = [...items.current];
      const hit = all.find((s) => s.keys === buffer);
      if (hit) {
        e.preventDefault();
        buffer = '';
        hit.run();
        return;
      }
      if (all.some((s) => s.keys.startsWith(`${buffer} `))) {
        timer = setTimeout(() => (buffer = ''), 1200);
      } else {
        buffer = '';
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      clearTimeout(timer);
    };
  }, []);

  return (
    <Ctx.Provider value={registry.current}>
      {children}
      {helpOpen && (
        <HelpOverlay shortcuts={registry.current.list()} onClose={() => setHelpOpen(false)} />
      )}
    </Ctx.Provider>
  );
}

/** Register shortcuts while the calling component is mounted. */
export function useShortcuts(shortcuts: Shortcut[], deps: unknown[]): void {
  const reg = useContext(Ctx);
  useEffect(() => {
    if (!reg) return;
    const offs = shortcuts.map((s) => reg.add(s));
    return () => offs.forEach((off) => off());
  }, [reg, ...deps]);
}

function HelpOverlay({ shortcuts, onClose }: { shortcuts: Shortcut[]; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  const rows: { keys: string; label: MessageKey }[] = [
    { keys: '?', label: 'shortcuts.help' },
    ...shortcuts.map((s) => ({ keys: s.keys, label: s.label })),
    { keys: t('keys.save'), label: 'shortcuts.save' },
    { keys: 'Esc', label: 'shortcuts.close' },
  ];
  const seen = new Set<string>();
  return (
    <dialog ref={ref} className="dialog" onClose={onClose} aria-labelledby="help-title">
      <h2 id="help-title">{t('shortcuts.title')}</h2>
      <table className="table compact">
        <tbody>
          {rows
            .filter((r) => (seen.has(r.keys) ? false : (seen.add(r.keys), true)))
            .map((r) => (
              <tr key={r.keys}>
                <td>
                  {r.keys.split(' ').map((k, i) =>
                    /^[A-Z]$/.test(k) ? (
                      // Shifted letters (e.g. `J`): shown as Shift + j.
                      <span key={i}>
                        <kbd>{t('keys.shift')}</kbd>+<kbd>{k.toLowerCase()}</kbd>
                      </span>
                    ) : (
                      <kbd key={i}>{k}</kbd>
                    ),
                  )}
                </td>
                <td>{t(r.label)}</td>
              </tr>
            ))}
        </tbody>
      </table>
      <div className="actions">
        <button type="button" onClick={onClose} autoFocus>
          {t('common.close')}
        </button>
      </div>
    </dialog>
  );
}
