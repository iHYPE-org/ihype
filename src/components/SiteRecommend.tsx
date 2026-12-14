'use client';

import { useEffect, useState } from 'react';
import { useI18n } from '@/components/I18nProvider';

type Match = { type: 'artist' | 'venue'; id: string; name: string; subtitle?: string };

export function SiteRecommend({ profileId, kind }: { profileId: string; kind: 'artist' | 'venue' }) {
  const { t } = useI18n();
  const other = kind === 'artist' ? 'venue' : 'artist';
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<Match[]>([]);
  const [selected, setSelected] = useState('');
  const [searching, setSearching] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    const term = query.trim();
    if (term.length < 2) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q: term, type: other, limit: '8' });
        const response = await fetch(`/api/search?${params}`, { signal: controller.signal });
        if (!response.ok) throw new Error('Search unavailable');
        const data: { results?: Match[] } = await response.json();
        if (!controller.signal.aborted) setMatches((data.results ?? []).filter(result => result.type === other));
      } catch {
        if (!controller.signal.aborted) setMessage(t('siteRecommend.searchUnavailable', 'Search is unavailable. Try again.'));
      } finally {
        if (!controller.signal.aborted) setSearching(false);
      }
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [other, query, t]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || pending) return;
    setPending(true);
    setMessage('');
    try {
      const response = await fetch('/api/venue-requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requesterType: 'LISTENER',
          recommendationOnly: true,
          artistProfileId: kind === 'artist' ? profileId : selected,
          venueProfileId: kind === 'venue' ? profileId : selected,
        }),
      });
      const result: { error?: string } = await response.json();
      if (!response.ok) throw new Error(result.error || t('siteRecommend.failed', 'Could not send the recommendation.'));
      setSelected('');
      setMessage(t('siteRecommend.sent', 'Recommendation sent.'));
    } catch (error) {
      setMessage(error instanceof Error && error.message ? error.message : t('siteRecommend.failed', 'Could not send the recommendation.'));
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="ih-site-recommend" onSubmit={submit}>
      <label>
        {other === 'venue' ? t('siteRecommend.findVenue', 'Find a venue') : t('siteRecommend.findArtist', 'Find an artist')}
        <input type="search" value={query} maxLength={120} disabled={pending} onChange={event => {
          setQuery(event.target.value);
          setSelected('');
          setMatches([]);
          setMessage('');
          setSearching(event.target.value.trim().length >= 2);
        }} />
      </label>
      {matches.length > 0 && (
        <label>
          {t('siteRecommend.selectMatch', 'Pick a match')}
          <select value={selected} disabled={pending} onChange={event => setSelected(event.target.value)}>
            <option value="">{t('siteRecommend.choose', 'Choose…')}</option>
            {matches.map(match => <option key={match.id} value={match.id}>{[match.name, match.subtitle].filter(Boolean).join(' · ')}</option>)}
          </select>
        </label>
      )}
      {query.trim().length >= 2 && !searching && !matches.length && !message && (
        <p role="status">{t('siteRecommend.noMatches', 'No matches found.')}</p>
      )}
      <button className="ih-site-button" type="submit" disabled={!selected || pending}>
        {pending ? t('siteRecommend.sending', 'Sending…') : t('siteRecommend.send', 'Send recommendation')}
      </button>
      {message && <p role="status">{message}</p>}
    </form>
  );
}
