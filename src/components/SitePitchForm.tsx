'use client';

import { useState } from 'react';
import { useI18n } from '@/components/I18nProvider';

/** Sends a visitor-written proposal to the existing booking inbox. */
export function SitePitchForm({ profileId }: { profileId: string }) {
  const { t } = useI18n();
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState('');
  const [sent, setSent] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !message.trim()) return;
    setPending(true);
    setResult('');
    try {
      const response = await fetch('/api/booking-requests', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ toProfileId: profileId, message: message.trim() }),
      });
      if (response.ok) {
        setSent(true);
        setMessage('');
        setResult(t('sitePitch.sent', 'Your proposal was sent to the venue.'));
      } else if (response.status === 409) {
        setResult(t('sitePitch.alreadyPending', 'You already have a pending request to this venue.'));
      } else {
        setResult(t('sitePitch.failed', 'Your proposal could not be sent. Please try again.'));
      }
    } catch {
      setResult(t('sitePitch.networkError', 'Your proposal could not be sent. Check your connection and try again.'));
    } finally {
      setPending(false);
    }
  }

  return <form className="ih-site-pitch" onSubmit={submit}>
    {!sent && <>
      <label htmlFor="site-pitch-message">{t('sitePitch.label', 'Your show proposal')}</label>
      <textarea id="site-pitch-message" value={message} onChange={event => setMessage(event.target.value)}
        required maxLength={1000} rows={6} disabled={pending} />
      <button className="ih-site-button" type="submit" disabled={pending || !message.trim()}>{pending ? t('sitePitch.sending', 'Sending…') : t('sitePitch.send', 'Send proposal')}</button>
    </>}
    {result && <p role="status">{result}</p>}
  </form>;
}
