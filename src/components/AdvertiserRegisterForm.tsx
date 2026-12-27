'use client';

import Link from 'next/link';
import { useState } from 'react';
import type { FormEvent } from 'react';
import { postJson } from '@/lib/api-client';
import { getErrorMessage } from '@/components/AuthShared';
import { useI18n } from '@/components/I18nProvider';

export function AdvertiserRegisterForm() {
  const { t } = useI18n();
  const CATEGORIES: { id: string; label: string }[] = [
    { id: 'LABEL', label: t('advertiserRegisterForm.categoryLabel', 'Record label') },
    { id: 'VENUE_PROMOTER', label: t('advertiserRegisterForm.categoryVenuePromoter', 'Venue/promoter') },
    { id: 'GEAR', label: t('advertiserRegisterForm.categoryGear', 'Gear & instruments') },
    { id: 'TICKETING', label: t('advertiserRegisterForm.categoryTicketing', 'Ticketing') },
    { id: 'MERCH', label: t('advertiserRegisterForm.categoryMerch', 'Merch') },
    { id: 'TOUR', label: t('advertiserRegisterForm.categoryTour', 'Tour support') },
  ];
  const [email, setEmail] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [contactName, setContactName] = useState('');
  const [website, setWebsite] = useState('');
  const [category, setCategory] = useState<string | null>(null);
  const [pitch, setPitch] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [sent, setSent] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      await postJson('/api/advertise/register', {
        email: email.trim(),
        companyName: companyName.trim(),
        contactName: contactName.trim() || undefined,
        website: website.trim() || undefined,
        category: category ?? undefined,
        pitch: pitch.trim() || undefined,
      });
      setSent(true);
    } catch (err) {
      setError(getErrorMessage(err, t('advertiserRegisterForm.genericError', 'Something went wrong. Please try again.')));
    } finally {
      setSubmitting(false);
    }
  }

  if (sent) {
    return (
      <div className="aar-page">
        <div className="aar-card aar-done">
          <div className="aar-check">✓</div>
          <h1 className="aar-title">{t('advertiserRegisterForm.checkInboxTitle', 'Check your inbox.')}</h1>
          <p className="aar-sub">
            {t('advertiserRegisterForm.checkInboxSubPrefix', 'If your new registration could be completed, a sign-in link was requested for')} <b>{email.trim()}</b>. {t('advertiserRegisterForm.checkInboxSubSuffix', 'Open the link if it arrives. If it does not arrive or you already have an account, sign in to request a new link. You do not need to register again.')}
          </p>
          <Link className="aar-btn" href="/login?callbackUrl=/app/me/advertising">{t('advertiserRegisterForm.signIn', 'Sign in')}</Link>
          <Link className="aar-link" href="/advertise">{t('advertiserRegisterForm.backToAdvertise', '← Back to Advertise')}</Link>
        </div>
        <style>{styles}</style>
      </div>
    );
  }

  return (
    <div className="aar-page">
      <form className="aar-card" onSubmit={submit}>
        <div className="aar-eyebrow">{t('advertiserRegisterForm.eyebrow', '3rd-Party Advertiser Account')}</div>
        <h1 className="aar-title">{t('advertiserRegisterForm.title', 'Manage your ad campaigns.')}</h1>
        <p className="aar-sub">
          {t('advertiserRegisterForm.sub', 'For music stores, merch printers, live-production companies, and other music-adjacent businesses — no artist or venue account required, and no public profile page.')}
        </p>

        <div className="aar-notice">
          <div className="aar-notice-label">{t('advertiserRegisterForm.noticeLabel', 'Music-industry only')}</div>
          <p className="aar-notice-body">
            {t('advertiserRegisterForm.noticeBody', 'iHYPE only accepts advertisers in music, live events, or related creator services — labels, venues, gear, ticketing, merch, tour support. Everything else is rejected at screening.')}
          </p>
        </div>

        <label className="aar-label" htmlFor="companyName">{t('advertiserRegisterForm.companyNameLabel', 'Company name')}</label>
        <input
          className="aar-input"
          id="companyName"
          onChange={(e) => setCompanyName(e.target.value)}
          placeholder={t('advertiserRegisterForm.companyNamePlaceholder', 'NorthBeat Pedals')}
          required
          value={companyName}
        />

        <label className="aar-label" htmlFor="email">{t('advertiserRegisterForm.emailLabel', 'Email')}</label>
        <input
          className="aar-input"
          id="email"
          onChange={(e) => setEmail(e.target.value)}
          placeholder={t('advertiserRegisterForm.emailPlaceholder', 'you@yourcompany.com')}
          required
          type="email"
          value={email}
        />

        <label className="aar-label" htmlFor="contactName">{t('advertiserRegisterForm.contactNameLabel', 'Contact name (optional)')}</label>
        <input
          className="aar-input"
          id="contactName"
          onChange={(e) => setContactName(e.target.value)}
          placeholder={t('advertiserRegisterForm.contactNamePlaceholder', 'Jamie Lee')}
          value={contactName}
        />

        <label className="aar-label" htmlFor="website">{t('advertiserRegisterForm.websiteLabel', 'Website (optional)')}</label>
        <input
          className="aar-input"
          id="website"
          onChange={(e) => setWebsite(e.target.value)}
          placeholder={t('advertiserRegisterForm.websitePlaceholder', 'https://yourcompany.com')}
          type="url"
          value={website}
        />

        <label className="aar-label" htmlFor="category">{t('advertiserRegisterForm.categoryFieldLabel', 'Category (optional)')}</label>
        <div className="aar-cat-row" id="category">
          {CATEGORIES.map((c) => (
            <button
              aria-pressed={c.id === category}
              className={c.id === category ? 'aar-cat active' : 'aar-cat'}
              key={c.id}
              onClick={() => setCategory((cur) => (cur === c.id ? null : c.id))}
              type="button"
            >
              {c.label}
            </button>
          ))}
        </div>

        <label className="aar-label" htmlFor="pitch">{t('advertiserRegisterForm.pitchLabel', 'Tell us about your business (optional)')}</label>
        <textarea
          className="aar-input aar-textarea"
          id="pitch"
          onChange={(e) => setPitch(e.target.value)}
          placeholder={t('advertiserRegisterForm.pitchPlaceholder', 'What do you sell, and to whom?')}
          rows={3}
          value={pitch}
        />

        {error && <p className="aar-error" role="alert">{error}</p>}

        <button className="aar-btn" disabled={submitting} type="submit">
          {submitting ? t('advertiserRegisterForm.creating', 'Creating account…') : t('advertiserRegisterForm.submit', 'Create advertiser account →')}
        </button>

        <p className="aar-fineprint">
          {t('advertiserRegisterForm.fineprint', "We'll email you a sign-in link — no password to set. Already have an advertiser account?")}{' '}
          <Link href="/login?callbackUrl=/app/me/advertising">{t('advertiserRegisterForm.signIn', 'Sign in')}</Link>.
        </p>
      </form>
      <style>{styles}</style>
    </div>
  );
}

