'use client';

import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useI18n } from '@/components/I18nProvider';

import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';
import { infoTabLabel } from '@/lib/i18n-enum-labels';
import { formatDate } from '@/lib/format-locale';
import { LEGAL_LAST_UPDATED, PRIVACY, TERMS } from '@/lib/legal-document';

type TabId = 'trust' | 'transparency' | 'terms' | 'charter' | 'dmca';

/* ONE legal tab (2026-09-25). The terms and the privacy policy are one
   agreement, written once in `src/lib/legal-document.ts` and rendered here and
   in the signed-in shell. `?tab=privacy` is still a live URL — it is in the
   signup consent copy, the cookie banner and sent email — so it resolves to
   this tab and scrolls to the privacy part. */
const TABS: { id: TabId; label: string }[] = [
  { id: 'trust', label: 'Trust & Safety' },
  { id: 'transparency', label: 'Transparency' },
  { id: 'terms', label: 'Terms and privacy' },
  { id: 'charter', label: 'The Charter' },
  { id: 'dmca', label: 'DMCA' },
];

/**
 * Trust & Safety and Transparency are server components with live Prisma
 * aggregates, so they are handed in as already-rendered slots rather than
 * imported here — a client component cannot query the database. Same shape
 * the /payouts hub uses for its panels.
 */
type InfoTabsProps = { trustPanel: ReactNode; transparencyPanel: ReactNode };

