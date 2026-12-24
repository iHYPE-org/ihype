'use client';

import Link from 'next/link';
import { useSession } from 'next-auth/react';
import { useI18n } from '@/components/I18nProvider';

export function HeaderAuthLinks() {
  const { data: session, status } = useSession();
  const { t } = useI18n();

  if (status === 'loading') return null;

  if (session?.user) {
    const display = session.user.name || session.user.email?.split('@')[0] || t('headerAuthLinks.account', 'Account');
    const initial = display.charAt(0).toUpperCase();
    return (
      <Link
        aria-description={t('headerAuthLinks.openSettings', 'open settings')}
        href="/app/me/settings"
        title={`${t('headerAuthLinks.signedInAs', 'Signed in as')} ${display}`}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '5px 12px 5px 5px',
          /* Measured 41.9px by `measure:taps` — two pixels under the floor,
             which is the kind of miss only a measurement finds. */
          minHeight: 44,
          boxSizing: 'border-box',
          borderRadius: 999,
          border: '1px solid rgba(var(--role-venue-rgb),.32)',
          background: 'rgba(var(--role-venue-rgb),.08)',
          textDecoration: 'none',
          whiteSpace: 'nowrap',
          maxWidth: 180,
        }}
      >
        <span
          aria-hidden="true"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 26,
            height: 26,
            borderRadius: '50%',
            flexShrink: 0,
            background: session.user.image ? `url(${session.user.image}) center/cover` : 'rgba(var(--role-venue-rgb),.18)',
            color: 'var(--role-venue)',
            fontFamily: "var(--font-display, 'Bricolage Grotesque', sans-serif)",
            fontSize: '0.9375rem',
            fontWeight: 800,
          }}
        >
          {session.user.image ? '' : initial}
        </span>
        <span
          style={{
            display: 'flex',
            flexDirection: 'column',
            lineHeight: 1.15,
            minWidth: 0,
          }}
        >
          <span
            style={{
              fontFamily: "var(--font-mono, 'JetBrains Mono', monospace)",
              fontSize: '0.6875rem',
              letterSpacing: '.14em',
              textTransform: 'uppercase',
              color: 'var(--role-venue)',
            }}
          >
            {t('headerAuthLinks.signedIn', 'Signed in')}
          </span>
          <span
            style={{
              fontSize: '0.9375rem',
              fontWeight: 600,
              color: 'var(--ink)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {display}
          </span>
        </span>
      </Link>
    );
  }

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <Link href="/login" className="button secondary small nav-auth-button">
        {t('headerAuthLinks.signIn', 'Sign in')}
      </Link>
      <Link href="/register" className="button small nav-join-button">
        {t('headerAuthLinks.joinFree', 'Join free')}
      </Link>
    </div>
  );
}
