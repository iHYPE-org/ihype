'use client';

import { useEffect, useRef, useState } from 'react';
import { useI18n } from '@/components/I18nProvider';
import { canUsePublicSharePath, sharePublicLink } from '@/lib/public-share';
import './public-share-button.css';

/** Visitor-facing sharing is deliberately distinct from the optional
 * promoter/referral tools. Only published public targets reach this control. */
export function PublicShareButton({ path, title, actionLabel, copyLabel }: { path: string | null; title: string; actionLabel?: string; copyLabel?: string }) {
  const { t } = useI18n();
  const [feedback, setFeedback] = useState<{ path: string; kind: 'shared' | 'copied' | 'copy'; url?: string } | null>(null);
  const timeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyField = useRef<HTMLInputElement>(null);
  useEffect(() => { if (feedback?.path === path && feedback.kind === 'copy') copyField.current?.focus(); }, [feedback, path]);
  useEffect(() => {
    return () => { if (timeout.current) clearTimeout(timeout.current); };
  }, []);
  if (!canUsePublicSharePath(path)) return null;
  const label = actionLabel ?? t('shareButton.defaultLabel', 'Share');
  const copyPrompt = copyLabel ?? t('shareButton.copyLinkPrompt', 'Copy this link');
  const visible = feedback?.path === path ? feedback : null;
  const done = visible?.kind === 'shared' || visible?.kind === 'copied';

  async function onShare() {
    if (!path) return;
    setFeedback(null);
    const result = await sharePublicLink(path, title, window.location.origin, navigator);
    if (result.state === 'copy') setFeedback({ path, kind: 'copy', url: result.url });
    if (result.state === 'shared' || result.state === 'copied') {
      setFeedback({ path, kind: result.state });
      if (timeout.current) clearTimeout(timeout.current);
      timeout.current = setTimeout(() => setFeedback(null), 1800);
    }
  }
  return (
    <span className="public-share-control">
      <button className="public-share-button" type="button" aria-label={label} title={label} onClick={() => void onShare()}>
        {done ? <span aria-hidden="true">✓</span> : (
          <svg width="19" height="19" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 16V3m-5 5 5-5 5 5M6 11H4v10h16V11h-2" />
          </svg>
        )}
      </button>
      {done && <span className="sr-only" role="status">{visible?.kind === 'copied' ? t('siteBuilder.linkCopied', 'Website link copied.') : t('shareButton.sharedLabel', 'Shared')}</span>}
      {visible?.kind === 'copy' && <>
        <span className="sr-only" role="status">{copyPrompt}</span>
        <input ref={copyField} className="public-share-copy" aria-label={copyPrompt} readOnly value={visible.url} onFocus={event => event.currentTarget.select()} />
      </>}
    </span>
  );
}
