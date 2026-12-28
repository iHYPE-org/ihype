'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useI18n } from '@/components/I18nProvider';

export function DoorStaffManager({ showId, slug, title, grants }: {
  showId: string; slug: string; title: string; grants: { id: string; user: { username: string } }[];
}) {
  const { t } = useI18n();
  const router = useRouter();
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  const [username, setUsername] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const scanner = `/app/me/shows/${encodeURIComponent(slug)}/scan`;
  async function change(body: { action: 'grant'; username: string } | { action: 'revoke'; grantId: string }) {
    if (!ready || busy) return;
    setBusy(true); setNote('');
    try {
      const res = await fetch(`/api/shows/${encodeURIComponent(showId)}/door-staff`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      if (!res.ok) { setNote(t('doorStaff.failed', 'Could not update access. Check the exact verified username or reconnect.')); return; }
      setUsername('');
      setNote(t('doorStaff.updated', 'Scanner access updated.'));
      router.refresh();
    } catch { setNote(t('doorStaff.failed', 'Could not update access. Check the exact verified username or reconnect.')); }
    finally { setBusy(false); }
  }
  return <div className="mmm-door door-staff-manager">
    <h1>{t('doorStaff.manage', 'Manage scanner access')} · {title}</h1>
    <p>{t('doorStaff.scope', 'Grant an existing verified member scanner access for this event only. Share the scanner link with them; they must sign in and download on their own phone.')}</p>
    <div className="door-staff-actions">
      <Link className="mmm-btn-primary" href={scanner}>{t('doorStaff.open', 'Open event scanner')}</Link>
      <button className="mmm-btn-ghost" type="button" disabled={!ready} onClick={async () => {
        try { await navigator.clipboard.writeText(new URL(scanner, location.origin).href); setNote(t('doorStaff.copied', 'Scanner link copied.')); }
        catch { setNote(t('doorStaff.failed', 'Could not update access. Check the exact verified username or reconnect.')); }
      }}>{t('doorStaff.copy', 'Copy scanner link')}</button>
    </div>
    <form aria-busy={!ready || busy} onSubmit={e => { e.preventDefault(); if (ready && !busy && username.trim()) void change({ action: 'grant', username: username.trim() }); }}>
      <label htmlFor="door-staff-username">{t('doorStaff.username', 'Staff username')}</label>
      <div className="door-staff-actions">
        <input id="door-staff-username" className="input" disabled={!ready || busy} value={username} maxLength={80} autoCapitalize="none" autoComplete="off" onChange={e => setUsername(e.target.value)} required />
        <button className="mmm-btn-primary" type="submit" disabled={!ready || busy || !username.trim()}>{t('doorStaff.grant', 'Grant access')}</button>
      </div>
    </form>
    <p role="status">{!ready ? t('doorScanner.checking', 'Checking…') : note}</p>
    <p>{t('doorStaff.revokeNote', 'Revocation takes effect online immediately. A disconnected phone may continue provisional validation until it reconnects or its download expires.')}</p>
    {grants.length === 0 && <p>{t('doorStaff.none', 'No delegated staff for this event.')}</p>}
    <ul>{grants.map(grant => <li key={grant.id} className="door-staff-actions">
      <span>{grant.user.username}</span>
      <button className="mmm-btn-ghost" type="button" disabled={!ready || busy} onClick={() => void change({ action: 'revoke', grantId: grant.id })}>{t('doorStaff.revoke', 'Revoke access')}</button>
    </li>)}</ul>
    <style>{`
      .door-staff-manager { overflow-wrap:anywhere; }
      .door-staff-actions { display:flex; flex-wrap:wrap; align-items:center; gap:8px; margin-block:12px; }
      .door-staff-actions > * { min-width:0; min-height:48px; }
      .door-staff-actions input { flex:1 1 150px; max-width:100%; }
      .door-staff-actions span { display:flex; align-items:center; flex:1 1 100px; }
      .door-staff-manager ul { padding:0; list-style:none; }
    `}</style>
  </div>;
}
