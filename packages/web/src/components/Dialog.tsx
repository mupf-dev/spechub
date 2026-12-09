import { useEffect, useId, useRef, type ReactNode } from 'react';

/**
 * Modal `<dialog>` that opens on mount. `dismissable: false` ignores Escape, so the user has
 * to use an explicit button (one-time token display).
 */
export function Dialog({
  title,
  onClose,
  children,
  className,
  dismissable = true,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  className?: string;
  dismissable?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className={`dialog ${className ?? ''}`}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        if (dismissable) onClose();
      }}
    >
      <h2 id={titleId}>{title}</h2>
      {children}
    </dialog>
  );
}
