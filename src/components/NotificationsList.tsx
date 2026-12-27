'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useSession } from 'next-auth/react';
import { usePathname, useRouter } from 'next/navigation';
import { formatNumber, formatRelativeAge } from '@/lib/format-locale';
import { isTruncatedList, visibleUnreadCount } from '@/lib/list-counts';
import { useI18n } from '@/components/I18nProvider';

type Notification = {
  id: string;
  type: string;
  body: string;
  read: boolean;
  link: string | null;
  createdAt: string;
};

const ICON_COMMON = {
  fill: 'none' as const,
  width: 20,
  height: 20,
  viewBox: '0 0 24 24',
  strokeWidth: 1.7,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
};

/* `includes`, not equality, because two crons store a DEDUP KEY in the `type`
   column rather than a taxonomy value — `post-show:<showId>:<userId>` and
   `rsvp-24h:<showId>:<userId>` (post-show-recap and rsvp-reminders). That is
   the only reason the show branch names RSVP and POST-SHOW, and rewriting this
   as equality would silently drop both to the fallback bell.

   Three branches were removed on 2026-09-15. Every writer of a Notification
   row was enumerated — `notifyUser` plus seven direct `notification.create` /
   `createMany` call sites — and no type produced by any of them contains
   RADIO, LIVE or REFERRAL. Radio shows were deleted 2026-09-11 and nothing can
   go live. REFERRAL_MILESTONE now uses the system bell like other community
   notices. Restore distinct icons only when a real category needs them. */
function iconForType(type: string, color: string) {
  const t = type.toUpperCase();
  if (t.includes('HYPE') || t.includes('EARLY_BELIEVER')) {
    return <svg {...ICON_COMMON} fill={color} stroke="none"><path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z" /></svg>;
  }
  if (t.includes('SHOW') || t.includes('RSVP') || t.includes('TICKET') || t.includes('POST-SHOW')) {
    return <svg {...ICON_COMMON} stroke={color}><path d="M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v3a2 2 0 0 0 0 4v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-3a2 2 0 0 0 0-4z" /><path d="M13 5v2M13 11v2M13 17v2" /></svg>;
  }
  return <svg {...ICON_COMMON} stroke={color}><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" /><path d="M13.73 21a2 2 0 0 1-3.46 0" /></svg>;
}

function colorForType(type: string) {
  const t = type.toUpperCase();
  if (t.includes('HYPE') || t.includes('EARLY_BELIEVER')) return 'var(--accent)';
  if (t.includes('SHOW') || t.includes('RSVP') || t.includes('TICKET') || t.includes('POST-SHOW')) return 'var(--role-venue)';
  return 'var(--ink-a65)';
}

