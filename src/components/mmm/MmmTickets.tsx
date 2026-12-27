'use client';

import type { Locale } from '@/lib/i18n/locales';
import { formatDoorTime } from '@/lib/format-locale';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { MmmMeTicket } from '@/lib/mmm-me';
import { TicketClaimForm } from '@/components/TicketTransferPanel';
import { OfflineTicketWarmer } from '@/components/OfflineTicketWarmer';
import { useI18n } from '@/components/I18nProvider';

const DEMO_QR = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><rect width="120" height="120" fill="white"/><g fill="#07101f"><path d="M8 8h36v36H8zm8 8v20h20V16zM76 8h36v36H76zm8 8v20h20V16zM8 76h36v36H8zm8 8v20h20V84zM54 8h12v12H54zm0 22h12v24H54zm22 24h12v12H76zm22 0h14v14H98zM54 76h12v36H54zm22 0h12v12H76zm12 12h24v24H88zM76 100h12v12H76z"/></g></svg>')}`;

const DEMO_TICKETS: MmmMeTicket[] = [
  { serializedId: 'DEMO-7F3A-2026', title: 'Harbor Lights', where: 'Signal Hall · Portland', startsAt: '2026-10-09T19:30:00-04:00', timeZone: 'America/New_York', faceValue: '$18', processingFee: null, scannedAt: null, qrDataUrl: DEMO_QR },
  { serializedId: 'DEMO-2C91-2026', title: 'Static Bloom', where: 'The Foundry · Biddeford', startsAt: '2026-06-14T20:00:00-04:00', timeZone: 'America/New_York', faceValue: '$14', processingFee: null, scannedAt: '2026-06-14T19:42:00-04:00', qrDataUrl: DEMO_QR },
];

/**
 * My Tickets, inside ME.
 *
 * This surface used to be two links out to `/tickets` and `/shows`, which
 * dropped the member into the legacy shell — a different header, a different
 * player, no way back into MMM for the rest of the session. The tickets are
 * now here, and the ticket itself opens as a sheet over the shell.
 *
 * Every figure comes from the member's own rows, including "Stripe processing,
 * paid by the buyer" — which is now a real charge rather than a design mock:
 * iHYPE is a nonprofit, takes $0, and does not absorb Stripe's cost of moving
 * the money either. It is shown per TICKET (an order of three carries one fee),
 * and omitted entirely on orders placed before the fee existed.
 */

/* Every part on the VENUE's clock (row 464). Until 2026-09-22 this called
   `formatDate` with no zone, so on the Worker a wallet row read "Doors 00:00"
   for a show the ticket page beside it rendered as 8:00 PM EDT — the guard
   that stops that class of read never saw it, because `.startsAt` and the
   formatter sat on different lines. The clock carries its zone name so a fan
   in another city is never wrong about which 8:00 it is. */
function dayParts(iso: string, locale: Locale, timeZone: string | null) {
  const date = new Date(iso);
  return {
    day: formatDoorTime(locale, date, timeZone, { day: '2-digit' }),
    month: formatDoorTime(locale, date, timeZone, { month: 'short' }).toUpperCase(),
    time: formatDoorTime(locale, date, timeZone, { hour: 'numeric', minute: '2-digit' }),
    full: formatDoorTime(locale, date, timeZone, { day: 'numeric', month: 'short' }).toUpperCase(),
  };
}

/** `tickets` is null when the wallet read FAILED — never draw the demo rows
 *  over that, because a member with real tickets would read two fake ones. */
export function MmmTickets({ tickets }: { tickets: MmmMeTicket[] | null }) {
  if (tickets === null) return <WalletUnavailable />;
  return <WalletList tickets={tickets} />;
}

function WalletUnavailable() {
  const { t } = useI18n();
  return (
    <p className="mmm-empty" role="alert">
      {t('mmmTickets.unavailable', 'Your tickets could not be loaded right now. They are safe — reload to try again, and any ticket you saved to this phone still opens from its own page.')}
    </p>
  );
}

