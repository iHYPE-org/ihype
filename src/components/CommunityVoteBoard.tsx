'use client';

import { formatDate } from '@/lib/format-locale';
import { useEffect, useState } from 'react';
import { useI18n } from '@/components/I18nProvider';
import Link from 'next/link';

type FeatureRequest = {
  id: string;
  title: string;
  description: string;
  votes: number;
  status: string;
  createdAt: string;
  votingClosesAt: string | null;
  quorumRequired: number;
  quorumMet: boolean;
  hasVoted: boolean;
  votingOpen: boolean;
  securityException: boolean;
  securityExceptionNote: string | null;
};

const rowStyle: React.CSSProperties = {
  display: 'flex', gap: 14, alignItems: 'flex-start',
  padding: '16px 0', borderBottom: '1px solid var(--line)',
};

const inputStyle: React.CSSProperties = {
  width: '100%', fontFamily: 'var(--font-body, Work Sans, sans-serif)', fontSize: '0.9375rem',
  color: 'var(--ink)', background: 'var(--bg-3)', border: '1px solid var(--line-2)',
  borderRadius: 9, padding: '11px 13px', outline: 'none',
};

const STATUS_COLOR: Record<string, string> = {
  planned: 'var(--role-venue)',
  in_progress: 'var(--role-fan)',
  shipped: 'var(--role-venue)',
  declined: 'var(--ink-a40)',
};

/**
 * The real, counted vote-and-suggest mechanism behind Community's "you get a
 * vote" charter promise — moved here from the standalone (and old-themed)
 * /feedback page so Community itself is the actual conduit, not just a link
 * out to one. Backed by the same GET/POST /api/feedback (FeatureRequest
 * model) that page always used.
 */
