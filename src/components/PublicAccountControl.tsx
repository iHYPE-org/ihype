'use client';

import { useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';

type Props = { label: string; signIn: string; signUp: string; tooltip: string };

export function PublicAccountControl({ label, signIn, signUp, tooltip }: Props) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    const dismissOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    const dismissEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('keydown', dismissEscape);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('keydown', dismissEscape);
    };
  }, [open]);

  return (
    <div className="fan-entry-account" ref={root}>
      <button
        ref={trigger}
        type="button"
        className="nav-a11y-button nav-a11y-button-compact fan-entry-account-button"
        aria-label={label}
        title={tooltip}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
      >
        <svg aria-hidden="true" viewBox="0 0 24 24" width="24" height="24" fill="currentColor">
          <path d="M7 4.8v14.4a.8.8 0 0 0 1.2.69l12.1-7.2a.8.8 0 0 0 0-1.38L8.2 4.11A.8.8 0 0 0 7 4.8Z" />
        </svg>
      </button>
      <nav id={panelId} hidden={!open} aria-label={label} className="fan-entry-nav fan-entry-account-popover">
        <Link href="/login" onClick={() => setOpen(false)}>{signIn}</Link>
        <Link href="/register" className="fan-entry-join" onClick={() => setOpen(false)}>{signUp}</Link>
      </nav>
    </div>
  );
}
