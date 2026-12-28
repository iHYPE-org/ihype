'use client';

import Link from 'next/link';
import { IhypeMark } from '@/components/brand/IhypeMark';

import { formatNumber } from '@/lib/format-locale';
import { SETTLEMENT_DAYS_AFTER_SHOW } from '@/lib/split-agreement';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '@/components/I18nProvider';

// ─── Icon ────────────────────────────────────────────────────────────────────

const ICON_PATHS: Record<string, string> = {
  flame: '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  venue: '<rect width="16" height="20" x="4" y="2" rx="2"/><path d="M9 22v-4h6v4M8 6h.01M16 6h.01M12 6h.01M12 10h.01M12 14h.01M16 10h.01M16 14h.01M8 10h.01M8 14h.01"/>',
};

function Icon({ name, size = 20, color = 'currentColor', strokeWidth = 1.75 }: {
  name: string; size?: number; color?: string; strokeWidth?: number;
}) {
  return (
    <svg
      width={size} height={size} viewBox="0 0 24 24"
      fill="none" stroke={color} strokeWidth={strokeWidth}
      strokeLinecap="round" strokeLinejoin="round"
      aria-hidden="true"
      style={{ display: 'inline-block', flexShrink: 0, verticalAlign: 'middle' }}
      dangerouslySetInnerHTML={{ __html: ICON_PATHS[name] || '' }}
    />
  );
}

// ─── Logo ────────────────────────────────────────────────────────────────────

function Logo({ size = 'md' }: { size?: 'sm' | 'md' | 'lg' }) {
  /* The real mark, at a cap height for the slide. This used to typeset
     "iHYPE" itself — 900 weight, +0.08em tracking, uppercase, with a
     four-hue gradient clipped to the letters on the closing slide — which is
     the letterspaced-caps-and-rainbow treatment the mark was redrawn to get
     rid of, surviving here as a second copy. */
  const cap = size === 'lg' ? 34 : size === 'sm' ? 12 : 18;
  return <IhypeMark size={cap} />;
}

// ─── HypeButton ──────────────────────────────────────────────────────────────

function HypeButton({ initialCount = 0, initiallyHyped = false }: { initialCount?: number; initiallyHyped?: boolean }) {
  const { locale, t } = useI18n();
  const [count, setCount] = useState(initialCount);
  const [hyped, setHyped] = useState(initiallyHyped);
  const [pop, setPop] = useState(false);
  function toggle() {
    const was = hyped;
    setHyped(!was);
    setCount(c => was ? Math.max(0, c - 1) : c + 1);
    if (!was) { setPop(true); setTimeout(() => setPop(false), 350); }
  }
  return (
    <button
      type="button" onClick={toggle} aria-pressed={hyped}
      style={{
        display: 'inline-flex', alignItems: 'center', gap: '0.5rem',
        padding: '0.6rem 1.25rem', minHeight: '2.6rem',
        borderRadius: 'var(--radius-pill)',
        border: hyped ? '1px solid transparent' : '1px solid var(--line-2)',
        background: hyped ? 'var(--accent)' : 'var(--hair-50)',
        color: hyped ? 'var(--ink-on-accent)' : 'var(--ink)',
        fontFamily: 'var(--f-d)', fontWeight: 700, fontSize: '0.9375rem',
        cursor: 'pointer',
        transform: pop ? 'scale(1.06)' : 'scale(1)',
        transition: 'transform .2s cubic-bezier(.34,1.56,.64,1), background .15s ease',
      }}
    >
      <Icon name={hyped ? 'check' : 'flame'} size={17} color={hyped ? 'var(--ink-on-accent)' : 'var(--accent)'} strokeWidth={hyped ? 3 : 1.75} />
      {hyped ? t('walkthroughDeck.hyped', 'Hyped') : t('walkthroughDeck.hype', 'Hype')} {formatNumber(locale, count)}
    </button>
  );
}

// ─── StatTile ────────────────────────────────────────────────────────────────