export function NotificationsList({
  initialNotifications,
  viewerId,
  /* The page that mounts this already renders the document's `h1`, so the
     list stops announcing the same word a second line below it — two `h1`s
     reading "Notifications" is what the owner saw. Same shape as the show
     pane passing `TicketSaleCard` a `heading` for the same reason (row 338):
     the SURFACE owns the heading, the component takes what is left. */
  heading = true,
  /* True when the page's first-page read FAILED. The list then has no rows
     for a reason that is not "there are none", and the empty state says so —
     "You're all caught up" over a query that never landed is a claim about
     the member (DESIGN_SYNC row 408's rule, applied to this surface). */
  loadFailed = false,
  serverUnread = null,
  serverTotal = null,
}: {
  initialNotifications: Notification[];
  viewerId: string;
  heading?: boolean;
  loadFailed?: boolean;
  /* Counts over EVERY row, not the page below (DESIGN_SYNC row 459). `null`
     is a failed or absent count and renders no figure, never a smaller one. */
  serverUnread?: number | null;
  serverTotal?: number | null;
}) {
  const { locale, t } = useI18n();
  const { data: session } = useSession();
  const ownSession = session?.user?.id === viewerId;
  const [notifications, setNotifications] = useState(initialNotifications);
  const [tab, setTab] = useState<'all' | 'unread'>('all');
  const router = useRouter();
  const pathname = usePathname();

  /* What the member has marked read HERE, so the server's count stays true
     as they work down the list without re-reading it. */
  const [readHere, setReadHere] = useState(0);
  const [currentUnread, setCurrentUnread] = useState<number | null>(serverUnread);
  const [currentTotal, setCurrentTotal] = useState<number | null>(serverTotal);
  const [feedFailed, setFeedFailed] = useState(loadFailed);
  const pageUnread = useMemo(() => notifications.filter((n) => !n.read).length, [notifications]);
  /* The server counted every row; this page holds at most fifty of them. Fall
     back to the page only when no count came (an older caller, or a failed
     one) — and then it is the page's own figure, which is all it can claim. */
  const unreadCount = visibleUnreadCount(currentUnread, pageUnread, readHere);
  const filtered = tab === 'unread' ? notifications.filter((n) => !n.read) : notifications;

  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const refreshRequest = useRef<AbortController | null>(null);

  // A previously visited App Router payload can be restored after a new vote
  // arrived. Keep the SSR first paint, then refresh the actual account's
  // feed on route entry/foreground. No periodic polling, and no stale
  // response may overwrite a subsequent read or another member's state.
  useEffect(() => {
    if (!ownSession || pathname !== '/app/me/notifications') return;
    let active = true;
    const refresh = () => {
      if (busy.current) return;
      refreshRequest.current?.abort();
      const controller = new AbortController();
      refreshRequest.current = controller;
      void fetch('/api/me/notifications', { cache: 'no-store', signal: controller.signal })
        .then(async response => {
          if (!response.ok) throw new Error('Notification refresh failed');
          const result = await response.json();
          if (!active || controller.signal.aborted || busy.current) return;
          if (result.userId !== viewerId || !Array.isArray(result.notifications)) throw new Error('Session changed');
          setNotifications(result.notifications);
          setCurrentUnread(typeof result.unreadCount === 'number' ? result.unreadCount : null);
          setCurrentTotal(typeof result.totalCount === 'number' ? result.totalCount : null);
          setReadHere(0);
          setFeedFailed(false);
        })
        .catch(() => {
          if (active && !controller.signal.aborted) setFeedFailed(true);
        });
    };
    const foreground = () => { if (document.visibilityState === 'visible') refresh(); };
    refresh();
    document.addEventListener('visibilitychange', foreground);
    return () => {
      active = false;
      refreshRequest.current?.abort();
      document.removeEventListener('visibilitychange', foreground);
    };
  }, [viewerId, ownSession, pathname]);

  async function markRead(ids: string[], all = false) {
    if (busy.current || !ownSession) return false;
    busy.current = true;
    refreshRequest.current?.abort();
    setSaving(true);
    setSaveFailed(false);
    try {
      const response = await fetch('/api/me/notifications', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(all ? { all: true, expectedUserId: viewerId } : { ids, expectedUserId: viewerId }),
      });
      if (!response.ok) throw new Error('Notification update failed');
      const result = await response.json();
      // The authoritative remaining count can have changed in another tab.
      if (typeof result.unreadCount === 'number') {
        setCurrentUnread(result.unreadCount);
        setReadHere(0);
      } else {
        setReadHere((n) => n + result.updated);
      }
      setNotifications((ns) => ns.map((n) => (all || ids.includes(n.id) ? { ...n, read: true } : n)));
      window.dispatchEvent(new Event('ihype-notifications-changed'));
      return true;
    } catch {
      setSaveFailed(true);
      return false;
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  async function handleClick(n: Notification) {
    if (!n.read && !(await markRead([n.id]))) return;
    if (n.link) router.push(n.link);
  }

  async function loadMore() {
    if (busy.current || !ownSession || !notifications.length) return;
    busy.current = true;
    refreshRequest.current?.abort();
    setSaving(true);
    setSaveFailed(false);
    try {
      const cursor = notifications[notifications.length - 1].id;
      const response = await fetch(`/api/me/notifications?cursor=${encodeURIComponent(cursor)}`, { cache: 'no-store' });
      if (!response.ok) throw new Error('Load failed');
      const result = await response.json();
      if (result.userId !== viewerId || !Array.isArray(result.notifications)) throw new Error('Session changed');
      if (typeof result.unreadCount === 'number') {
        setCurrentUnread(result.unreadCount);
        setReadHere(0);
      }
      if (typeof result.totalCount === 'number') setCurrentTotal(result.totalCount);
      setNotifications((rows) => [...rows, ...result.notifications.filter((n: Notification) => !rows.some((row) => row.id === n.id))]);
    } catch {
      setSaveFailed(true);
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  if (!ownSession) return null;

  return (
    <div className="notifications-page">
      <div className="notifications-header">
        <div>
          {heading && <h1>{t('notificationsList.title', 'Notifications')}</h1>}
          {unreadCount > 0 && <div className="notifications-unread-sub">{unreadCount} {t('notificationsList.unreadSuffix', 'unread')}</div>}
        </div>
        {unreadCount > 0 && (
          <button className="button secondary small" disabled={saving} onClick={() => void markRead([], true)} type="button">{t('notificationsList.markAllRead', 'Mark all read')}</button>
        )}
      </div>

      {saveFailed && <p role="alert">{t('notificationsList.unavailable', 'Your notifications could not be loaded just now. Refresh to try again.')}</p>}
      <div className="notifications-tabs">
        <button
          className={`notifications-tab${tab === 'all' ? ' active' : ''}`}
          onClick={() => setTab('all')}
          type="button"
        >
          {t('notificationsList.tabAll', 'All')}
        </button>
        <button
          className={`notifications-tab${tab === 'unread' ? ' active' : ''}`}
          onClick={() => setTab('unread')}
          type="button"
        >
          {t('notificationsList.tabUnread', 'Unread')}{unreadCount > 0 ? ` (${unreadCount})` : ''}
        </button>
      </div>

      {filtered.length === 0 ? (
        <div className="notifications-empty">
          <svg fill="none" height="40" stroke="var(--ink-a30)" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" viewBox="0 0 24 24" width="40">
            <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
            <path d="M13.73 21a2 2 0 0 1-3.46 0" />
          </svg>
          <p role={feedFailed ? 'status' : undefined}>
            {feedFailed
              ? t('notificationsList.unavailable', 'Your notifications could not be loaded just now. Refresh to try again.')
              : tab === 'unread'
                ? t('notificationsList.caughtUp', "You're all caught up.")
                : t('notificationsList.emptyState', 'No notifications yet.')}
          </p>
        </div>
      ) : (
        filtered.map((n) => {
          const color = colorForType(n.type);
          return (
            <div
              className={`notifications-item${!n.read ? ' unread' : ''}`}
              key={n.id}
              onClick={() => handleClick(n)}
              role={n.link ? 'link' : 'button'}
              tabIndex={0}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); void handleClick(n); } }}
            >
              <div className="notifications-icon" style={{ background: `${color}26` }}>{iconForType(n.type, color)}</div>
              <div className="notifications-body">
                <div className="notifications-text">{n.body}</div>
                <div className="notifications-time">{formatRelativeAge(locale, n.createdAt)}</div>
              </div>
              {!n.read && <div className="notifications-unread-dot" />}
            </div>
          );
        })
      )}

      {/* A capped list that reads as the whole history is the same claim as an
          empty one over a failed read (DESIGN_SYNC row 459). */}
      {currentTotal !== null && isTruncatedList(notifications.length, currentTotal) ? (
        <p className="notifications-time" style={{ marginTop: 16 }}>
          {t('notificationsList.showingRecent', 'Showing the {shown} most recent of {total}.')
            .replace('{shown}', formatNumber(locale, notifications.length))
            .replace('{total}', formatNumber(locale, currentTotal))}
        </p>
      ) : null}
      {currentTotal !== null && isTruncatedList(notifications.length, currentTotal) && (
        <button className="button secondary" disabled={saving} onClick={() => void loadMore()} type="button">
          {t('notificationsList.loadMore', 'Load more notifications')}
        </button>
      )}

      <style>{`
        .notifications-page { max-width: 720px; margin: 0 auto; padding: 16px 0 32px; }
        .notifications-header { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 32px; gap: 12px; }
        .notifications-header h1 { font-family: var(--font-display); font-size: 1.75rem; font-weight: 800; letter-spacing: -.02em; color: var(--ink); }
        .notifications-unread-sub { font-size: 0.9375rem; color: var(--ink-a65); margin-top: 4px; }
        .notifications-tabs { display: flex; gap: 24px; border-bottom: 1px solid var(--line); margin-bottom: 24px; }
        .notifications-tab { min-height: 48px; min-width: 48px; padding: 10px 0; border: none; background: none; border-bottom: 2px solid transparent; cursor: pointer; font-size: 0.9375rem; font-weight: 600; color: var(--ink-a65); transition: all 150ms; font-family: inherit; }
        .notifications-tab.active { color: var(--ink); border-color: var(--accent); }
        .notifications-item { display: flex; gap: 16px; align-items: flex-start; padding: 18px 0; border-bottom: 1px solid var(--line); cursor: pointer; transition: opacity 150ms; }
        .notifications-item:hover { opacity: .85; }
        .notifications-item.unread { background: rgba(var(--accent-rgb),.03); }
        .notifications-icon { width: 44px; height: 44px; border-radius: 50%; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
        .notifications-body { flex: 1; min-width: 0; }
        .notifications-text { overflow-wrap: anywhere; font-size: 0.9375rem; line-height: 1.5; color: var(--ink-a90, var(--ink)); margin-bottom: 4px; }
        .notifications-time { font-family: var(--font-mono); font-size: 0.9375rem; text-transform: uppercase; letter-spacing: .12em; color: var(--ink-a65); }
        .notifications-unread-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--accent); flex-shrink: 0; margin-top: 6px; }
        .notifications-empty { text-align: center; padding: 60px 24px; color: var(--ink-a65); }
        .notifications-empty svg { margin-bottom: 12px; }
      `}</style>
    </div>
  );
}
