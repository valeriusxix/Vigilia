import { useEffect, useRef, type ReactNode } from "react";

/** Side sheet on wide screens, bottom sheet on narrow ones. Escape closes it. */
export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    ref.current?.focus();
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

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
