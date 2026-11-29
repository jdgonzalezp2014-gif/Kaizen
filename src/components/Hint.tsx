/**
 * A "?" beside a title that shows how something works — on hover, on keyboard focus, or a tap on a phone
 * (owner, 2026-10-14: too much explaining text on screen is visual noise). Only for explanations: what a
 * state, a limit or a warning says stays on screen.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

/**
 * Owner, 2026-11-29: a pop-up near a panel's right edge was cut off (the CRM's stay panel scrolls, so it clips
 * whatever leaves it). Once open, the pop-up slides left until it fits inside the screen and every scrolling or
 * clipping box around it.
 */
function useFit(open: boolean) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!open || !el) return;
    el.style.transform = '';
    let lo = 8, hi = window.innerWidth - 8;
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const ox = getComputedStyle(p).overflowX;
      if (ox === 'visible') continue;
      const b = p.getBoundingClientRect();
      lo = Math.max(lo, b.left + 4); hi = Math.min(hi, b.right - 4);
    }
    const r = el.getBoundingClientRect();
    const shift = r.right > hi ? Math.min(r.right - hi, Math.max(0, r.left - lo)) : 0;
    if (shift > 0) el.style.transform = `translateX(${-Math.round(shift)}px)`;
  }, [open]);
  return ref;
}

/**
 * Open on hover, close a moment after the pointer leaves — the pointer crossing to the pop-up (diagonally, or
 * over the gap under the label) must not close it on the way (owner, 2026-10-15: hovers closed before you got to them).
 */
function useHoverOpen() {
  const [open, setOpen] = useState(false);
  const t = useRef<ReturnType<typeof setTimeout>>();
  const cancel = () => clearTimeout(t.current);
  useEffect(() => cancel, []);
  return {
    open, setOpen: (v: boolean | ((o: boolean) => boolean)) => { cancel(); setOpen(v); },
    hover: { onMouseEnter: () => { cancel(); setOpen(true); }, onMouseLeave: () => { cancel(); t.current = setTimeout(() => setOpen(false), 250); } },
  };
}

export function Hint({ children, label = 'How this works', mark = '?' }: { children: ReactNode; label?: string; mark?: string }) {
  const { open, setOpen, hover } = useHoverOpen();
  const id = useId();
  const pop = useFit(open);
  return (
    <span className="hint" {...hover}>
      <button type="button" className="hint-q" aria-label={label} aria-expanded={open} aria-describedby={open ? id : undefined}
              onClick={e => { e.stopPropagation(); setOpen(v => !v); }} onBlur={() => setOpen(false)}
              onFocus={() => setOpen(true)} onKeyDown={e => { if (e.key === 'Escape') setOpen(false); }}>{mark}</button>
      {open && <span ref={pop} role="tooltip" id={id} className="hint-pop">{children}</span>}
    </span>
  );
}

/**
 * A short label whose detail shows on hover, keyboard focus or a tap (owner, 2026-10-14 — §159): where a
 * to-do came from ("Report from a cleaner") stays one word on the row; what was reported is behind it.
 */
export function Peek({ label, children, ariaLabel, className = '' }: { label: ReactNode; children: ReactNode; ariaLabel?: string; className?: string }) {
  const { open, setOpen, hover } = useHoverOpen();
  const id = useId();
  const pop = useFit(open);
  return (
    <span className={`hint peek ${className}`} {...hover}>
      <button type="button" className="peek-label" aria-label={ariaLabel} aria-expanded={open} aria-describedby={open ? id : undefined}
              onClick={e => { e.stopPropagation(); setOpen(v => !v); }} onBlur={() => setOpen(false)}
              onFocus={() => setOpen(true)} onKeyDown={e => { if (e.key === 'Escape') setOpen(false); }}>{label}</button>
      {/* A tap on a button inside (On hand → Use these) must not blur the label first and close it before the click. */}
      {open && <span ref={pop} role="tooltip" id={id} className="hint-pop" onMouseDown={e => e.preventDefault()}>{children}</span>}
    </span>
  );
}

/**
 * A flag that is only an icon on the row — inspection, same-day, deep — its word and its reason on hover or a
 * tap (owner, 2026-10-14 — §159: the words were noise on every line). `tone` colours the icon when it asks for attention.
 */
export function IconFlag({ icon, label, detail, tone, sm, children }: { icon: ReactNode; label: string; detail?: ReactNode; tone?: 'attn' | 'ok' | 'info' | 'bad'; sm?: boolean; children?: ReactNode }) {
  return (
    <Peek className={`iflag ${tone ?? ''}${sm ? ' sm' : ''}`} ariaLabel={label} label={icon}>
      <b>{label}</b>{detail ? <><br />{detail}</> : null}{children}
    </Peek>
  );
}