function StatTile({ value, label, color = 'var(--accent)' }: { value: string; label: string; color?: string }) {
  return (
    <div style={{
      padding: '1rem 1.25rem', borderRadius: 'var(--radius-lg)',
      border: '1px solid var(--hair-100)',
      background: 'var(--hair-40)',
      minWidth: 190,
    }}>
      <div style={{ fontFamily: 'var(--f-d)', fontWeight: 800, fontSize: '2rem', letterSpacing: '-0.03em', color, lineHeight: 1 }}>{value}</div>
      <div style={{ fontFamily: 'var(--f-m)', fontSize: '0.9375rem', letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--ink-3)', marginTop: 7 }}>{label}</div>
    </div>
  );
}

// ─── ListRow ─────────────────────────────────────────────────────────────────

function ListRow({ icon, iconTint = 'var(--accent)', title, subtitle }: {
  icon?: string; iconTint?: string; title: string; subtitle?: string;
}) {
  return (
    <div style={{
      display: 'flex', alignItems: 'center', gap: 12,
      padding: '0.75rem 1rem', borderRadius: 'var(--radius-md)',
      border: '1px solid var(--hair-100)',
      background: 'var(--hair-40)',
    }}>
      {icon && (
        <span style={{
          width: 42, height: 42, borderRadius: 'var(--radius-md)', flexShrink: 0,
          display: 'grid', placeItems: 'center', color: 'var(--ink-on-accent)',
          background: iconTint,
        }}>
          <Icon name={icon} size={18} />
        </span>
      )}
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontFamily: 'var(--f-b)', fontWeight: 700, fontSize: '0.9375rem', color: 'var(--ink)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{title}</div>
        {subtitle && <div style={{ fontFamily: 'var(--f-m)', fontSize: '0.9375rem', color: 'var(--ink-3)', marginTop: 2 }}>{subtitle}</div>}
      </div>
    </div>
  );
}

// ─── QRCode (visual placeholder) ─────────────────────────────────────────────

function qrMatrix(seed: string, n = 25): boolean[][] {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) { h ^= seed.charCodeAt(i); h = Math.imul(h, 16777619); }
  const rng = () => { h ^= h << 13; h ^= h >>> 17; h ^= h << 5; return ((h >>> 0) % 1000) / 1000; };
  const m: boolean[][] = Array.from({ length: n }, () => Array.from({ length: n }, () => rng() > 0.5));
  const finder = (r0: number, c0: number) => {
    for (let i = 0; i < 7; i++) for (let j = 0; j < 7; j++) {
      const edge = i === 0 || i === 6 || j === 0 || j === 6;
      const core = i >= 2 && i <= 4 && j >= 2 && j <= 4;
      m[r0 + i][c0 + j] = edge || core;
    }
    for (let k = -1; k <= 7; k++) {
      if (c0 + 7 < n && r0 + k >= 0 && r0 + k < n) m[r0 + k][c0 + 7] = false;
      if (r0 + 7 < n && c0 + k >= 0 && c0 + k < n) m[r0 + 7][c0 + k] = false;
      if (c0 - 1 >= 0 && r0 + k >= 0 && r0 + k < n) m[r0 + k][c0 - 1] = false;
      if (r0 - 1 >= 0 && c0 + k >= 0 && c0 + k < n) m[r0 - 1][c0 + k] = false;
    }
  };
  finder(0, 0); finder(0, n - 7); finder(n - 7, 0);
  return m;
}

function QRCode({ value = 'IHYPE', size = 176 }: { value?: string; size?: number }) {
  const m = React.useMemo(() => qrMatrix(value), [value]);
  const n = m.length, cell = size / n;
  // A QR needs a light quiet zone and dark modules to scan; theming either
  // one would break scanning in one of the two themes.
  const QUIET_ZONE = '#fff';     // design-exempt: QR quiet zone
  const MODULE = '#0b1220';      // design-exempt: QR module
  return (
    <div style={{ background: QUIET_ZONE, padding: 12, borderRadius: 'var(--radius-md)', lineHeight: 0 }}>
      <svg width={size} height={size} shapeRendering="crispEdges">
        {m.map((row, r) => row.map((on, c) => on
          ? <rect key={`${r}-${c}`} x={c * cell} y={r * cell} width={cell} height={cell} fill={MODULE} />
          : null
        ))}
      </svg>
    </div>
  );
}

