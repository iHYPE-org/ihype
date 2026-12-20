# Alpha Release Checklist

**Owners:** both iHYPE operators  
**Rule:** do not expand the alpha while any required item is failing or unverified.

## Before merging

- [ ] Pull-request CI passes, including Workerd security smoke and performance budgets.
- [ ] The database migration has been reviewed for destructive operations.
- [ ] Production dependencies report no high or critical vulnerabilities.
- [ ] `npm run test:e2e:responsive` passes its phone, landscape, light,
      reduced-motion, 140%-text, overflow, hero-budget, and touch-target gates.

## Before deploying

- [ ] Run `npm run check:alpha` with the production configuration available locally.
- [ ] Confirm the Cloudflare `ihype-cron` Worker contains both `CRON_SECRET` and `HEARTBEAT_URL`.
- [ ] Confirm the Production GitHub environment requires an operator approval.
- [ ] Confirm registration, upload, outbound-email, advertising, payment,
      ticketing, radio, and map switches have the intended values.
- [ ] Confirm the most recent backup verification passed.
- [ ] Confirm the **Database backup** workflow ran within the last 8 hours (the
      measured RPO — GitHub delivers the 6-hourly schedule 2-5 h late, so 6 would
      fail on a normal day; `npm run check:backup-cadence` is the real check) and its
      job summary names the keys it wrote. There is no Supabase PITR on this plan,
      so those encrypted dumps are the only copy of the database outside the live
      cluster — a run that says "SKIPPED — not configured" means there is none.
- [ ] Restore evidence is no more than 35 days old, from either the operator's
      `RESTORE_DRILL_VERIFIED_AT` or a successful automated restore drill, as
      reported by authenticated `/api/health`.

## Immediately after deploying

- [ ] Production smoke passes; a Cloudflare block is a failure, not a waiver.
- [ ] Authenticated `/api/health` reports `launchReadiness.ready: true`.
- [ ] Authenticated `/api/health` reports `alphaReadiness.ready: true`.
- [ ] The external heartbeat receives a successful ping after the next five-minute batch.
- [ ] No failed notification jobs or overdue notification backlog appears.
- [ ] Sentry has no new release regression.

## End-to-end alpha rehearsal

- [ ] Register a new fan and complete authentication.
- [ ] Complete a published song and verify one idempotent HYPE reward.
- [ ] HYPE and un-HYPE a public target; verify balance and ledger history.
- [ ] Cast one community vote and verify a duplicate vote is rejected.
- [ ] Complete a referral and verify capped, idempotent rewards.
- [ ] Purchase a Stripe test ticket, receive it, scan it, and verify attendance HYPE.
- [ ] Replay the Stripe webhook and confirm no duplicate ticket or notification.
- [ ] Cancel the show, verify the refund on the venue's connected Stripe account,
      and reconcile the order, tickets, and settlement statement. For historical
      orders, reconcile any legacy payable balances as applicable.

## Human resilience

- [ ] Both operators receive `ADMIN_ALERT_EMAIL` messages.
- [ ] A second administrator can sign in and use the emergency switches.
- [ ] Complete and record the monthly backup restore drill.
- [ ] Walk through the incident-response runbook together.
- [ ] Record who is on call and how the other operator is reached.

## Content and native clients

- [ ] Alpha readiness reports at least 5 artists, 2 venues, and 2 upcoming events.
      <!-- "10 playable tracks" was here until 2026-09-02 and is deliberately gone
      (owner: "There should be no minimum number of uploads"). The playable
      track count is still shown on /api/health so an empty station is visible;
      it is information, not a gate. -->
      <!-- A DJ-authored show requirement was here and is deliberately gone (2026-08-14). It
      could not be satisfied: DJ-authored shows were retired as a product
      decision, `RadioShowCreator` is gone, and nothing in the app can author
      one — the check counted `Show.isRadioShow` rows, of which only
      pre-retirement rows can exist. `ALPHA_CONTENT_TARGETS` in
      `src/lib/alpha-readiness.ts` dropped it for that reason and this line did
      not, so the code and the checklist disagreed, with the checklist asking
      operators for something impossible. Radio is still covered: `/radio` is
      the always-on station assembled from published tracks, so playable track count is reported for visibility, not as a readiness gate. This list must match
      `ALPHA_CONTENT_TARGETS` — a permanently failing item teaches everyone to
      read past the board. -->

- [ ] Run the native workflow with `publish=false`; install and exercise both retained signed artifacts.
- [ ] Only after signed-device testing passes, explicitly approve a `publish=true` internal-store upload.

### TestFlight upload check

If the signed iOS archive succeeds but `altool` cannot resolve
`com.ihype.app`, confirm that the iOS app record uses exactly that bundle ID
in the App Store Connect team that owns the CI upload key. Verify that the
key can upload builds for that app. If the app record is missing, have an
authorized team member [create the app record](https://developer.apple.com/help/app-store-connect/create-an-app-record/add-a-new-app/)
before retrying the upload. A signed archive alone does not confirm TestFlight
delivery. Confirm the retried build appears in App Store Connect.

## Expansion rule

Start with a small invited cohort. Expand only after several consecutive days
with successful heartbeats, no unresolved payment discrepancies, no failed
notification jobs, and no serious privacy, moderation, or access-control issue.
