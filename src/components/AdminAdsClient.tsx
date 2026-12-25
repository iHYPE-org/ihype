'use client';

import { useState, useCallback, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { AdminReauthPrompt } from '@/components/AdminReauthPrompt';
import { useI18n } from '@/components/I18nProvider';
import Link from 'next/link';

interface Ad {
  id: string;
  title: string;
  scope: string;
  city?: string | null;
  audioUrl: string | null;
  audioDurationSecs: number | null;
  clickUrl: string | null;
  status: string;
  impressions: number;
  budgetCents: number;
  spentCents: number;
  pricingModel: string;
  authorizedAt: Date | null;
  settledAt: Date | null;
  settledChargedCents: number | null;
  refundedCents: number | null;
  createdAt: Date;
  slot: { name: string } | null;
  advertiser: { name: string | null; email: string | null } | null;
}

const STATUS_COLORS: Record<string, string> = {
  APPROVED: 'success',
  REJECTED: 'error',
  PENDING: 'warning',
  AWAITING_PAYMENT: 'warning',
  PAUSED: 'warning',
  CANCELLED: '',
};

interface Props {
  ads: Ad[];
  status: string;
  q: string;
  page: number;
  total: number;
  pageSize: number;
  statusCounts: Record<string, number>;
}

export function AdminAdsClient({ ads: initial, status, q, page, total, pageSize, statusCounts }: Props) {
  const { t } = useI18n();
  const router = useRouter();
  const [ads, setAds] = useState(initial);
  const [loading, setLoading] = useState<string | null>(null);
  const [reauth, setReauth] = useState<{ id: string; status: 'APPROVED' | 'REJECTED' } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => setAds(initial), [initial]);
  const pages = Math.ceil(total / pageSize);

  const navigate = useCallback((overrides: Record<string, string>) => {
    const params = new URLSearchParams({ ...(status ? { status } : {}), ...(q ? { q } : {}), page: String(page), ...overrides });
    router.push(`/admin/ads?${params}`);
  }, [status, q, page, router]);

  async function updateStatus(id: string, newStatus: 'APPROVED' | 'REJECTED') {
    setLoading(id);
    setReauth(null);
    setError('');

    const res = await fetch('/api/admin/ads', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, status: newStatus }),
    });
    const payload = await res.json().catch(() => ({}));

    if (res.ok) {
      // Approving stores AWAITING_PAYMENT, not APPROVED — the campaign only
      // goes live once the advertiser pays through Stripe Checkout. Reflect
      // what the server actually stored rather than the requested status.
      const stored = typeof payload?.ad?.status === 'string' ? payload.ad.status : newStatus;
      setAds(prev => prev.map(a => a.id === id ? { ...a, status: stored } : a));
      router.refresh();
    } else if (payload.requiresReauth) {
      setReauth({ id, status: newStatus });
    } else {
      setError(typeof payload.error === 'string' ? payload.error : 'Action failed.');
    }

    setLoading(null);
  }

  return (
    <div className="admin-ad-readiness">
      <nav className="admin-ad-queue" aria-label={t('adReadiness.campaignOverview', 'Campaign overview')}>
        <Link href="/admin/ads?status=PENDING">{statusCounts.PENDING ?? 0} {t('adminAdsClient.statusPending', 'Pending review')}</Link>
        <Link href="/admin/ads?status=AWAITING_PAYMENT">{statusCounts.AWAITING_PAYMENT ?? 0} {t('advertiseDashboardPage.awaitingPayment', 'AWAITING PAYMENT')}</Link>
        <Link href="/admin/ads?status=APPROVED">{statusCounts.APPROVED ?? 0} {t('adminAdsClient.statusApproved', 'Approved')}</Link>
      </nav>
      {reauth ? (
        <AdminReauthPrompt
          onCancel={() => setReauth(null)}
          onSuccess={() => {
            const pending = reauth;
            setReauth(null);
            void updateStatus(pending.id, pending.status);
          }}
        />
      ) : null}
      {error ? <small className="status-note status-note-error">{error}</small> : null}
      {/* Filters */}
      <div style={{ display: 'flex', gap: 8, marginBottom: 20, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <input
          aria-label={t('adminAdsClient.searchPlaceholder', 'Search campaign title or link…')}
          defaultValue={q}
          placeholder={t('adminAdsClient.searchPlaceholder', 'Search campaign title or link…')}
          className="input"
          style={{ flex: 1, minWidth: 0 }}
          onKeyDown={e => { if (e.key === 'Enter') navigate({ q: (e.target as HTMLInputElement).value, page: '1' }); }}
          onChange={e => { if (!e.target.value) navigate({ q: '', page: '1' }); }}
        />
        <select
          aria-label={t('adminAdsClient.statusAll', 'All statuses')}
          defaultValue={status}
          className="input"
          style={{ width: 180, maxWidth: '100%' }}
          onChange={e => navigate({ status: e.target.value, page: '1' })}
        >
          <option value="">{t('adminAdsClient.statusAll', 'All statuses')}</option>
          <option value="PENDING">{t('adminAdsClient.statusPending', 'Pending review')}</option>
          <option value="AWAITING_PAYMENT">{t('advertiseDashboardPage.awaitingPayment', 'AWAITING PAYMENT')}</option>
          <option value="APPROVED">{t('adminAdsClient.statusApproved', 'Approved')}</option>
          <option value="REJECTED">{t('adminAdsClient.statusRejected', 'Rejected')}</option>
          <option value="PAUSED">{t('adminAdsClient.statusPaused', 'Paused')}</option>
          <option value="CANCELLED">{t('adminAdsClient.statusCancelled', 'Cancelled')}</option>
        </select>
      </div>

      {/* List */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {ads.length === 0 && <p className="empty">{t('adminAdsClient.noCampaigns', 'No campaigns found.')}</p>}
        {ads.map((ad) => (
          <div className="panel" key={ad.id} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 8 }}>
              <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                <strong>{ad.title}</strong>
                <span className="meta" style={{ marginLeft: 8 }}>{ad.slot?.name ?? ad.scope}{ad.city ? ` · ${ad.city}` : ''}</span>
                {ad.advertiser?.email && <span className="meta" style={{ marginLeft: 8 }}>· {ad.advertiser.name ?? ad.advertiser.email}</span>}
              </div>
              <span className={`badge ${STATUS_COLORS[ad.status] ?? ''}`}>{ad.status}</span>
            </div>
            {ad.clickUrl && (
              <p className="meta" style={{ overflowWrap: 'anywhere' }}>
                <a href={ad.clickUrl} rel="noopener noreferrer" target="_blank">{ad.clickUrl}</a>
              </p>
            )}
            {ad.audioUrl ? (
              <audio controls preload="none" src={ad.audioUrl} style={{ height: 48, width: '100%', maxWidth: 320 }} />
            ) : (
              <p className="meta">{t('adminAdsClient.noAudio', 'No ad audio uploaded.')}</p>
            )}
            <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
              <span className="meta">{new Date(ad.createdAt).toLocaleString()}</span>
              {typeof ad.audioDurationSecs === 'number' && <span className="meta">:{ad.audioDurationSecs}</span>}
              {/* No clicks stat: an audio spot has no click-through, nothing in
                  the codebase ever incremented Ad.clicks, and this rendered a
                  permanent 0 next to a real impression count — which reads as
                  "nobody clicked", not "there is nothing to click".
                  /advertise/dashboard dropped it for the same reason. */}
              <span className="meta">{ad.impressions.toLocaleString()} {t('adminAdsClient.impressions', 'impressions')}</span>
              <span className="meta">{ad.pricingModel === 'METERED' ? t('adReadiness.legacyMetered', 'Legacy metered') : t('adReadiness.fixedSponsorship', 'Fixed sponsorship')} · {t('adReadiness.quoteCap', 'Maximum quoted charge')}: ${(ad.budgetCents / 100).toFixed(2)}</span>
              {ad.pricingModel === 'METERED' ? <span className="meta">${(Math.max(0, ad.budgetCents - ad.spentCents) / 100).toFixed(2)} {t('adminAdsClient.budgetRemaining', 'budget remaining')}</span> : ad.authorizedAt && <span className="meta">{t('advertiseDashboardPage.paid', 'Paid')}: ${(ad.budgetCents / 100).toFixed(2)}</span>}
              {ad.settledAt && <span className="meta">{t('adReadiness.settledRetained', 'Settled amount retained')}: {ad.settledChargedCents === null ? t('adReadiness.unknown', 'Unknown') : `$${(ad.settledChargedCents / 100).toFixed(2)}`} · {t('advertiseDashboardPage.refunded', 'Refunded')}: {ad.refundedCents === null ? t('adReadiness.unknown', 'Unknown') : `$${(ad.refundedCents / 100).toFixed(2)}`}</span>}
            </div>
            {ad.status === 'PENDING' && (
              <div className="admin-ad-review-actions">
                <button className="button small" disabled={loading === ad.id} onClick={() => updateStatus(ad.id, 'APPROVED')}>{t('adminAdsClient.approve', 'Approve')} · {t('adReadiness.forPayment', 'for payment')}</button>
                <button className="button small secondary" disabled={loading === ad.id} onClick={() => updateStatus(ad.id, 'REJECTED')}>{t('adminAdsClient.reject', 'Reject')}</button>
              </div>
            )}
          </div>
        ))}
      </div>

      <style>{`
        .admin-ad-queue { display:flex; flex-wrap:wrap; gap:8px; margin-bottom:12px; }
        .admin-ad-queue a { display:flex; align-items:center; flex:1 1 120px; min-height:48px; padding:8px 12px; border:1px solid var(--line-2); border-radius:var(--radius-md); overflow-wrap:anywhere; }
        .admin-ad-review-actions { display:flex; gap:8px; flex-wrap:wrap; }
        .admin-ad-readiness .input, .admin-ad-readiness .button { min-height:48px; }
        .admin-ad-readiness .panel { min-width:0; overflow-wrap:anywhere; }
      `}</style>
      {/* Pagination */}
      {pages > 1 && (
        <div style={{ display: 'flex', gap: 8, marginTop: 16, alignItems: 'center' }}>
          {page > 1 && <button className="button small secondary" onClick={() => navigate({ page: String(page - 1) })}>← Prev</button>}
          <span className="meta">Page {page} of {pages} · {total} total</span>
          {page < pages && <button className="button small secondary" onClick={() => navigate({ page: String(page + 1) })}>Next →</button>}
        </div>
      )}
    </div>
  );
}