function QRPass({ artist, detail, admits = 1, serial = 'IH-0000-0000' }: {
  artist: string; detail?: string; admits?: number; serial?: string;
}) {
  const { t } = useI18n();
  return (
    <div style={{
      borderRadius: 'var(--radius-2xl)', overflow: 'hidden',
      border: '1px solid var(--line-2)',
      background: 'var(--bg-3)', maxWidth: 340, width: '100%',
      boxShadow: '0 32px 80px rgba(0,0,0,.5)',
    }}>
      <div style={{ padding: '1.5rem', background: 'var(--accent)' }}>
        <div style={{ fontFamily: 'var(--f-m)', fontSize: '0.6875rem', letterSpacing: '0.14em', textTransform: 'uppercase', color: 'rgba(var(--ink-on-media-rgb),.85)' }}>
          iHYPE · {t('walkthroughDeck.admit', 'admit')} {admits}
        </div>
        <div style={{ fontFamily: 'var(--f-d)', fontWeight: 800, fontSize: '1.5rem', color: 'var(--ink-on-accent)', letterSpacing: '-0.02em', marginTop: 6, lineHeight: 1.1 }}>{artist}</div>
        {detail && <div style={{ fontFamily: 'var(--f-b)', fontSize: '0.9375rem', color: 'rgba(var(--ink-on-media-rgb),.92)', marginTop: 4 }}>{detail}</div>}
      </div>
      <div style={{ position: 'relative', height: 0 }}>
        <span style={{ position: 'absolute', left: -10, top: -10, width: 20, height: 20, borderRadius: '50%', background: 'var(--bg)' }} />
        <span style={{ position: 'absolute', right: -10, top: -10, width: 20, height: 20, borderRadius: '50%', background: 'var(--bg)' }} />
      </div>
      <div style={{ padding: '1.75rem 1.5rem 1.5rem', display: 'grid', placeItems: 'center', gap: '1rem', borderTop: '2px dashed var(--hair-100)' }}>
        <QRCode value={serial} />
        <div style={{ fontFamily: 'var(--f-m)', fontSize: '0.9375rem', letterSpacing: '0.1em', color: 'var(--ink-2)' }}>{serial}</div>
        <div style={{ fontFamily: 'var(--f-b)', fontSize: '0.9375rem', color: 'var(--ink-3)', textAlign: 'center' }}>{t('walkthroughDeck.scanAtDoor', 'Scan at the door · transferable · no app required')}</div>
      </div>
    </div>
  );
}

// ─── Shared slide-level helpers ───────────────────────────────────────────────

function Kick({ children }: { children: React.ReactNode }) {
  return <div style={{ fontFamily: 'var(--f-m)', fontSize: '1.0625rem', letterSpacing: '.2em', textTransform: 'uppercase', color: 'var(--accent-text)' }}>{children}</div>;
}

function H({ children, size = 64, style }: { children: React.ReactNode; size?: number; style?: React.CSSProperties }) {
  return <h2 style={{ fontFamily: 'var(--f-d)', fontWeight: 800, letterSpacing: '-.04em', color: 'var(--ink)', lineHeight: .95, margin: 0, fontSize: size, ...style }}>{children}</h2>;
}

function Body({ children, style }: { children: React.ReactNode; style?: React.CSSProperties }) {
  return <p style={{ fontFamily: 'var(--f-b)', color: 'var(--ink-2)', lineHeight: 1.6, margin: 0, ...style }}>{children}</p>;
}

function StepCard({ children, style }: { children: React.ReactNode; style?: React.CSSProperties }) {
  return (
    <div style={{
      borderRadius: 22, padding: 34,
      background: 'var(--hair-40)',
      border: '1px solid var(--hair-100)', ...style,
    }}>
      {children}
    </div>
  );
}

function Num({ children }: { children: React.ReactNode }) {
  return <div style={{ fontFamily: 'var(--f-m)', fontSize: '0.9375rem', letterSpacing: '.14em', color: 'var(--ink-3)' }}>{children}</div>;
}

// ─── Slides ───────────────────────────────────────────────────────────────────

const SLIDE_STYLE: React.CSSProperties = {
  width: 1280, height: 720,
  position: 'absolute', inset: 0,
  boxSizing: 'border-box', overflow: 'hidden',
  display: 'flex',
};

function Slide01Cover() {
  const { t } = useI18n();
  return (
    <section style={{ ...SLIDE_STYLE, background: 'var(--bg)', padding: 88, flexDirection: 'column', justifyContent: 'space-between' }}>
      {/* Two 600px blurred colour orbs used to sit here, accent at .3 and
          `--role-fan` at .22 — a corner-to-corner pastel gradient on a white
          cover slide, and a role token spent on decoration. The cover carries
          the mark, the title and the kicker; that is the whole slide. */}
      <div style={{ position: 'relative' }}><Logo size="lg" /></div>
      <div style={{ position: 'relative' }}>
        <Kick>{t('walkthroughDeck.slide01Kick', 'Product walkthrough')}</Kick>
        <h1 style={{ fontFamily: 'var(--f-d)', fontWeight: 800, letterSpacing: '-.04em', color: 'var(--ink)', lineHeight: .95, margin: '22px 0 0', fontSize: '5.75rem' }}>{t('walkthroughDeck.slide01TitleLine1', 'One loop.')}<br />{t('walkthroughDeck.slide01TitleLine2', 'Four roles.')}<br />{t('walkthroughDeck.slide01TitleLine3', "No iHYPE ticket fee.")}</h1>
        <Body style={{ fontSize: '1.4375rem', maxWidth: '60ch', marginTop: 26 }}>
          {t('walkthroughDeck.slide01Body', 'How a single hype turns into a booked show, a sold ticket, a paid artist, and a fan who got in early — with iHYPE taking nothing.')}
        </Body>
      </div>
    </section>
  );
}