function InfoTabs({ trustPanel, transparencyPanel }: InfoTabsProps) {
  const searchParams = useSearchParams();
  const rawTab = searchParams.get('tab');
  const wantsPrivacy = rawTab === 'privacy';
  const paramTab = wantsPrivacy ? 'terms' : rawTab;
  const urlTab = TABS.find((tab) => tab.id === paramTab)?.id ?? 'trust';
  const [tab, setTab] = useState<TabId>(urlTab);
  const { t, locale } = useI18n();

  // Arriving at /info?tab=privacy from somewhere else on /info is a soft nav:
  // the route is unchanged, so React keeps this component mounted and the
  // useState initialiser above never runs again. Without this the tab silently
  // stays where it was — which is what the charter tab's own "Privacy Policy"
  // link did.
  useEffect(() => {
    setTab(urlTab);
  }, [paramTab, urlTab]);

  // Wait until the terms panel is visible on same-page navigation.
  useEffect(() => {
    if (wantsPrivacy && tab === 'terms') {
      document.getElementById('legal-privacy')?.scrollIntoView({ block: 'start' });
    }
  }, [wantsPrivacy, tab]);

  const activeIndex = TABS.findIndex((tb) => tb.id === tab);
  const tabLabel = (i: number) => infoTabLabel(t, TABS[i].label);

  // Roving focus, per the design system's ARIA-patterns card: a tablist is one
  // tab stop and the arrow keys move within it. Home/End jump to the ends.
  const onTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    const delta = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    let next = -1;
    if (delta !== 0) next = (activeIndex + delta + TABS.length) % TABS.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = TABS.length - 1;
    if (next < 0) return;
    event.preventDefault();
    setTab(TABS[next].id);
    document.getElementById(`legal-tab-${TABS[next].id}`)?.focus();
  };

  return (
    <div className="legal-wrap">
      {/* The selected tab names the document visually. Preserve a real page
          heading for assistive technology and native browser printing. */}
      <h1 className="legal-h1 sr-only">{tabLabel(activeIndex)}</h1>
      <div className="legal-seg" role="tablist" aria-label={t('fanFirstLanding.transparency', 'Transparency')}>
        {TABS.map((tb, i) => (
          <button
            key={tb.id}
            id={`legal-tab-${tb.id}`}
            role="tab"
            type="button"
            aria-selected={tab === tb.id}
            aria-controls={`legal-panel-${tb.id}`}
            tabIndex={tab === tb.id ? 0 : -1}
            className={`legal-seg-btn${tab === tb.id ? ' active' : ''}`}
            onClick={() => setTab(tb.id)}
            onKeyDown={onTabKeyDown}
          >
            {tabLabel(i)}
          </button>
        ))}
      </div>

      {/* The policies are translated into 12 locales and only one of them is
          the text that binds. Specified by `templates/legal/` (`lgTransNotice`)
          and rendered by nothing until now. */}
      {locale !== 'en' && tab !== 'terms' && (
        <div className="legal-trans-notice">
          <p>{t('infoPage.translationNotice', 'This translation is provided for convenience. The English version of these policies is the legally binding text.')}</p>
        </div>
      )}

      <div className={`legal-doc${tab === 'trust' ? ' active' : ''}`} role="tabpanel" id="legal-panel-trust" aria-labelledby="legal-tab-trust">
        {trustPanel}
      </div>

      <div className={`legal-doc${tab === 'transparency' ? ' active' : ''}`} role="tabpanel" id="legal-panel-transparency" aria-labelledby="legal-tab-transparency">
        {transparencyPanel}
      </div>

      <div className={`legal-doc legal-doc-prose${tab === 'terms' ? ' active' : ''}`} role="tabpanel" id="legal-panel-terms" aria-labelledby="legal-tab-terms">
        <p className="legal-updated">{t('mmmLegal.lastUpdatedLabel', 'Last updated')} {formatDate(locale, new Date(`${LEGAL_LAST_UPDATED}T12:00:00Z`), { dateStyle: 'long', timeZone: 'UTC' })}</p>
        {/* The clauses are English on every locale; the notice about that is
            the translated part. Same text and same reasoning as the signed-in
            copy's `LegalLanguageNotice`. */}
        {locale !== 'en' && (
          <div className="legal-trans-notice" role="note">
            <p>{t('legalLanguageNotice.body', 'This document is published in English, and the English text is the version that governs.')}</p>
            <p>{t('legalLanguageNotice.help', 'If you would like help understanding it in your language, write to')} <a href="mailto:admin@ihype.org">admin@ihype.org</a>.</p>
          </div>
        )}
        <h2 className="legal-part" id="legal-terms">{t('mmmLegal.partTerms', 'Terms of service')}</h2>
        {TERMS.map((clause, index) => (
          <section key={clause.heading}>
            <h3>{String(index + 1).padStart(2, '0')} · {clause.heading}</h3>
            <p>{clause.body}</p>
          </section>
        ))}
        <h2 className="legal-part" id="legal-privacy">{t('mmmLegal.partPrivacy', 'Privacy policy')}</h2>
        {PRIVACY.map((clause, index) => (
          <section key={clause.heading}>
            <h3>{String(TERMS.length + index + 1).padStart(2, '0')} · {clause.heading}</h3>
            <p>{clause.body}</p>
          </section>
        ))}
        <h2>{t('mmmLegal.contactAndRequests', 'Contact and requests')}</h2>
        <p><a href="mailto:admin@ihype.org">admin@ihype.org</a></p>
      </div>

      <div className={`legal-doc legal-doc-prose${tab === 'charter' ? ' active' : ''}`} role="tabpanel" id="legal-panel-charter" aria-labelledby="legal-tab-charter">
        <h2>{t('legalPage.charter.problemTitle', 'The problem we built this to fix')}</h2>
        <p>{t('legalPage.charter.problemBody', "We built iHYPE after living this problem as a band that went to New York City to try to make it. We had to pay to play, accept exposure-only gigs, find fans ourselves, find venues ourselves, and watch everyone take a piece. That system asks musicians to do every job except make music, while fans still struggle to discover them. iHYPE connects local discovery, genuine fan demand, booking, and ticket income so artists, venues, and DJs can spend less time fighting the system and more time building the scene.")}</p>
        <h2>{t('legalPage.charter.constraintTitle', 'The founding constraint')}</h2>
        <p>{t('legalPage.charter.constraintBody', "iHYPE was incorporated with a single non-negotiable structural commitment: the platform takes nothing from ticket sales. This commitment is embedded in the company's founding documents and cannot be amended by management, board resolution, investor pressure, or acquisition.")}</p>
        <h2>{t('legalPage.charter.splitTitle', 'The split')}</h2>
        <p className="legal-split-display">{t('legalPage.charter.splitDisplayAgreement', '0% iHYPE. The venue sells every ticket through its own Stripe account and pays each act the share both of them signed in a Show Revenue Split Agreement.')}</p>
        <div className="charter-callout">
          <p>{t('legalPage.charter.splitBodyConstraint', 'This is not a pricing strategy. It is a constraint. We built the business model around it, not the other way around.')}</p>
        </div>
        <h2>{t('charterPage.hypeLinksHead', 'HYPE Links and referrals')}</h2>
        {/* retired-claim-exempt: the charter DENYING the role and the pool, which is the
            one place the phrase belongs — the scanner cannot tell a claim
            from its refutation, and this sentence is why there is nothing
            else to find. */}
        <p>{t('charterPage.hypeLinksBody', 'A HYPE Link records who referred a sale, and earns no share of the ticket: there is no promoter pool. There is no promoter role and no promoter account either — sharing a link is something every account can do.')}</p>
        <p><Link href="/app/me/settings" className="charter-inline-link">{t('charterPage.hypeLinkSettingsLinkReferrals', 'See your HYPE link and the sales it has referred →')}</Link></p>
        <h2>{t('legalPage.charter.openTitle', 'Open by design')}</h2>
        <p>{t('legalPage.charter.openBody', 'Our code and our moderation heuristics are published for public audit. Nothing about how the split is calculated, how uploads are screened, or how the platform ranks anything is a secret — anyone can check that it does exactly what we say.')}</p>
        <h2>{t('legalPage.charter.dataTitle', 'Your data is never for sale')}</h2>
        <p>{t('legalPage.charter.dataBodyIntro', 'iHYPE does not aggregate user data for resale and never sells it to advertisers or anyone else — not now, not after an acquisition. This is a charter commitment, not a policy that can be quietly reversed. See our')} <Link href="/info?tab=privacy">{t('legalPage.charter.privacyPolicyLink', 'Privacy Policy')}</Link> {t('legalPage.charter.dataBodyOutro', 'for exactly what we collect and why.')}</p>
        <h2>{t('legalPage.charter.voteTitle', 'You get a vote')}</h2>
        <p>{t('legalPage.charter.voteBody', 'Fan users are treated as stakeholders, not just customers. Every proposed product feature change is put through a vote on the Community page, where every fan account gets a voice. The result becomes part of the public product record so platform direction cannot be quietly rewritten behind closed doors.')}</p>
        <p><Link href="/app/me/info/community" className="charter-inline-link">{t('legalPage.charter.communityVoteLink', 'See Community proposals and votes →')}</Link></p>
        <h2>{t('legalPage.charter.boardTitle', 'Independent annual oversight')}</h2>
        <p>{t('legalPage.charter.boardBody', 'A three-person corporate board, whose members are unrelated to the two founders, performs annual checks and balances over the organization. The board reviews governance, finances, compensation, compliance, and mission alignment. It retains the fiduciary responsibilities required of a nonprofit board; community feature votes govern product direction without replacing those legal duties.')}</p>
        <h2>{t('legalPage.charter.fundedTitle', 'Funded like radio, not like Big Tech')}</h2>
        <p>{t('legalPage.charter.fundedBody', 'iHYPE is funded entirely by advertising, the same way terrestrial radio has always worked — and those ads are restricted to music-related sources only, forever. No user-data resale funds this platform, and no other category of advertiser will ever be let in to change that.')}</p>
        <h2>{t('legalPage.charter.nonprofitTitle', 'A scene-run 501(c)(3)')}</h2>
        <p>{t('legalPage.charter.nonprofitBody', 'iHYPE is a certified 501(c)(3) philanthropic platform. It has no outside owners waiting for a return and no investor distribution hiding behind the mission. Revenue exists to keep the infrastructure working, compensate the small team fairly, and advance the local-music mission.')}</p>
        <h2>{t('legalPage.charter.revenueTitle', 'Where advertising revenue goes')}</h2>
        <ol>
          <li>{t('legalPage.charter.revenueInfrastructure', 'First: infrastructure and necessary operating vendors — hosting, storage, email, payments, security, monitoring, and the tools required to keep iHYPE reliable.')}</li>
          <li>{t('legalPage.charter.revenueCompensation', 'Second, only when sustainably affordable: fair, fully disclosed compensation for the two employees who operate the platform. iHYPE may never be large enough to become their only employment; the goal is eventually to let both founders focus on it full-time so its systems, privacy, and local-scene mission remain protected for the long term. The intended all-in ceiling is $100,000 per employee per year, including benefits, and actual compensation must still be reasonable for the work and the organization’s circumstances.')}</li>
          <li>{t('legalPage.charter.revenueMission', 'Then: remaining resources stay with the mission — improving the platform and strengthening local scenes. They are not distributed to founders, investors, or private owners.')}</li>
        </ol>
        <p>{t('legalPage.charter.compensationGovernance', 'The ceiling is not a target, entitlement, or promise of payment. Founder compensation will not be self-approved. It must be approved in advance by conflict-free members of the independent three-person board using appropriate comparable compensation data, documented at the time of approval, reviewed through the board’s annual checks and balances, and published through iHYPE’s transparency reporting.')}</p>
        {/* Only the part /charter said that this tab did not. Its full
            paragraph opened with the same sentence as fundedBody above, so
            folding it in verbatim would have printed that sentence twice. */}
        <p>{t('legalPage.charter.processingFeeBodyVenue', 'None of it touches ticket money. Tickets are sold by the venue through Stripe, the venue keeps every sale and pays each act the share both signed, and Stripe’s card fee (2.9% + $0.30 on a standard US card; more on AMEX and international cards) is the venue’s cost. The buyer pays the ticket price plus tax and nothing else.')}</p>
        <p><Link href="/advertise" className="charter-inline-link">{t('charterPage.advertisingLink', 'See how advertising works →')}</Link></p>
        <h2>{t('legalPage.charter.leanTitle', 'Why so few people run this')}</h2>
        <p>{t('legalPage.charter.leanBody', "iHYPE is run by two people, leaning on AI automation to keep operating costs at the absolute minimum. That's deliberate: a lean operation is a sustainable operation, and there's no boardroom of investors around to talk us into breaking any of the above.")}</p>
        <h2>{t('legalPage.charter.whyLockTitle', 'Why lock it in?')}</h2>
        <p>{t('legalPage.charter.whyLockBody', 'Because every platform that started with good intentions eventually faced a board meeting where fees made sense. We wanted to make that conversation impossible. The charter is the answer to "what if the company needs revenue?" — the answer is: find another way. Not this.')}</p>
        <h2>{t('legalPage.charter.lockedMeansTitle', 'What "locked in" means')}</h2>
        <p>{t('legalPage.charter.lockedMeansBodyNever', 'iHYPE will never take anything from ticket sales — no percentage, no fee, no cut of any ticket. That promise is a condition of incorporation: changing it would require dissolving the company and re-incorporating under a different structure. No board vote, no shareholder approval, no acquisition clause overrides it.')}</p>
        <h2>{t('charterPage.makesRealHead', 'What actually makes this real')}</h2>
        <p>{t('charterPage.makesRealBodyNet', 'A charter is just a promise on paper until a fan buys a ticket. Every dollar that hits this split exists because someone hyped an artist, showed up, and paid face value instead of going through a scalper. Artists write the songs, venues open the doors — but fans are the ones who make the split mean anything at all.')}</p>
        <p><Link href="/info?tab=transparency" className="charter-inline-link">{t('charterPage.transparencyLink', 'See it in the live numbers →')}</Link></p>
        <h2>{t('legalPage.terms.contactTitle', 'Contact')}</h2>
        <p>
          {t('charterPage.questionsPrefix', 'Questions about the charter:')} <a href="mailto:admin@ihype.org">admin@ihype.org</a><br />
          {t('charterPage.footerCompanyLine', 'iHYPE Inc. · Founded Portland, ME · 2026 ·')} <a href="https://ihype.org">ihype.org</a>
        </p>
      </div>

      <div className={`legal-doc legal-doc-prose${tab === 'dmca' ? ' active' : ''}`} role="tabpanel" id="legal-panel-dmca" aria-labelledby="legal-tab-dmca">
        <h2>{t('legalPage.dmca.title', 'DMCA & copyright takedown')}</h2>
        <p>{t('legalPage.dmca.intro', 'iHYPE is built for independent music, so rights handling is clear and serious. Do not upload songs, artwork, samples, or logos unless you own them or have permission to use them on iHYPE. Uploads are screened by AI on submission, and rights holders can report unauthorized media at any time.')}</p>
        <h2>{t('legalPage.dmca.howToFileTitle', 'How to file a takedown')}</h2>
        <p>{t('legalPage.dmca.howToFileBodyIntro', 'To report infringing content, email')} <a href="mailto:admin@ihype.org">admin@ihype.org</a> {t('legalPage.dmca.howToFileBodyOutro', 'with your contact details, the infringing URL (e.g.')} <em>ihype.org/tracks/…</em>{t('legalPage.dmca.howToFileBodyEnd', '), a description of your original work, and a good-faith statement that you are the rights holder or authorized to act for them. We acknowledge every valid request within 48 hours and remove confirmed infringing content within 5 business days.')}</p>
        <h2>{t('legalPage.dmca.counterNoticeTitle', 'Counter-notice & repeat infringers')}</h2>
        <p>{t('legalPage.dmca.counterNoticeBody', 'If your content was removed and you believe it was in error, you may submit a counter-notice to the same address. Accounts that repeatedly upload unauthorized content lose upload privileges and may be terminated. Knowingly false claims may carry legal liability.')}</p>
        <h2>{t('legalPage.dmca.contactTitle', 'Contact')}</h2>
        <p>{t('legalPage.dmca.contactBody', 'DMCA agent:')} <a href="mailto:admin@ihype.org">admin@ihype.org</a> · {t('legalPage.dmca.contactLocation', 'iHYPE Inc., Portland, ME')}</p>
      </div>

      <style>{`
        .legal-wrap { max-width: 820px; margin: 0 auto; padding: 16px 24px 4rem; }
        @media (max-width: 480px) {
          .legal-wrap { padding: 12px 12px 4rem; }
        }
        .legal-updated { font-size: 0.9375rem; color: var(--ink-2); line-height: 1.75; margin-bottom: 0; }
        /* Reads before any policy text, so it is not inside the reading
           measure below — a caveat about the whole page, not a section of one. */
        .legal-trans-notice { border: 1px solid var(--line); border-radius: var(--radius-card, 18px); background: rgba(var(--surface-tint-rgb),.04); padding: 14px 16px; margin-bottom: 2rem; }
        .legal-trans-notice p { font-size: 0.9375rem; color: var(--ink-2); line-height: 1.6; margin: 0; }
        /* A deliberate grid, not a large padded card. Terms spans the two
           mobile columns; all five targets stay readable and keyboard-operable. */
        .legal-seg { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 4px; width: 100%; padding: 0; margin: 0 0 16px; box-sizing: border-box; }
        .legal-seg-btn { min-width: 0; min-height: 48px; padding: 6px 8px; border: 1px solid var(--hair-100); border-radius: var(--radius-card, 18px); background: var(--bg); color: var(--ink-2); font-family: var(--f-d); font-weight: 650; font-size: 0.9375rem; cursor: pointer; transition: color .15s, background .15s, border-color .15s; white-space: normal; overflow-wrap: anywhere; line-height: 1.25; display: flex; align-items: center; justify-content: center; text-align: center; }
        @media (max-width: 640px) {
          .legal-seg { grid-template-columns: repeat(2, minmax(0, 1fr)); }
          #legal-tab-terms { grid-column: 1 / -1; }
        }
        .legal-seg-btn.active { background: rgba(var(--accent-rgb),.08); border-color: var(--accent-text); color: var(--accent-text); font-weight: 750; }
        @media (prefers-reduced-motion: reduce) { .legal-seg-btn { transition: none; } }
        html.a11y-reduce-motion .legal-seg-btn { transition: none; }
        /* /info nests the shared marketing panels. Remove the double hero
           padding/gap here only, not from the standalone public pages. */
        .legal-wrap .lp-wrap { padding: 0; gap: 24px; }
        .legal-wrap .lp-hero { padding: 0; gap: 8px; }
        .legal-wrap .lp-hero-h { font-size: clamp(1.75rem, 5vw, 2.6rem); margin: 0; line-height: 1.1; }
        .legal-wrap .lp-hero-sub { margin: 0; }
        .legal-wrap .lp-hype-eyebrow { margin: 0; }
        .legal-wrap .org-facts { margin: 0; }
        .legal-wrap .lp-stats { margin: 0; }
        .legal-wrap .transparency-report .lp-stats { gap: 8px; }
        .legal-wrap .transparency-report .lp-stat { padding: 12px; border: 1px solid var(--hair-100); border-radius: var(--radius-card, 18px); background: var(--bg-2); min-width: 0; }
        .legal-wrap .transparency-report .lp-stat-val { font-size: clamp(1.5rem, 5vw, 2.4rem); font-weight: 800; font-variant-numeric: tabular-nums; color: var(--ink); }
        .legal-wrap .transparency-report .lp-stat-label { font-size: 0.9375rem; line-height: 1.4; }
        .legal-wrap .transparency-report .lp-stat:first-child .lp-stat-val,
        .legal-wrap .transparency-report .lp-stat:last-child .lp-stat-val { color: var(--accent-text); }
        .legal-wrap .lp-hype-explainer { padding: 16px 0; }
        .legal-wrap .lp-footer-cta { padding: 16px 0; }
        .legal-doc { display: none; }
        .legal-doc.active { display: block; }
        /* A READING MEASURE, on the four documents that are prose.
           The .legal-wrap box is the template's 760px and stays that — it is
           the frame for the masthead and the tab strip. But 760 less 2rem of
           padding either side sets body text on a 696px line, and measured in
           Chromium against the real Work Sans face at .9rem that is a MEDIAN
           OF 99 CHARACTERS per line, against the ~66-80 prose is read at. The
           six longest documents on the site were the widest-set ones.
           35rem is 560px, measured at 79 characters — the top of that band,
           and as narrow as the column can go without looking thin inside a
           760px frame. rem rather than px so the measure still holds when
           Settings → Text size scales the root font.
           (a7aa5d5 set /community-rules, /ticket-policy and /copyright to the
           trust-policy template's 640px on the same .9rem body. Measured the
           same way that is 89 characters, not the ~72 that commit estimated —
           those three want the same narrowing, and are not this component.)
           Left-aligned inside the wrap rather than re-centred, so the eyebrow,
           heading, tab strip and body all share one left edge.
           Trust & Safety and Transparency are deliberately NOT in this class —
           they are stat grids and card rows from a different template, not
           prose, and a 560px box would collapse their three- and four-column
           layouts. */
        .legal-doc-prose { max-width: 35rem; }
        /* The two parts of the one legal text; the scroll margin keeps a ?tab=privacy
           landing clear of the sticky site header. */
        .legal-part { margin: 2rem 0 0.75rem; scroll-margin-top: 96px; }
        .legal-doc h2 { font-family: var(--f-d, 'Bricolage Grotesque', sans-serif); font-weight: 800; font-size: 1.15rem; letter-spacing: -.02em; margin: 2.5rem 0 .6rem; color: var(--ink); }
        .legal-doc h3 { font-weight: 700; font-size: 1rem; margin: 1.5rem 0 .4rem; color: var(--ink); }
        .legal-doc p { font-size: 0.9375rem; color: var(--ink-2); line-height: 1.75; margin-bottom: .85rem; }
        .legal-doc ol { color: var(--ink-2); font-size: 0.9375rem; line-height: 1.75; padding-left: 1.25rem; }
        .legal-doc li + li { margin-top: .65rem; }
        .legal-doc a { color: var(--accent-text); }
        /* ...but NOT the two buttons, which are anchor elements inside this
           same panel and were being repainted by the prose-link rule above: it
           scores (0,1,1) against .lp-btn-primary's (0,1,0) and wins.
           --accent-text is the accent used AS COPY and --ink-on-accent is ink
           ON a brand fill: inverses, never interchangeable, and painting the
           first onto the accent measures 2.37:1 against the 5.58:1 the right
           token gives. Caught by axe on /info, not by reading -- the button's
           own rule is correct, and nothing in it hints that a link rule three
           hundred lines away outranks it. The ghost button is the same cause
           without the contrast failure: it was rendering accent where the
           design calls for muted.

           NOTE: this whole CSS block lives in a TEMPLATE LITERAL, so a
           backtick in a comment here ends the string and the build fails with
           a JSX syntax error pointing at the comment rather than at the
           quote. Plain text only. */
        .legal-doc a.lp-btn-primary { color: var(--ink-on-accent); }
        .legal-doc a.lp-btn-ghost { color: var(--muted); }
        .legal-split-display { font-family: var(--f-d, 'Bricolage Grotesque', sans-serif) !important; font-weight: 800; font-size: 1.5rem; letter-spacing: -.03em; color: var(--ink) !important; line-height: 1.3; margin: 1rem 0 !important; }
        /* Carried over from the standalone /charter page's own style block
           when it was folded into this tab. (Never write the tag itself inside
           this template: React's server renderer escapes that sequence in
           style text and the client does not, so the page fails hydration —
           it did, from 2026-07-29 until 2026-09-24, DESIGN_SYNC row 513.) */
        /* A recessed meter in a brass rail, not three flat pills. This is the
           charter's signature number and the one graphic the whole product is
           an argument about; on a hi-fi console it is the VU meter. */
        /* --radius-card, not a literal 16px: it is the radius Design System 8
           added for exactly this shape, and rule 35 asks new work to use it. */
        .charter-callout { background: rgba(var(--accent-rgb),.06); border: 1px solid rgba(var(--accent-rgb),.15); border-radius: var(--radius-card, 18px); padding: 20px 24px; margin: 0 0 1rem; }
        .charter-callout p { margin: 0 !important; color: var(--ink) !important; font-family: var(--f-s, 'Instrument Serif', serif); font-style: italic; font-size: 1.12rem !important; line-height: 1.55 !important; }
        .charter-inline-link { font-family: var(--f-m, 'JetBrains Mono', monospace); font-size: 0.9375rem; letter-spacing: .04em; border-bottom: 1px solid currentColor; }
        @media print {
          .legal-seg { display: none !important; }
          html, body { background: #fff !important; color: #111 !important; }
          .legal-wrap { max-width: 100% !important; padding: 1.5rem !important; }
          .legal-h1 { position: static; width: auto; height: auto; margin: 0 0 1rem; overflow: visible; clip: auto; white-space: normal; color: #111 !important; }
          .legal-doc h2 { color: #111 !important; }
          .legal-doc p { color: #333 !important; }
          /* The measure is the browser's page box on paper, not a CSS width. */
          .legal-doc-prose { max-width: none !important; }
          /* Prints with the policy it qualifies — a PDF of a translated policy
             is exactly the artifact someone would read as the binding text. */
          .legal-trans-notice { border-color: #999 !important; background: none !important; }
          .legal-trans-notice p { color: #111 !important; }
          .legal-doc a { color: #111 !important; text-decoration: underline; }
          .charter-callout p { color: #111 !important; }
        }
      `}</style>
    </div>
  );
}

export function InfoTabsShell({ trustPanel, transparencyPanel }: InfoTabsProps) {
  return (
    <Suspense fallback={null}>
      <InfoTabs trustPanel={trustPanel} transparencyPanel={transparencyPanel} />
    </Suspense>
  );
}
