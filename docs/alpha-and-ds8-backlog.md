# Alpha prep and the DS8 remodel — the standing backlog

Written 2026-08-14. This is a historical backlog, not evidence of current production status. Recheck each item against current code and operational records before acting. For payment model and rehearsal evidence, use `docs/runbooks/money-path-rehearsal.md`; for release gates, use `docs/runbooks/alpha-release-checklist.md`.

## Blocked on the operator (minutes, not hours)

1. **Public signup:** The closed-alpha invitation requirement was removed. The legacy invite flag no longer controls registration; see `docs/runbooks/alpha-to-beta.md` for current guidance.
2. **Claim `admin@ihype.org`.** Confirmed as the only admin address, and
   already the allowlist default, so there is no code change. `ALLOW_ADMIN_SETUP=true`
   + `ADMIN_SETUP_SECRET`, `POST /api/admin/setup`, claim the one-time passkey,
   then set `ALLOW_ADMIN_SETUP=false`. Only decide what to do with the Gmail
   `User` row AFTER that sign-in works — it carries profiles, tickets and hype
   history that do not follow the address.
3. **An external uptime monitor on `/api/health`, and `HEARTBEAT_URL` set.**
   Both have always existed and nothing has ever called either. They are the
   only alarms outside iHYPE — the class that would have caught the P3009
   migration failure that stopped production shipping for a day while three PRs
   merged green. `docs/monitoring.md`.
4. **An `sk_test_` Stripe key.** Unblocks the rehearsal below.
5. **Historical preview fixture: retired for production.** The old preview seeder
   created synthetic accounts, venue/artist profiles, non-playable media and
   shows. Public launch must show real content and real counts only. Never
   seed or bulk-remove preview data in production. The fixture is restricted
   to local scratch and dedicated staging databases. Review existing production
   preview records and any real-member references before any separately
   approved cleanup; preserve member history and audit evidence.

## The DS8 remodel, in the order that costs least

**1. Stop the legacy shell contradicting DS8** — half a day, chrome only, ~80%
of the visible improvement. Leaving `/app` drops `html.mmm-locked`, and four
things DS8 deleted come back at once: `.site-background` colour orbs,
`.ihype-mobile-nav`, `.site-dock`, and the legacy header with the pre-DS8
raster logo instead of the wordmark. ~50 routes plus `/admin`. Touches no page
content or wiring.

**2. `/info` to the Bulletin layout** — ✅ **done 2026-08-14, DESIGN_SYNC row
285.** Reading measure (99 characters per line → 79), a heading that names the
document rather than the hub (a printed policy named itself nowhere), the
translation notice `templates/legal/` specifies and nothing rendered, and a
real tablist. Two things it turned up for whoever picks up the next item:
**`a7aa5d5`'s 640px measures at 89 characters, not the ~72 that commit
estimated** — /community-rules, /ticket-policy and /copyright want the same
narrowing this got; and **Trust & Safety and Transparency were left alone on
purpose** — they are stat grids from `templates/transparency/` and
`templates/audit/`, a separate job from the four prose documents.

**2b. The 2026-08-14 re-vendor is fully ported** — ✅ **audited 2026-08-16,
DESIGN_SYNC row 286.** `345569e` re-vendored the design system and ported the
MMM chrome; the same export changed 20 other templates, and nobody had checked
those. They are almost entirely design-source hygiene with no code half
(`--role-dj` → `--role-promoter` in 46 places against **0** uses in `src/`, a
component-namespace rename, dead `fan-app/` links, hex → token *inside the
templates*). **Both of `PORT_TO_APP.md`'s explicitly-unverified items came back
clean**: the DJ account type is gone from every role picker, and the rigid
`1fr <fixed>px` hero grids it fixed have no counterpart here — the kit pages and
`/shows/[slug]` already collapse via `minmax(0, 1fr)` plus a media query. One
real defect fell out and is fixed: a bare `1fr` track floors at min-content, so
the venue calendar's `nowrap` show titles blew the seven-column grid out to
558px inside a 361px container. **Do not re-derive this from the templates —
read row 286.** The next DS8 item is 3a below.

**3a. The admin console** — ~18 routes behind `AdminShell`. Its template
(`templates/ops-console/`) is one of the ten with zero adherence findings, so
it can be followed faithfully. Do step 1 first; the console improves before a
page is touched.

**3b. ME's four destinations as MMM panes** — the real end state, multi-session.
Settings and Accessibility are forms, not documents. After 1 and 2 this is
optional rather than urgent.

## Blocks faithful DS8 work, and is not fixable here

**Send the template defects to Claude Design.** `npm run audit:design -- --list`.
31 of 41 templates break rules `ADHERENCE.md` itself publishes: 71 emoji (§29),
a DJ account type in 7 including full `isDj` variants (§4, deleted from the product),
promoter-as-a-role in 7 (§3), 44 white-on-accent (§32, 3.27:1, fails AA). Fix
them there and re-vendor — a session told to apply a template faithfully will
re-introduce a deleted role and be right to. **`templates/landing/` pitches an
open "Join beta — free" signup while the product is invite-only: translating it
faithfully would REGRESS the homepage.**

## Alpha readiness, code side

- **Money-path readiness needs current evidence.** Earlier rehearsals covered historical settlement modes; the current venue-direct model and its available test-mode evidence are described in `docs/runbooks/money-path-rehearsal.md`. Verify the latest acceptance walk and live configuration before accepting sales; historical results do not establish current production readiness.
- **Alpha rehearsal coverage and results require rechecking.** Use `docs/runbooks/alpha-release-checklist.md` and the current nightly acceptance walk; do not infer present coverage or a passing result from this historical entry.
- **The MMM shell has zero i18n** across all 15 files, against 12 shipped
  locales. Fine for a Portland alpha; not fine for beta. Adding keys is safe —
  the parity test only requires an inline English fallback.

## Reported from a phone, not yet reproduced

- **A large gap between the MUSIC controls and the tab content.** Nothing in
  that DOM is tall and the pane is top-aligned. Needs one observation: is the
  gap scrollable (a tall element) or fixed (the pane being sized wrong)?
- **"Me > Settings > Tickets duplicates My Tickets."** No Tickets entry exists
  in the ME panel route or the legacy settings page; the visible "Ticket drops"
  there is a notification preference. Needs to be pointed at.
- **Placeholder content while surfaces are empty.** Real empty states remain preferable to fabricated activity. Use clearly labelled, non-interactive examples if needed, or the fixture in an isolated QA environment. Never seed the public site to populate its charts or event map.