function Slide02Problem() {
  const { t } = useI18n();
  return (
    <section style={{ ...SLIDE_STYLE, background: 'var(--bg-2)', padding: 88, flexDirection: 'column', justifyContent: 'center' }}>
      <H size={60} style={{ marginTop: 26 }}>{t('publicListen.title', 'Listen before joining')}</H>
      <Body style={{ fontSize: '1.3125rem', maxWidth: '58ch', marginTop: 22 }}>{t('publicListen.intro', 'Hear music shared by artists and find upcoming shows. No account or location required.')}</Body>
      <div className="wt-actions">
        <Link href="/listen-first" className="button">{t('publicListen.title', 'Listen before joining')}</Link>
        <Link href="/find-music" className="button">{t('unifiedSearch.title', 'Find local music')}</Link>
        <Link href="/register" className="button">{t('headerAuthLinks.joinFree', 'Join free')}</Link>
      </div>
    </section>
  );
}

function Slide03Loop() {
  const { t } = useI18n();
  /* Steps in the loop, not roles. Whoever shared the HYPE Link — fan,
     artist or venue — is credited with the referral; since 2026-09-25 that
     is a record, not a share of the ticket. Naming them a "Promoter" here
     made a sequence of actions read as a list of account types. */
  const steps = [
    { key: 'fanHypes', label: t('walkthroughDeck.slide03RoleFanHypes', 'Fan hypes'), color: 'var(--role-fan)' },
    { key: 'venueSeesDemand', label: t('walkthroughDeck.slide03RoleVenueSeesDemand', 'Venue sees demand'), color: 'var(--role-venue)' },
    { key: 'artistAccepts', label: t('walkthroughDeck.slide03RoleArtistAccepts', 'Artist accepts'), color: 'var(--accent-text)' },
    { key: 'fanBuys', label: t('walkthroughDeck.slide03RoleFanBuys', 'Fan buys'), color: 'var(--ink)' },
    { key: 'sharerCredited', label: t('walkthroughDeck.slide03StepSharerCredited', 'Whoever shared is credited'), color: 'var(--role-fan)' },
    { key: 'everyonePaid', label: t('walkthroughDeck.slide03RoleEveryonePaid', 'Everyone paid'), color: 'var(--role-venue)' },
  ];
  return (
    <section style={{ ...SLIDE_STYLE, background: 'var(--bg)', padding: '80px 88px', flexDirection: 'column', justifyContent: 'center' }}>
      <Kick>{t('walkthroughDeck.slide03Kick', 'The iHYPE loop')}</Kick>
      <H size={54} style={{ marginTop: 24, marginBottom: 44 }}>{t('walkthroughDeck.slide03TitleStep', 'Every step feeds the next.')}</H>
      <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
        {steps.map((r, i) => (
          <React.Fragment key={r.key}>
            <span style={{ fontFamily: 'var(--f-d)', fontWeight: 800, fontSize: '1.375rem', color: r.color }}>{r.label}</span>
            {i < steps.length - 1 && <span style={{ color: 'var(--ink-3)', fontSize: '1.5rem' }}>→</span>}
          </React.Fragment>
        ))}
      </div>
      <Body style={{ fontSize: '1.25rem', marginTop: 40, maxWidth: '62ch' }}>
        {t('walkthroughDeck.slide03Body', "The next slides use an illustrative show, Midnight Echo at The Echo, to explain the process.")}
      </Body>
    </section>
  );
}

