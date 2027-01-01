# Cron staging and two-Worker recovery: rehearsal plan

**Status: proposed; not a verified deployment or rollback procedure.**
The production release workflow deploys the application Worker and then the
separate `ihype-cron` Worker. If the second deployment fails, the application
may already be live on the new version. Treat this as a partial deployment,
report it immediately, and inspect both Workers before deciding on recovery.

## Preconditions before a production release

The proposed release change moves the existing cron secret-name preflight before
the pre-migration backup, schema changes and application deployment. A missing
secret or failed metadata request stops the release before it changes production.
This reduces one verified partial-release risk; it does not prove that the cron
Worker will deploy or that the secret values are valid.

- Record the exact candidate commit, passing checks, migration status, production
  health and the current deployed version and deployment IDs for **both**
  `ihype` and `ihype-cron`. Confirm each version is available and known good;
  a Git commit or a green CI run alone does not establish the live Worker version.
- Confirm an operator-reviewed isolated staging cron target with a distinct name,
  separate staging-only secrets and only the staging application as upstream.
  Confirm Cloudflare Access can authenticate the staging service without changing
  the existing shared human access policy. Do not use production credentials,
  bindings, heartbeat destinations, customer data, routes or real paid services.
- Check the staging GitHub environment's branch restrictions, reviewers,
  credential scopes and candidate provenance. Do not assume workflow-level
  `main` checks provide environment-level isolation.
- Review an actual staging test plan that covers the separate cron Worker and
  failure reporting with synthetic data, prevents scheduled side effects outside
  staging, defines cleanup, and has no unapproved cost. No such target or
  machine-access configuration is provisioned by this document.
- Confirm compatibility of the candidate and known-good versions with the
  database schema, durable state, bindings, static assets and secrets. A Worker
  rollback does not undo database migrations or restore changed resources.
- Document who can carry out recovery, validate monitoring and the authorized
  alert channel, and confirm the applicable production approval.

## Safe isolated rehearsal

1. Review the exact candidate and its tests. Existing local Workerd scheduled-event
   tests use loopback stubs; they do not prove a deployed staging Worker works.
2. Verify the staged application and cron target identities, deployment and
   version IDs, access policies, secret scopes and absence of production
   bindings or paid-service operations. Stop if any are unknown.
3. Rehearse one synthetic success and one synthetic failure, including reporting
   failure and heartbeat suppression. Preserve only redacted results and timestamps.
4. Record a known-good staging version for each Worker. Under an approved plan,
   rehearse recovery on staging, verify both version IDs and repeat the relevant
   synthetic smoke checks. Record duration, result and cleanup.
5. Before production, rerun exact-head checks and confirm the staging evidence
   still applies to that same revision. A failed or incomplete check is not a pass.

## Production partial deployment or regression

1. Report the incident and user impact through the established operations
   channel. Record the candidate and actual application and cron version IDs,
   failed step, observed health and any migration already applied.
2. Avoid repeated deployments, changes to permissions, and assumption that both
   Workers moved together. Determine whether the versions are compatible with
   the current schema and each other. Escalate if recovery safety is unclear.
3. Follow the operator-approved recovery plan for the specific incident and
   known-good version of each affected Worker. Cloudflare's documented rollback
   changes a Worker's active version; it does not revert associated data or
   other resources. Do not rely on an implicit previous version or operate on
   the production cron Worker while rehearsing.
4. Verify the actual deployed application and cron versions, public liveness,
   relevant read-only user journeys and authorized monitoring. Record timestamps
   and evidence. Report incomplete rollback immediately.

Reference: [Cloudflare Workers rollbacks](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/).
