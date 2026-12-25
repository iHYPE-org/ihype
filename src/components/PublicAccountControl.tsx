'use client';

import { useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';

type Props = { label: string; signIn: string; signUp: string; tooltip: string; closeLabel: string };

export function PublicAccountControl({ label, signIn, signUp, tooltip, closeLabel }: Props) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const route = `${usePathname()}?${useSearchParams().toString()}`;

  // The public shell persists between routes, including browser history.
  // Do not carry a modal open over a different public page.
  useEffect(() => {
    if (dialog.current?.open) {
      dialog.current.close();
      setOpen(false);
    }
  }, [route]);

  function showAccount() {
    if (!dialog.current || dialog.current.open) return;
    // The native top layer keeps the underlying page inert for pointer,
    // keyboard and assistive technology without modifying public navigation.
    dialog.current.showModal();
    setOpen(true);
    closeButton.current?.focus({ preventScroll: true });
  }

  function closeAccount() {
    dialog.current?.close();
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }

  return (
    <div className="fan-entry-account">
      <button
        ref={trigger}
        type="button"
        className="nav-a11y-button nav-a11y-button-compact"
        aria-label={label}
        title={tooltip}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={panelId}
        onClick={showAccount}
      >
        <svg aria-hidden="true" viewBox="0 0 24 24" width="24" height="24" fill="currentColor">
          <path d="M7 4.8v14.4a.8.8 0 0 0 1.2.69l12.1-7.2a.8.8 0 0 0 0-1.38L8.2 4.11A.8.8 0 0 0 7 4.8Z" />
        </svg>
      </button>
      <dialog
        ref={dialog}
        id={panelId}
        className="fan-entry-account-dialog"
        aria-label={label}
        aria-modal="true"
        onCancel={(event) => { event.preventDefault(); closeAccount(); }}
        onClose={() => { if (!dialog.current?.open) setOpen(false); }}
        onClick={(event) => { if (event.target === event.currentTarget) closeAccount(); }}
        onKeyDown={(event) => {
          if (event.key !== 'Tab') return;
          const controls = [...event.currentTarget.querySelectorAll<HTMLElement>('button, a[href]')];
          const first = controls[0];
          const last = controls[controls.length - 1];
          // Keep the browser chrome and inert page outside the modal's tab loop.
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last?.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first?.focus();
          }
        }}
      >
        <div className="fan-entry-account-overlay" onClick={(event) => {
          if (event.target === event.currentTarget) closeAccount();
        }}>
          <button ref={closeButton} type="button" className="nav-a11y-button nav-a11y-button-compact fan-entry-account-close" aria-label={closeLabel} title={closeLabel} onClick={closeAccount}>
            <svg aria-hidden="true" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
          <nav aria-label={label} className="fan-entry-nav fan-entry-account-popover">
            <Link href="/login" onClick={closeAccount}>{signIn}</Link>
            <Link href="/register" className="fan-entry-join" onClick={closeAccount}>{signUp}</Link>
          </nav>
        </div>
      </dialog>
    </div>
  );
}