function Slide04Hype() {
  const { t } = useI18n();
  return (
    <section style={{ ...SLIDE_STYLE, background: 'var(--bg)', padding: 88, flexDirection: 'column', justifyContent: 'center' }}>
      <Num>{t('walkthroughDeck.slide04Num', '01 / 06 · FAN')}</Num>
      <H size={64} style={{ marginTop: 18 }}>{t('walkthroughDeck.slide04Title', 'A fan hypes a track.')}</H>
      <Body style={{ fontSize: '1.3125rem', maxWidth: '58ch', marginTop: 22 }}>
        {t('walkthroughDeck.slide04Body', "In Listen, play local or artist radio, or search for music. Expand the player for Up next, art, lyrics and available videos. HYPE signals demand for artists. Discover highlights recent releases, nearby shows and followed artists with no automatic playback.")}
      </Body>
      <div style={{ marginTop: 40, display: 'flex', gap: 14, alignItems: 'center' }}>
        <HypeButton initialCount={1284} initiallyHyped={true} />
        <Body style={{ fontSize: '1.125rem' }}>{t('walkthroughDeck.slide04Caption', "One HYPE per target per 24 hours")}</Body>
      </div>
    </section>
  );
}

function Slide05Demand() {
  const { t } = useI18n();
  return (
    <section style={{ ...SLIDE_STYLE, background: 'var(--bg)', padding: 88, flexDirection: 'column', justifyContent: 'center' }}>
      <Num>{t('walkthroughDeck.slide05Num', '02 / 06 · VENUE')}</Num>
      <H size={64} style={{ marginTop: 18 }}>{t('walkthroughDeck.slide05Title', 'Demand radar lights up.')}</H>
      <Body style={{ fontSize: '1.3125rem', maxWidth: '58ch', marginTop: 22 }}>
        {t('walkthroughDeck.slide05Body', "Aggregated local hype tells The Echo who's about to pop — so they book the room before the rest of the city catches on.")}
      </Body>
      <div style={{ marginTop: 40, display: 'flex', gap: 16 }}>
        <StatTile value="+61%" label={t('walkthroughDeck.slide05Stat1', 'Local hype, 30d')} color="var(--role-venue)" />
        <StatTile value="#1" label={t('walkthroughDeck.slide05Stat2', 'On the LA radar')} color="var(--accent)" />
      </div>
    </section>
  );
}

function Slide06Booking() {
  const { t } = useI18n();
  return (
    <section style={{ ...SLIDE_STYLE, background: 'var(--bg)', padding: 88, flexDirection: 'column', justifyContent: 'center' }}>
      <Num>{t('walkthroughDeck.slide06Num', '03 / 06 · ARTIST')}</Num>
      <H size={64} style={{ marginTop: 18 }}>{t('walkthroughDeck.slide06Title', 'The offer becomes a show.')}</H>
      <Body style={{ fontSize: '1.3125rem', maxWidth: '58ch', marginTop: 22 }}>
        {t('walkthroughDeck.slide06Body', "Create private event drafts and send offers. The artist reviews the offer; the venue and every act sign the split before ticket sales. Download signed copies and check delivery.")}
      </Body>
      <div style={{ marginTop: 40, maxWidth: 560 }}>
        <ListRow icon="venue" iconTint="var(--role-venue)" title={t('walkthroughDeck.slide06RowTitle', 'The Echo — Fri Jun 27')} subtitle={t('walkthroughDeck.slide06RowSubtitle', '300 cap · $18 · offer accepted')} />
      </div>
    </section>
  );
}

function Slide07Ticket() {
  const { t } = useI18n();
  return (
    <section style={{ ...SLIDE_STYLE, background: 'var(--bg)', padding: '80px 88px', flexDirection: 'row', alignItems: 'center', gap: 64 }}>
      <div style={{ flex: 1 }}>
        <Num>{t('walkthroughDeck.slide07Num', '04 / 06 · FAN')}</Num>
        <H size={60} style={{ marginTop: 18 }}>{t('walkthroughDeck.slide07Title', 'A ticket, at face value.')}</H>
        <Body style={{ fontSize: '1.3125rem', maxWidth: '46ch', marginTop: 22 }}>
          {t('walkthroughDeck.slide07BodyVenueSells', "The venue sets the ticket price; sales tax may apply. iHYPE platform fee: $0; iHYPE takes no share. Payment processing costs still apply to the venue; a ticket transfer can have a processor fee.")}
        </Body>
        {/* No split bar since 2026-09-27 (DESIGN_SYNC row 528): there is no
            fixed split to draw — each act's percentage is its own signed
            offer. */}
        <Body style={{ fontSize: '1rem', maxWidth: '46ch', marginTop: 18 }}>
          {t('walkthroughDeck.slide07SignedNote', 'Tickets go on sale only once every act on the bill has signed its split with the venue.')}
        </Body>
      </div>
      <QRPass artist="Midnight Echo" detail="The Echo · Fri Jun 27" admits={1} serial="IH-S1-4F2A91" />
    </section>
  );
}