function WalletList({ tickets }: { tickets: MmmMeTicket[] }) {
  const { locale, t } = useI18n();
  const [open, setOpen] = useState<MmmMeTicket | null>(null);
  const opener = useRef<HTMLButtonElement|null>(null);
  const restorePending = useRef(false);
  const closeTicket = useCallback(() => { restorePending.current=true; setOpen(null); }, []);
  useLayoutEffect(() => {
    if (!open && restorePending.current) { restorePending.current=false; if (opener.current?.isConnected) opener.current.focus({preventScroll:true}); opener.current=null; }
  }, [open]);
  const demo = tickets.length === 0;
  const visibleTickets = demo ? DEMO_TICKETS : tickets;

  /* The paths the service worker should hold for the door. REAL tickets only —
     a demo row's id resolves to nothing, and warming it would spend a request
     to cache a 404. Memoised because the warmer keys its effect on this array,
     and a fresh one each render would re-warm on every keystroke elsewhere in
     the shell. */
  const ticketPaths = useMemo(
    () => (demo ? [] : tickets.map((ticket) => `/app/me/tickets/${ticket.serializedId}`)),
    [demo, tickets],
  );

  return (
    <>
      {/* Claiming sits on the LIST, not on a ticket page: the person redeeming a
          code does not have the ticket yet, so they cannot open its page. ABOVE
          the list only while the list is empty — on a first transfer a control
          under an empty state reads as part of it — and BELOW it otherwise,
          because the tickets are what the member came for and an edge-case
          form leading the wallet read as a banner (2026-09-22). */}
      {demo && (
        <div style={{ padding: '0 2px 14px' }}>
          <TicketClaimForm />
        </div>
      )}
      {demo && (
        <div className="mmm-demo-head mmm-ticket-demo-head">
          <span className="mmm-demo-badge">{t('mmmTickets.demoBadge', 'Demo content')}</span>
          <p>{t('mmmTickets.demoBody', 'Your real tickets, entry codes and transfer status will appear here.')}</p>
        </div>
      )}
      <div className="mmm-ticket-list">
        {visibleTickets.map((ticket) => {
          const when = dayParts(ticket.startsAt, locale, ticket.timeZone);
          const attended = Boolean(ticket.scannedAt);
          return (
            <div className="mmm-ticket-row" key={ticket.serializedId}>
              <div aria-hidden="true" className="mmm-ticket-date">
                <span className="mmm-ticket-day">{when.day}</span>
                <span className="mmm-ticket-month">{when.month}</span>
              </div>
              <div className="mmm-ticket-main">
                <div className="mmm-ticket-title">{ticket.title}</div>
                {ticket.where && <div className="mmm-ticket-where">{ticket.where}</div>}
                <div className="mmm-ticket-meta">
                  {ticket.serializedId}
                  {ticket.faceValue ? ` · ${ticket.faceValue}` : ''}
                </div>
              </div>
              <div className="mmm-ticket-actions">
                <span className="mmm-ticket-status" data-attended={attended || undefined}>
                  {attended ? t('mmmTickets.attended', 'Attended') : t('mmmTickets.upcoming', 'Upcoming')}
                </span>
                {attended ? (
                  <span className="mmm-ticket-checkin">
                    {t('mmmTickets.checkedIn', 'Checked in {time}').replace('{time}', dayParts(ticket.scannedAt!, locale, ticket.timeZone).time)}
                  </span>
                ) : (
                  <>
                    <span className="mmm-ticket-checkin">{t('mmmTickets.doors', 'Doors {time}').replace('{time}', when.time)}</span>
                    <button className="mmm-ticket-view" onClick={event => { opener.current=event.currentTarget; setOpen(ticket); }} type="button">
                      {t('mmmTickets.viewTicket', 'View ticket')}
                    </button>
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {!demo && (
        <div style={{ padding: '18px 2px 0' }}>
          <TicketClaimForm />
        </div>
      )}

      {/* "The wallet opens in airplane mode" — the design's promise, and until
          2026-09-03 not true for a single ticket. This list is the one surface
          that knows every ticket the member holds, so it is where the save
          lives; BELOW them, because the tickets are what the member came for
          and a utility above the content reads as a banner. */}
      <OfflineTicketWarmer paths={ticketPaths} />

      {open && <TicketSheet demo={demo} onClose={closeTicket} ticket={open} />}
    </>
  );
}

function TicketSheet({ demo, onClose, ticket }: { demo?: boolean; onClose: () => void; ticket: MmmMeTicket }) {
  const { locale, t } = useI18n();
  const when = dayParts(ticket.startsAt, locale, ticket.timeZone);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  // Focus before the next paint, using the actual captured opener on close.
  useLayoutEffect(() => { closeRef.current?.focus({preventScroll:true}); }, []);

  const onKey = useCallback((event: KeyboardEvent) => {
    if (event.key === 'Escape') onClose();
  }, [onClose]);

  useEffect(() => {
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onKey]);

  return (
    <div className="mmm-ticket-scrim" onPointerDown={onClose} role="presentation">
      <div
        aria-labelledby="mmm-ticket-title"
        aria-modal="true"
        className="mmm-ticket-sheet"
        onPointerDown={(event) => event.stopPropagation()}
        role="dialog"
      >
        <header className="mmm-ticket-sheet-heading">
          <div className="mmm-ticket-eyebrow">
            {demo ? `${t('mmmTickets.demoTicket', 'Demo ticket')} · ` : ''}{ticket.scannedAt ? t('mmmTickets.attended', 'Attended') : t('mmmTickets.upcoming', 'Upcoming')} · {when.full}
          </div>
          <button aria-label={t('mmmTickets.close', 'Close ticket')} className="mmm-ticket-close" onClick={onClose} ref={closeRef} type="button">
            ✕
          </button>
        </header>
        <h3 className="mmm-ticket-sheet-title" id="mmm-ticket-title">{ticket.title}</h3>
        {ticket.where && <div className="mmm-ticket-sheet-where">{ticket.where}</div>}

        {/* The QR is an inline SVG data URL generated server-side, so it needs
            no network of its own once this page is cached — which is what makes
            the offline promise hold at the door. */}
        <div className="mmm-ticket-qr">
          <img alt={t('mmmTickets.entryCodeAlt', 'Entry code {code}').replace('{code}', ticket.serializedId)} src={ticket.qrDataUrl} />
        </div>
        <div className="mmm-ticket-code">{ticket.serializedId}</div>
        <div className="mmm-ticket-rule">{t('mmmTickets.doors', 'Doors {time}').replace('{time}', when.time)} · {t('mmmTickets.oneScan', 'One scan, one entry')}</div>

        <div className="mmm-ticket-money">
          <div className="mmm-ticket-money-row">
            <span>{t('mmmTickets.faceValue', 'Face value')}</span>
            <strong>{ticket.faceValue ?? '—'}</strong>
          </div>
          {/* A card-processing line exists only on orders placed while the
              buyer paid Stripe's fee on top (before 2026-09-25). Since then the
              fee comes off the face value before the artist/venue split and
              the buyer pays the price plus tax, so a new order has no such
              line — a $0.00 there would read as a fee that was waived. */}
          {ticket.processingFee && (
            <div className="mmm-ticket-money-row">
              <span>{t('mmmTickets.processingPastOrder', 'Card processing on this order')}</span>
              <strong>{ticket.processingFee}</strong>
            </div>
          )}
          <div className="mmm-ticket-money-row">
            <span>{t('mmmTickets.ihypeFee', 'iHYPE fee')}</span>
            <strong className="mmm-ticket-zero">$0.00</strong>
          </div>
        </div>

        {/* Sales are final; transfer is the way out, so the two are stated
            together. Any processing fee on a transfer belongs to whoever
            receives the ticket — iHYPE is a nonprofit and absorbs no fee, and
            saying so here is what makes that fair rather than a surprise. */}
        <p className="mmm-ticket-final">
          {t('mmmTickets.salesFinal', 'All sales are final. Transfer a ticket instead — any processing fee on a transfer is the recipient’s.')}
        </p>

        {/* Transfer is a real endpoint that reissues every ticket in the order
            with a new serializedId, so the old QR dies on transfer. It lives on
            the legacy ticket page for now; this links there rather than
            pretending to do it here. */}
        {demo ? (
          <span aria-disabled="true" className="mmm-ticket-transfer">{t('mmmTickets.transferPreview', 'Transfer preview')}</span>
        ) : (
          <a className="mmm-ticket-transfer" href={`/app/me/tickets/${ticket.serializedId}`}>
            {t('mmmTickets.transfer', 'Transfer this ticket')}
          </a>
        )}
      </div>
    </div>
  );
}
