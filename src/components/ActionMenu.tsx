import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

const items = '[role^="menuitem"]:not(:disabled)';
/** Arrow keys, Home and End inside a `role="menu"`. */
export function moveInMenu(event: KeyboardEvent<HTMLElement>) {
  const list = [...event.currentTarget.querySelectorAll<HTMLElement>(items)]; const at = list.indexOf(document.activeElement as HTMLElement);
  const next = { ArrowDown: at + 1, ArrowUp: at < 0 ? -1 : at - 1, Home: 0, End: -1 }[event.key];
  if (next === undefined || !list.length) return;
  event.preventDefault(); event.stopPropagation(); list.at(next % list.length)!.focus();
}

/** A button with a menu under it. Items marked `data-stay` leave it open, such as a set of checkboxes. */
export default function ActionMenu({ label, icon, active = false, disabled = false, className = '', children }: { label: string; icon: ReactNode; active?: boolean; disabled?: boolean; className?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false); const trigger = useRef<HTMLButtonElement>(null); const menu = useRef<HTMLDivElement>(null);
  useEffect(() => { if (open) menu.current?.querySelector<HTMLElement>(items)?.focus(); }, [open]);
  return <div className={`ocr-menu ${className}`} onBlur={(event) => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) setOpen(false); }} onKeyDown={(event) => { if (open && event.key === 'Escape') { event.stopPropagation(); setOpen(false); trigger.current?.focus(); } }}>
    <button ref={trigger} type="button" disabled={disabled} className={active ? 'is-active' : ''} aria-haspopup="menu" aria-expanded={open} aria-label={label} title={label} onClick={() => setOpen(!open)}>{icon}</button>
    {open && <><div className="ocr-menu-shade" aria-hidden="true" onPointerDown={() => setOpen(false)} /><div ref={menu} role="menu" aria-label={label} onKeyDown={moveInMenu} onClick={(event) => { if (!(event.target as HTMLElement).closest('[data-stay]')) { setOpen(false); trigger.current?.focus(); } }}>{children}</div></>}
  </div>;
}