const styles = `
  .aar-page { max-width: 460px; margin: 0 auto; padding: 60px 20px 80px; }
  .aar-card { display: flex; flex-direction: column; }
  .aar-eyebrow { font-family: var(--font-mono); font-size: 0.6875rem; letter-spacing: .14em; text-transform: uppercase; color: var(--accent-text); margin-bottom: 10px; }
  .aar-title { font-family: var(--font-display); font-size: 1.75rem; font-weight: 800; letter-spacing: -.03em; margin: 0 0 12px; color: var(--ink); }
  .aar-sub { font-size: 0.9375rem; color: var(--ink-a65); line-height: 1.6; margin: 0 0 28px; }
  .aar-label { font-family: var(--font-mono); font-size: 0.9375rem; letter-spacing: .08em; text-transform: uppercase; color: var(--ink-a65); margin: 14px 0 6px; }
  .aar-label:first-of-type { margin-top: 0; }
  .aar-input { width: 100%; font-size: 0.9375rem; color: var(--ink); background: var(--bg2); border: 1px solid var(--line); border-radius: var(--radius-md); padding: 12px 14px; outline: none; font-family: inherit; box-sizing: border-box; }
  .aar-input:focus { border-color: var(--accent); }
  .aar-textarea { resize: vertical; }
  .aar-notice { border: 1px solid rgba(var(--role-advertiser-rgb),.25); background: rgba(var(--role-advertiser-rgb),.06); border-radius: var(--radius-md); padding: 12px 14px; margin-bottom: 24px; }
  .aar-notice-label { font-family: var(--font-mono); font-size: 0.9375rem; letter-spacing: .08em; text-transform: uppercase; color: var(--role-advertiser-text); margin-bottom: 4px; }
  .aar-notice-body { font-size: 0.9375rem; color: var(--ink-a65); line-height: 1.6; margin: 0; }
  .aar-cat-row { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 6px; }
  .aar-cat { padding: 7px 13px; border-radius: var(--radius-pill); font-size: 0.9375rem; cursor: pointer; border: 1px solid var(--line); background: transparent; color: var(--ink-a65); font-family: inherit; }
  .aar-cat.active { border-color: var(--role-advertiser); background: rgba(var(--role-advertiser-rgb),.13); color: var(--role-advertiser-text); }
  .aar-error { color: var(--accent-text); font-size: 0.9375rem; margin: 14px 0 0; }
  .aar-btn { margin-top: 26px; font-family: var(--font-mono); font-size: 0.9375rem; text-transform: uppercase; letter-spacing: .06em; padding: 13px 20px; border-radius: var(--radius-pill); border: none; background: var(--accent); color: var(--ink-on-accent); cursor: pointer; }
  .aar-btn:disabled { opacity: .6; cursor: default; }
  .aar-fineprint { font-size: 0.9375rem; color: var(--ink-a65); line-height: 1.6; margin-top: 16px; }
  .aar-fineprint a { color: var(--ink-a70); text-decoration: underline; }
  .aar-done { text-align: center; }
  .aar-check { width: 56px; height: 56px; border-radius: 16px; display: flex; align-items: center; justify-content: center; margin: 0 auto 16px; background: rgba(var(--role-venue-rgb),.12); border: 2px solid var(--role-venue); color: var(--role-venue); font-size: 1.5rem; }
  .aar-link { display: inline-block; margin-top: 20px; font-size: 0.9375rem; color: var(--ink-a70); text-decoration: underline; }
`;
