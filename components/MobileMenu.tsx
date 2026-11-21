"use client";

import { useEffect, useRef } from "react";
import { Icon, ICONS } from "./ui";

export interface MenuItem {
  key: string;
  label: string;
  hint?: string;
  icon: string;
  onSelect: () => void;
  danger?: boolean;
}

/** Meniul de pe telefon: o foaie care urcă de jos, cu butoane mari și text lângă fiecare iconiță (în antet nu mai încap). */
export function MobileMenu({ items, onClose }: { items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  return (
    <dialog ref={ref} aria-label="Meniu" onClose={onClose} onClick={(e) => e.target === ref.current && onClose()} className="card sheet backdrop:bg-black/50" style={{ color: "var(--fg)" }}>
      <div className="flex items-center justify-between px-5 py-3">
        <h2 className="m-0 text-[15px] font-semibold">Meniu</h2>
        <button className="btn btn-sm" onClick={onClose} aria-label="Închide meniul">
          <Icon d={ICONS.close} size={14} />
        </button>
      </div>
      {items.map((it) => (
        <button
          key={it.key}
          className="sheet-item"
          style={it.danger ? { color: "var(--crit-text)" } : undefined}
          onClick={() => {
            onClose();
            it.onSelect();
          }}
        >
          <Icon d={it.icon} size={20} />
          <span className="min-w-0 flex-1">
            <span className="block">{it.label}</span>
            {it.hint && <span className="text-fg3 block text-[12px] font-normal">{it.hint}</span>}
          </span>
        </button>
      ))}
    </dialog>
  );
}
