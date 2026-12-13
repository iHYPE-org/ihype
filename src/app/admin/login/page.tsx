'use client';

import { useState } from 'react';
import { startAuthentication } from '@simplewebauthn/browser';
import { useI18n } from '@/components/I18nProvider';

export default function AdminLoginPage() {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function signIn() {
    setBusy(true);
    setFailed(false);
    try {
      const options = await fetch('/api/admin/login', { cache: 'no-store' });
      if (!options.ok) throw new Error('Could not start staff sign-in');
      const assertion = await startAuthentication({ optionsJSON: await options.json() });
      const verified = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(assertion),
      });
      if (!verified.ok) throw new Error('Staff sign-in denied');
      window.location.assign('/admin');
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="authcard-page">
      <div className="authcard-wrap">
        <h1 className="authcard-title">{t('adminLogin.title', 'Staff sign-in')}</h1>
        <button type="button" className="authcard-btn-primary" disabled={busy} onClick={signIn}>
          {t('adminLogin.passkey', 'Sign in with staff passkey')}
        </button>
        {failed && <p className="authcard-status authcard-status-error" role="alert">{t('adminLogin.failed', 'Staff sign-in failed. Try your registered staff passkey again.')}</p>}
      </div>
    </section>
  );
}
