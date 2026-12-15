import { useEffect, useRef, type ReactNode } from "react";

/** Side sheet on wide screens, bottom sheet on narrow ones. Escape closes it. */
export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  // Held in a ref so a new onClose each render neither re-binds the key handler nor steals focus.
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Focus moves in once when the sheet opens, and goes back where it came from when it closes.
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ref.current?.focus();
    return () => {
      if (before?.isConnected) before.focus();
    };
  }, []);

  return (
    <aside ref={ref} className="sheet" role="dialog" aria-modal="false" aria-label={title} tabIndex={-1}>
      <div className="sheet-head">
        <h2>{title}</h2>
        <button type="button" className="btn btn-quiet" onClick={onClose} aria-label="Close">
          Close
        </button>
      </div>
      <div className="sheet-body">{children}</div>
    </aside>
  );
}