function Slide08Referral() {
  const { t } = useI18n();
  return (
    <section style={{ ...SLIDE_STYLE, background: 'var(--bg)', padding: 88, flexDirection: 'column', justifyContent: 'center' }}>
      <Num>{t('walkthroughDeck.slide08NumSharing', '05 / 06 · SHARING')}</Num>
      <H size={64} style={{ marginTop: 18 }}>{t('walkthroughDeck.slide08TitleCredited', 'Sharing is credited.')}</H>
      <Body style={{ fontSize: '1.3125rem', maxWidth: '58ch', marginTop: 22 }}>
        {t('walkthroughDeck.slide08BodyTracks', "In Me, share your personal HYPE link to invite someone to iHYPE. Eligible signup HYPE credit is capped daily; eligible ticket referrals may be recorded, never paid as commission. It is not a playlist or event link. Use Share on individual artist, venue or show pages for those links. Use Share in the player for eligible tracks.")}
      </Body>
      <div style={{ marginTop: 40, display: 'flex', gap: 16 }}>
        <StatTile value={t('walkthroughDeck.slide08StatCreditedValue', 'Credited')} label={t('walkthroughDeck.slide08StatCredited', "Eligible referrals and ticket sales")} color="var(--role-fan)" />
        <StatTile value="0%" label={t('walkthroughDeck.slide08Stat2', 'Skimmed by iHYPE')} color="var(--success)" />
      </div>
    </section>
  );
}

function Slide09Payout() {
  const { t } = useI18n();
  return (
    <section style={{ ...SLIDE_STYLE, background: 'var(--bg)', padding: 88, flexDirection: 'column', justifyContent: 'center' }}>
      <Num>{t('walkthroughDeck.slide09Num', '06 / 06 · EVERYONE')}</Num>
      <H size={60} style={{ marginTop: 18 }}>{t('walkthroughDeck.slide09Title', 'Doors open. Then acts are paid.')}</H>
      <Body style={{ fontSize: '1.3125rem', maxWidth: '60ch', marginTop: 22 }}>
        {t('walkthroughDeck.slide09BodyAgreement', "The venue pays each act directly under the signed agreement. Authorized door staff prepare the scanner while online; offline admission is provisional until synced.")}
      </Body>
      <div style={{ display: 'flex', gap: 16, marginTop: 40 }}>
        <StatTile value={t('walkthroughDeck.slide09SignedValue', 'Signed')} label={t('walkthroughDeck.slide09SignedLabel', 'Every act’s split, before sales')} color="var(--role-artist)" />
        <StatTile value={t('walkthroughDeck.slide09DaysValue', '{n} days').replace('{n}', String(SETTLEMENT_DAYS_AFTER_SHOW))} label={t('walkthroughDeck.slide09DaysLabel', 'For the venue to pay each act')} color="var(--role-venue)" />
        <StatTile value="$0" label={t('walkthroughDeck.slide09Stat3', 'iHYPE fee')} color="var(--success)" />
      </div>
    </section>
  );
}

function Slide10Surfaces() {
  const { t } = useI18n();
  const surfaces = [
    { key: 'web', title: t('walkthroughDeck.slide10SurfaceWebTitle', 'Web'), body: t('walkthroughDeck.slide10SurfaceWebBody', 'Listen before joining. The same account can restore its saved music queue paused; data-saving playback is optional in Settings.') },
    { key: 'mobile', title: t('walkthroughDeck.slide10SurfaceMobileTitle', 'Mobile'), body: t('walkthroughDeck.slide10SurfaceMobileBody', "Mobile web and installed app: Listen, Map, Tickets and Me.") },
    { key: 'studio', title: t('walkthroughDeck.slide10SurfaceStudioTitle', 'Studio'), body: t('walkthroughDeck.slide10SurfaceStudioBody', 'Me → Profiles: swipe Dashboard, About, Stats & analytics, Media, Tour / events, Page creator and artist Press kit. Edit the automatic site in preview; publish explicitly.') },
    { key: 'ticketing', title: t('walkthroughDeck.slide10SurfaceTicketingTitle', 'Ticketing'), body: t('walkthroughDeck.slide10SurfaceTicketingBody', 'Save shows, open calendar files and keep QR tickets in Tickets. Prepare digital tickets online before the door.') },
    { key: 'designSystem', title: t('walkthroughDeck.slide10SurfaceDesignSystemTitle', "Advertising"), body: t('walkthroughDeck.slide10SurfaceDesignSystemBody', "Optional paid music ads are labeled on radio. Review campaign status, delivery and billing reports.") },
    { key: 'brand', title: t('walkthroughDeck.slide10SurfaceBrandTitle', 'Find shows'), body: t('walkthroughDeck.slide10SurfaceBrandBodyNet', 'Browse upcoming events on Map; use Tonight’s shows in your local scene when available. Location is optional.') },
  ];
  return (
    <section style={{ ...SLIDE_STYLE, background: 'var(--bg-2)', padding: 88, flexDirection: 'column', justifyContent: 'center' }}>
      <Kick>{t('walkthroughDeck.slide10Kick', 'What ships today')}</Kick>
      <H size={54} style={{ marginTop: 26, marginBottom: 40 }}>{t('walkthroughDeck.slide10Title', 'Every surface, designed.')}</H>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 18 }}>
        {surfaces.map(s => (
          <StepCard key={s.key} style={{ padding: 26 }}>
            <div style={{ fontFamily: 'var(--f-d)', fontWeight: 800, fontSize: '1.375rem', letterSpacing: '-.04em', color: 'var(--ink)', lineHeight: .95 }}>{s.title}</div>
            <Body style={{ fontSize: '1rem', marginTop: 8 }}>{s.body}</Body>
          </StepCard>
        ))}
      </div>
    </section>
  );
}