export function CommunityVoteBoard() {
  const { locale, t } = useI18n();
  const [requests, setRequests] = useState<FeatureRequest[]>([]);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(true);
  /* A failed board read is not an empty board. "No feature requests yet — be
     the first to suggest one" is a claim about the community, and it is not
     made over a fetch that never landed (DESIGN_SYNC row 450). */
  const [loadFailed, setLoadFailed] = useState(false);
  const [eligible, setEligible] = useState(false);
  const [canSuggest, setCanSuggest] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [pendingVote, setPendingVote] = useState<string | null>(null);
  const [activePage, setActivePage] = useState(1);
  const [historyPage, setHistoryPage] = useState(1);
  const [hasMoreActive, setHasMoreActive] = useState(false);
  const [hasMoreHistory, setHasMoreHistory] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    fetch('/api/feedback')
      .then((r) => {
        if (!r.ok) throw new Error(`feedback ${r.status}`);
        return r.json();
      })
      .then((d) => {
        setRequests(d.requests ?? []);
        setHasMoreActive(Boolean(d.hasMoreActive));
        setHasMoreHistory(Boolean(d.hasMoreHistory));
        setEligible(Boolean(d.eligible));
        setCanSuggest(Boolean(d.canSuggest));
        setLoadFailed(false);
      })
      .catch(() => setLoadFailed(true))
      .finally(() => setLoading(false));
  }, []);

  async function more(kind: 'active' | 'history') {
    setLoadingMore(true);
    setMessage('');
    try {
      const next = (kind === 'active' ? activePage : historyPage) + 1;
      const res = await fetch('/api/feedback?' + (kind === 'active' ? 'activePage=' : 'historyPage=') + next);
      if (!res.ok) throw new Error('feedback');
      const data = await res.json();
      const entries: FeatureRequest[] = (data.requests ?? []).filter((row: FeatureRequest) => row.votingOpen === (kind === 'active'));
      setRequests(prev => {
        const unique = new Map([...prev, ...entries].map(row => [row.id, row]));
        return [...unique.values()].sort((a, b) => Number(b.votingOpen) - Number(a.votingOpen));
      });
      if (kind === 'active') {
        setActivePage(next); setHasMoreActive(Boolean(data.hasMoreActive));
      } else {
        setHistoryPage(next); setHasMoreHistory(Boolean(data.hasMoreHistory));
      }
    } catch {
      setMessage(t('communityVoteBoard.unavailable', 'The board could not be loaded just now. Refresh to try again.'));
    } finally { setLoadingMore(false); }
  }

  async function vote(id: string) {
    setMessage('');
    setPendingVote(id);
    try {
      const res = await fetch('/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'vote', id }),
      });
      if (res.ok) {
        const data = await res.json();
        setRequests((prev) => prev.map((r) => (
          r.id === id
            ? { ...r, votes: data.votes, hasVoted: true, quorumMet: data.quorumMet }
            : r
        )));
      } else {
        const data = await res.json().catch(() => ({}));
        setMessage(data.error ?? t('communityVoteBoard.voteError', 'Could not register that vote.'));
      }
    } catch {
      setMessage(t('communityVoteBoard.voteError', 'Could not register that vote.'));
    } finally {
      setPendingVote(null);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setMessage('');
    setSubmitting(true);
    try {
      const res = await fetch('/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, description }),
      });
      if (res.ok) {
        setTitle('');
        setDescription('');
        setMessage(t('communityVoteBoard.submitSuccess', 'Submitted privately. Thank you for your recommendation.'));
      } else {
        setMessage(t('communityVoteBoard.submitError', 'Could not submit that idea.'));
      }
    } catch {
      setMessage(t('communityVoteBoard.submitError', 'Could not submit that idea.'));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div>
      <p style={{ fontSize: '0.9375rem', color: 'var(--ink-a65)', lineHeight: 1.55 }}>
        {t('communityVoteBoard.governanceNote', 'One fan account gets one vote per proposal. Results, quorum, voting windows, and any emergency security exception remain public. Security fixes may ship immediately when disclosure or delay would put people or the platform at risk.')}
      </p>
      <p style={{ fontSize: '0.9375rem', color: 'var(--ink-a65)', lineHeight: 1.55 }}>
        {t('communityVoteBoard.quarterlyNote', 'All suggestions are reviewed and aggregated into shared themes for a quarterly community vote. Your original submission is private; only the reviewed summaries are published. Please do not include personal or sensitive information.')}
      </p>
      {canSuggest ? <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 24 }}>
        <input
          style={inputStyle}
          aria-label={t('communityVoteBoard.titlePlaceholder', 'Short title for your idea')}
          placeholder={t('communityVoteBoard.titlePlaceholder', 'Short title for your idea')}
          required
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={140}
        />
        <textarea
          style={{ ...inputStyle, resize: 'vertical' }}
          aria-label={t('communityVoteBoard.descriptionPlaceholder', "Describe what you'd want built.")}
          placeholder={t('communityVoteBoard.descriptionPlaceholder', "Describe what you'd want built.")}
          required
          rows={3}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          maxLength={2000}
        />
        {message && <p role="status" style={{ fontSize: '0.9375rem', color: 'var(--accent-text)', margin: 0 }}>{message}</p>}
        <button className="ihype-btn-primary" type="submit" disabled={submitting} style={{ alignSelf: 'flex-start', padding: '11px 22px' }}>
          {t('communityVoteBoard.submitButton', 'Submit idea')}
        </button>
      </form> : (
        <p style={{ marginBottom: 24, fontSize: '0.9375rem', color: 'var(--ink-a65)' }}>
          <Link href="/login?callbackUrl=/app/me/info/community">{t('communityVoteBoard.signIn', 'Sign in')}</Link>{' '}
          {t('communityVoteBoard.signInSuffix', 'to send a suggestion. Fan accounts can vote.')}
        </p>
      )}

      {loading ? (
        <p style={{ fontSize: '0.9375rem', color: 'var(--ink-a65)' }}>{t('communityVoteBoard.loading', 'Loading…')}</p>
      ) : loadFailed ? (
        <p role="status" style={{ fontSize: '0.9375rem', color: 'var(--ink-a65)' }}>{t('communityVoteBoard.unavailable', 'The board could not be loaded just now. Refresh to try again.')}</p>
      ) : requests.length === 0 ? (
        <p style={{ fontSize: '0.9375rem', color: 'var(--ink-a65)' }}>{t('communityVoteBoard.emptyState', 'No reviewed ballot proposals yet. Send an idea for a future quarterly vote.')}</p>
      ) : (
        <div>
          {hasMoreActive && <button className="ihype-btn-ghost" type="button" disabled={loadingMore} onClick={() => more('active')}>{t('communityVoteBoard.moreBallots', 'More current ballot options')}</button>}
          {requests.map((fr) => (
            <div key={fr.id} style={rowStyle}>
              <button
                aria-label={fr.hasVoted ? `Voted for ${fr.title}` : `Vote for ${fr.title}`}
                disabled={!eligible || !fr.votingOpen || fr.hasVoted || pendingVote === fr.id}
                onClick={() => vote(fr.id)}
                type="button"
                style={{
                  display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
                  minWidth: 48, padding: '8px 6px', borderRadius: 9, flexShrink: 0,
                  border: '1px solid var(--hair-100)', background: 'var(--hair-40)',
                  color: fr.hasVoted ? 'var(--success)' : 'var(--ink)',
                  cursor: fr.hasVoted || !fr.votingOpen ? 'default' : 'pointer',
                  fontFamily: 'var(--font-mono)',
                  opacity: !eligible || !fr.votingOpen ? 0.55 : 1,
                }}
              >
                <span style={{ fontSize: '0.9375rem', lineHeight: 1 }}>{fr.hasVoted ? '✓' : '▲'}</span>
                <span style={{ fontSize: '0.9375rem', fontWeight: 700, marginTop: 4 }}>{fr.votes}</span>
              </button>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: '0.9375rem', fontWeight: 700, color: 'var(--ink)' }}>{fr.title}</div>
                <p style={{ fontSize: '0.9375rem', color: 'var(--ink-a65)', margin: '4px 0 0', lineHeight: 1.5 }}>{fr.description}</p>
                <p style={{ fontFamily: 'var(--font-mono)', fontSize: '0.9375rem', color: 'var(--ink-a65)', margin: '7px 0 0' }}>
                  {fr.quorumMet ? 'Quorum met' : `${fr.quorumRequired - fr.votes} more vote${fr.quorumRequired - fr.votes === 1 ? '' : 's'} for quorum`}
                  {fr.votingClosesAt ? ` · voting closes ${formatDate(locale, new Date(fr.votingClosesAt), { year: 'numeric', month: 'numeric', day: 'numeric' })}` : ''}
                </p>
                {fr.securityException && (
                  <p style={{ fontSize: '0.9375rem', color: 'var(--warning)', margin: '7px 0 0' }}>
                    Security exception: {fr.securityExceptionNote ?? 'Emergency protection applied; details will be published when safe.'}
                  </p>
                )}
              </div>
              {fr.status !== 'open' && (
                <span
                  style={{
                    flexShrink: 0, fontFamily: 'var(--font-mono)', fontSize: '0.9375rem', textTransform: 'uppercase',
                    letterSpacing: '.08em', padding: '4px 9px', borderRadius: 999,
                    border: `1px solid ${STATUS_COLOR[fr.status] ?? 'var(--line-2)'}`,
                    color: STATUS_COLOR[fr.status] ?? 'var(--ink-a65)',
                  }}
                >
                  {fr.status.replace(/_/g, ' ')}
                </span>
              )}
            </div>
          ))}
          {hasMoreHistory && <button className="ihype-btn-ghost" type="button" disabled={loadingMore} onClick={() => more('history')}>{t('communityVoteBoard.moreHistory', 'Older proposals')}</button>}
        </div>
      )}
    </div>
  );
}
