'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useI18n } from '@/components/I18nProvider';
import { communityQuarter, canAggregateSuggestion } from '@/lib/community-quarter';

type Suggestion = { id: string; title: string; description: string; createdAt: string };

export function QuarterlyFeedbackReview({ suggestions }: { suggestions: Suggestion[] }) {
  const { t } = useI18n();
  const router = useRouter();
  const [ids, setIds] = useState<string[]>([]);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const now = new Date();
  const quarter = communityQuarter(now);
  const sorted = [...suggestions].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    try {
      const res = await fetch('/api/admin/feedback/aggregate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceIds: ids, title, description }),
      });
      if (!res.ok) throw new Error('publish');
      setIds([]); setTitle(''); setDescription('');
      setMessage(t('quarterlyReview.published', 'Reviewed quarterly ballot option published.'));
      router.refresh();
    } catch {
      setMessage(t('quarterlyReview.error', 'Could not publish. Refresh and review the suggestions again.'));
    } finally { setBusy(false); }
  }
  return <section className="panel" style={{ marginBottom: 16 }}>
    <h2>{t('quarterlyReview.title', 'Quarterly suggestion review')} · {quarter.label}</h2>
    <p>{t('quarterlyReview.help', 'Review every private suggestion. Group related suggestions from completed quarters and write a neutral summary without personal details. Publish each reviewed theme for this quarter’s vote. Current-quarter suggestions stay private until next quarter.')}</p>
    <form onSubmit={submit} style={{ display: 'grid', gap: 12 }}>
      {sorted.map(suggestion => <label key={suggestion.id} style={{ display: 'flex', gap: 12, alignItems: 'start', overflowWrap: 'anywhere' }}>
        <input type="checkbox" disabled={busy || !canAggregateSuggestion(new Date(suggestion.createdAt), now)} checked={ids.includes(suggestion.id)}
          onChange={e => setIds(prev => e.target.checked ? [...prev, suggestion.id] : prev.filter(id => id !== suggestion.id))} />
        <span><strong>{suggestion.title}</strong><br />{suggestion.description}<br />{communityQuarter(new Date(suggestion.createdAt)).label}</span>
      </label>)}
      {!sorted.length && <p>{t('quarterlyReview.empty', 'No private suggestions awaiting review.')}</p>}
      <label>{t('quarterlyReview.summaryTitle', 'Reviewed ballot title')}<input className="input" required minLength={4} maxLength={140} value={title} onChange={e => setTitle(e.target.value)} /></label>
      <label>{t('quarterlyReview.summaryBody', 'Reviewed public summary')}<textarea className="input" required minLength={12} maxLength={2000} value={description} onChange={e => setDescription(e.target.value)} /></label>
      <button className="ihype-btn-primary" type="submit" disabled={busy || !ids.length || ids.length > 100}>{t('quarterlyReview.publish', 'Publish reviewed ballot option')}</button>
      {message && <p role="status">{message}</p>}
    </form>
  </section>;
}