function Slide11Quote() {
  const { t } = useI18n();
  return (
    <section style={{ ...SLIDE_STYLE, background: 'var(--accent)', padding: 96, flexDirection: 'column', justifyContent: 'center' }}>
      <div style={{ fontFamily: 'var(--f-s)', fontSize: '3.875rem', lineHeight: 1.18, color: 'var(--ink-on-accent)', maxWidth: '24ch' }}>
        &ldquo;{t('walkthroughDeck.slide11QuoteAgreement', 'The venue sells the ticket. Every act signs its split. iHYPE takes nothing.')}&rdquo;
      </div>
      <div style={{ fontFamily: 'var(--f-m)', fontSize: '1.125rem', letterSpacing: '.14em', textTransform: 'uppercase', color: 'rgba(var(--ink-on-media-rgb),.8)', marginTop: 40 }}>
        {t('walkthroughDeck.slide11Caption', 'Locked in the charter')}
      </div>
    </section>
  );
}

function Slide12Close() {
  const { t } = useI18n();
  return (
    <section style={{ ...SLIDE_STYLE, background: 'var(--bg)', padding: 88, flexDirection: 'column', justifyContent: 'center', alignItems: 'center', textAlign: 'center' }}>
      <Logo size="lg" />
      <h2 style={{ fontFamily: 'var(--f-d)', fontWeight: 800, letterSpacing: '-.04em', color: 'var(--ink)', lineHeight: .95, margin: '32px 0 0', fontSize: '5rem' }}>
        {t('walkthroughDeck.slide12TitleLine1', 'For the scene,')}<br />{t('walkthroughDeck.slide12TitleLine2', 'not the algorithm.')}
      </h2>
      <Body style={{ fontSize: '1.375rem', marginTop: 24 }}>ihype.org</Body>
    </section>
  );
}

// ─── Deck ─────────────────────────────────────────────────────────────────────

const SLIDES = [
  Slide01Cover, Slide02Problem, Slide03Loop, Slide04Hype, Slide05Demand,
  Slide06Booking, Slide07Ticket, Slide08Referral, Slide09Payout,
  Slide10Surfaces, Slide11Quote, Slide12Close,
];

