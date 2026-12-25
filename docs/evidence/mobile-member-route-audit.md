# Member mobile layout audit inventory

Baseline: 27dae79c3f57c08b913c3c216f4a2a89a92b312a (tree fd5acee55f7d575abb283ef3522141e416c84b15). `node scripts/audit-routes.mjs --list`: 50 MMM member routes, zero rendered legacy shell routes; 53 outside both shells. This is a route-pattern inventory, not browser acceptance of 50 routes. Dynamic routes require different authorization, data and state; test-mode data cannot prove live member experience.

Status below: **G** = proposed geometry report in `e2e/mobile-member-audit.spec.ts` (scratch browser; not executed on this local machine), **E** = an existing relevant browser spec is present in source (not necessarily enlarged-text or exhaustive, not rerun here), **N** = next audit needed. Prior release tests for compact music filters and playlists are separate from this proposal.

| Member route pattern(s) | Fixture / existing evidence / remaining audit |
| --- | --- |
| /app/artists/[slug]; /app/venues/[slug] | G, E `mmm-panes`, visitor/owner interaction. Full published content, multiple upcoming shows, RTL/large headings still need assessment. |
| /app/fans/[slug] | N, signed-in peer and private/unavailable profile variants. |
| /app/map | E `mmm-shell`, `local-scene`, `accessibility-shell`. N: smallest viewport map controls and localized date filter; map canvas intentionally pans. |
| /app/me; /app/me/[panel] | E `mmm-shell`, `accessibility-shell`. N: all valid panel values and different roles; account-modal work separate. |
| /app/me/accessibility; /app/me/settings; /app/me/settings/experience | E `accessibility-shell`, `accessibility-settings`, `engagement-flows`. N: full enlarged-text form/action audit; settings work separate. |
| /app/me/advertising; /app/me/advertising/new; /app/me/advertising/start | E `creation-flows`, including new campaign paths. N: advertiser with existing campaigns, mobile web vs native payment boundaries; never start checkout for layout audit. |
| /app/me/artists/[slug]/analytics; /app/me/artists/[slug]/dashboard | G, E analytics reachability in `mmm-panes`. N: populated metrics, long labels and chart tooltips; only owner scratch. |
| /app/me/artists/[slug]/believers; /app/me/artists/[slug]/epk; /app/me/artists/[slug]/onboarding | N: role-specific owner, real empty and populated states; avoid exposing private followers. |
| /app/me/artists/[slug]/booking-inbox; /app/me/venues/[slug]/booking-inbox | E `profile-sites`. N: mobile populated/empty inbox, action grouping and authorization. |
| /app/me/booking | N: owner venue with actual request recommendations and fan-only boundary. |
| /app/me/events/new | E `creation-flows`, `accessibility-shell`. N: full long form + invalid input; no live publish. |
| /app/me/info/charter; /app/me/info/community; /app/me/info/dmca; /app/me/info/privacy; /app/me/info/terms; /app/me/info/transparency | E privacy in `mmm-shell`, other public legal counterparts not authenticated geometry evidence. N: all six member legal long headings and document anchors. |
| /app/me/notifications | G, E `mmm-shell`. N: populated unread/long content. |
| /app/me/payouts; /app/me/payouts/[id] | E list in `mmm-shell`, `accessibility-shell`. N: authorized payout detail and zero/positive statuses; no payments. |
| /app/me/profiles; /app/me/sites/[profileId] | E `mmm-shell`, `profile-sites`, `creation-flows`. N: long media/role-specific editor sections and multiple profiles. |
| /app/me/shows/[slug]/cancel; /app/me/shows/[slug]/edit; /app/me/shows/[slug]/lineup; /app/me/shows/[slug]/settlement | N: organizer-owned show with real lineup and settlement states; no cancel, publish or payment. |
| /app/me/shows/[slug]/scan | E `door-offline`, `profile-sites`. N: enlarged-text camera permission and actual door device; don't scan live tickets. |
| /app/me/support/tickets; /app/me/support/tickets/[id] | N: scratch owned support ticket; no external message. |
| /app/me/tickets/[serializedId] | E `ticket-transfer`, `offline-ticket`. N: holder-only detail with full transfer metadata at 320/large text; no live transfers. |
| /app/me/venues/[slug]/analytics; /app/me/venues/[slug]/dashboard | G. N: populated metrics with real venue role, long data values. |
| /app/me/venues/[slug]/calendar; /app/me/venues/[slug]/onboarding | N: owner with calendar populated and 1.4× labels; no live changes. |
| /app/music-quiz | N: actual quiz question and validation; no changes to user recommendations for audit. |
| /app/music/[tab] | E `mmm-shell` keyboard, filter and playlist geometry on prior release. N: all five tab content populations and 1.4×. Separate music work. |
| /app/playlists/[id]; /app/tracks/[hexId] | E `mmm-panes`, `mmm-shell`. N: long title and dense actions in detail panes, approved scratch fixtures only (no playback invoked for layout). |
| /app/shows/[slug] | G, E `mmm-shell`, `mmm-panes`. N: sold-out, lineup, price and payment boundaries; no actual checkout. |
| /app/tickets | G strict wallet card and dialog test; E `mmm-shell`, `offline-ticket`. N: multiple tickets incl. attended/empty/error and real mobile Safari. |

## Repeatable scratch matrix

The new tests use existing scratch DB fixture APIs and real persisted accessibility setting (`textScale: 1.4`), verifying the computed custom property before checking 320×600, 393×600, 393×852. Actual rendered routes are visited with seeded fan or verified multi-profile owner. No live writes, checkout, playback, external messages or credentials. The audit attaches per-route/viewport JSON with document/pane overflow and exactly which visible controls fall below 44px or lie outside the pane, plus heading/action rectangle intersections; inline text links and deliberate horizontal rails are reported rather than silently ignored. Document overflow is a hard gate; only the changed wallet surface gates the entire pane's overflow, target dimensions and title/action collision plus real keyboard activation, QR identity, Escape and focus return. Other report findings are **not** asserted fixed; resolve them by family after actual CI. Browser coverage not claimed until Workerd CI completes; native Safari/device remains separate.

## Focused slice: ticket wallet

Source inspection identified a three-column ticket row with non-shrinking date and action columns, leaving the title squeezed at 320px with enlarged type, and an absolute 32px modal close control above unrestricted text. A mobile-only two-row layout gives title and metadata first priority, then status/time and a full-width 48px View action. Ticket modal heading uses its own layout with a 48px close and full-width title, wrapping long identifiers. Existing seat/fee/ticket transfer/QR/offline rules, claim form, attended state, permissions and desktop list are unchanged. No duplicate player/account work. Future pass: consider progressive disclosure for transfer-code utility only once tests establish both held-ticket and first-transfer redemption.
