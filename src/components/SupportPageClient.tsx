'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { SupportForm } from '@/components/SupportForm';
import { SupportPrivacyPanel } from '@/components/SupportPrivacyPanel';
import { BugReportPanel } from '@/components/BugReportPanel';
import { useI18n } from '@/components/I18nProvider';

const quickCardStyle: React.CSSProperties = {
  border: '1px solid var(--line)', borderRadius: 10, padding: '18px 20px',
  background: 'var(--bg-2)', textDecoration: 'none', color: 'inherit', cursor: 'pointer',
};

export function SupportPageClient({ feedbackModule }: { feedbackModule?: string }) {
  const { t } = useI18n();
  const [formKey, setFormKey] = useState(0);
  const [initialType, setInitialType] = useState(feedbackModule ? 'general' : '');
  const [initialSubject, setInitialSubject] = useState(feedbackModule ? `Feedback · ${feedbackModule}` : '');
  const formRef = useRef<HTMLDivElement>(null);

  function reportProblem() {
    setInitialType('privacy');
    setInitialSubject(t('supportPageClient.privacyConcernSubject', 'Privacy concern'));
    setFormKey((k) => k + 1);
    formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  return (
    <>
      {/* Unclassed: the inline style below IS the eyebrow treatment, and the
          `eyebrow` class beside it was answered by no stylesheet. */}
      <p style={{ fontFamily: 'var(--font-mono)', fontSize: '0.6875rem', textTransform: 'uppercase', letterSpacing: '.14em', color: 'var(--ink-a65)', margin: '0 0 14px' }}>
        {t('supportPageClient.commonTopics', 'Common Topics')}
      </p>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px,1fr))', gap: 14, marginBottom: 40 }}>
        <Link href="/app/tickets" style={quickCardStyle}>
          <div style={{ fontSize: '1.5rem', marginBottom: 8 }} aria-hidden="true">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M3 12a2 2 0 0 1 2-2 2 2 0 0 0 2-2V6a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v2a2 2 0 0 0 2 2 2 2 0 0 1 0 4 2 2 0 0 0-2 2v2a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2v-2a2 2 0 0 0-2-2 2 2 0 0 1-2-2Z" /><path d="M13 6v12" strokeDasharray="2 2" /></svg>
          </div>
          <div style={{ fontSize: '0.9375rem', fontFamily: 'var(--font-display)', fontWeight: 800, marginBottom: 4 }}>{t('supportPageClient.myTickets', 'My Tickets')}</div>
          <div style={{ fontSize: '0.9375rem', color: 'var(--ink-a65)' }}>{t('supportPageClient.myTicketsDescription', 'Transfer, share, or get a QR code')}</div>
        </Link>
        <SupportPrivacyPanel onReportProblem={reportProblem} />
        <Link href="/verify" style={quickCardStyle}>
          <div style={{ fontSize: '1.5rem', marginBottom: 8 }} aria-hidden="true">✓</div>
          <div style={{ fontSize: '0.9375rem', fontFamily: 'var(--font-display)', fontWeight: 800, marginBottom: 4 }}>{t('supportPageClient.verification', 'Verification')}</div>
          <div style={{ fontSize: '0.9375rem', color: 'var(--ink-a65)' }}>{t('supportPageClient.verificationDescription', 'Artist/venue verification status')}</div>
        </Link>
        <Link href="/app/me/payouts" style={quickCardStyle}>
          <div style={{ fontSize: '1.5rem', marginBottom: 8 }} aria-hidden="true">◈</div>
          <div style={{ fontSize: '0.9375rem', fontFamily: 'var(--font-display)', fontWeight: 800, marginBottom: 4 }}>{t('supportPageClient.payouts', 'Payouts')}</div>
          <div style={{ fontSize: '0.9375rem', color: 'var(--ink-a65)' }}>{t('supportPageClient.payoutsDescription', 'Settlement, earnings, referrals')}</div>
        </Link>
        <BugReportPanel />
      </div>

      <div
        ref={formRef}
        style={{ border: '1px solid var(--line)', borderRadius: 12, padding: 32, background: 'var(--bg-2)' }}
      >
        <h2 style={{ fontFamily: 'var(--font-display)', fontSize: '1.25rem', fontWeight: 800, marginBottom: 24 }}>{t('supportPageClient.sendMessage', 'Send a Message')}</h2>
        {feedbackModule && <p style={{ color: 'var(--ink-a65)', fontSize: '0.9375rem', margin: '-12px 0 18px' }}>{t('supportPageClient.reportNotice', 'This report will include the current module, screen size, and online status. It never includes your location or listening history.')}</p>}
        <SupportForm feedbackModule={feedbackModule} key={formKey} initialType={initialType} initialSubject={initialSubject} />
      </div>
    </>
  );
}