export function WalkthroughDeck() {
  const { t } = useI18n();
  const [index, setIndex] = useState(0);
  const stageRef = useRef<HTMLDivElement>(null);

  const show = useCallback((n: number) => {
    setIndex(Math.max(0, Math.min(SLIDES.length - 1, n)));
  }, []);

  useEffect(() => {
    function scale() {
      if (!stageRef.current) return;
      const k = Math.min(window.innerWidth / 1280, window.innerHeight / 720);
      // translate first, then scale: the stage is pinned at the wrap's centre
      // point and pulled back by half its own size, which is what actually
      // centres a 1280x720 box inside a 393px viewport. Relying on the grid's
      // `place-items: center` did not — an item wider than its track is laid
      // out from the start edge, so on a phone the whole deck sat off-screen
      // to the right behind `overflow: hidden` and the page rendered blank.
      stageRef.current.style.transform = `translate(-50%, -50%) scale(${k})`;
    }
    scale();
    window.addEventListener('resize', scale);
    return () => window.removeEventListener('resize', scale);
  }, []);

  useEffect(() => {
    stageRef.current?.parentElement?.scrollTo({ top: 0 });
  }, [index]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.target as HTMLElement | null)?.closest('a, button, input, select, textarea')) return;
      if (e.key === 'ArrowRight' || e.key === ' ') { show(index + 1); e.preventDefault(); }
      if (e.key === 'ArrowLeft') { show(index - 1); e.preventDefault(); }
      if (e.key === 'Escape') { /* no-op; just prevent defaults */ }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [index, show]);

  const CurrentSlide = SLIDES[index];

  return (
    <>
      <style>{`
        #wt-wrap { position: fixed; inset: 0; display: grid; place-items: center; overflow: hidden; z-index: 9999; background: var(--bg); }
        #wt-stage { width: 1280px; height: 720px; transform-origin: center; flex-shrink: 0; position: absolute; top: 50%; left: 50%; }
        #wt-nav { position: fixed; bottom: 22px; left: 50%; transform: translateX(-50%); display: flex; align-items: center; gap: 16px; z-index: 10000; }
        #wt-nav button { width: 48px; height: 48px; border-radius: 999px; border: 1px solid var(--hair-160); background: var(--line); color: var(--ink); font-size: 1rem; cursor: pointer; display: grid; place-items: center; }
        #wt-nav button:hover { background: var(--hair-120); }
        #wt-count { font-family: var(--f-m); font-size: 0.8125rem; letter-spacing: .14em; color: var(--ink-3); min-width: 64px; text-align: center; }
        .wt-actions { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 24px; }
        .wt-actions a { display: inline-flex; min-height: 48px; align-items: center; justify-content: center; }
        @media (max-width: 900px), (max-height: 600px) {
          #wt-wrap { display: block; overflow-y: auto; overscroll-behavior: contain; padding-bottom: 84px; }
          #wt-stage { position: static !important; transform: none !important; width: 100%; height: auto; }
          #wt-stage > section { position: static !important; width: 100% !important; height: auto !important; min-height: 0; padding: 24px !important; overflow: visible !important; flex-direction: column !important; gap: 16px !important; justify-content: flex-start !important; }
          #wt-stage section h1, #wt-stage section h2 { font-size: clamp(1.75rem, 7vw, 2.75rem) !important; line-height: 1.15 !important; overflow-wrap: anywhere; margin-top: 16px !important; margin-bottom: 12px !important; }
          #wt-stage section p { font-size: 1rem !important; line-height: 1.5 !important; max-width: none !important; }
          #wt-stage section > div { max-width: 100% !important; min-width: 0; }
          #wt-stage section > div[style*="grid-template-columns"] { grid-template-columns: minmax(0, 1fr) !important; gap: 12px !important; }
          #wt-stage section > div[style*="display: flex"] { flex-wrap: wrap !important; gap: 12px !important; margin-top: 16px !important; }
          #wt-stage section > div[style*="display: flex"] > div { min-width: 0 !important; flex: 1 1 100%; }
          #wt-stage section > div[style*="font-size: 3.875rem"] { font-size: 1.5rem !important; }
          #wt-stage button { min-height: 48px; }
          #wt-stage .wt-actions { flex-direction: column; align-items: stretch !important; }
          #wt-nav { bottom: 0; width: 100%; justify-content: center; padding: 12px; background: var(--bg); border-top: 1px solid var(--hair-100); }
        }
        @media print {
          @page { size: 1280px 720px; margin: 0; }
          #wt-wrap { position: static; display: block; background: var(--bg); }
          #wt-stage { transform: none !important; position: static; width: 1280px; height: auto; }
          #wt-nav { display: none !important; }
        }
      `}</style>
      <div id="wt-wrap">
        <div id="wt-stage" ref={stageRef}>
          <CurrentSlide />
        </div>
        <div id="wt-nav">
          <button onClick={() => show(index - 1)} aria-label={t('walkthroughDeck.previousSlide', 'Previous slide')} disabled={index === 0} style={{ opacity: index === 0 ? 0.3 : 1 }}>←</button>
          <span id="wt-count">{index + 1} / {SLIDES.length}</span>
          <button onClick={() => show(index + 1)} aria-label={t('walkthroughDeck.nextSlide', 'Next slide')} disabled={index === SLIDES.length - 1} style={{ opacity: index === SLIDES.length - 1 ? 0.3 : 1 }}>→</button>
        </div>
      </div>
    </>
  );
}
