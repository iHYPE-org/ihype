# iHYPE staging

The staging Worker is `ihype-staging`. The intended hostname is
`staging.ihype.org`. The GitHub Actions workflow **Build and deploy iHYPE
staging** validates the bundle on pull requests that change its config. Only
a manual run on `main` deploys it, using the GitHub environment
`Staging - ihype` and its `STAGING_CLOUDFLARE_API_TOKEN`,
`STAGING_CLOUDFLARE_ACCOUNT_ID`, and `STAGING_DATABASE_URL` secrets.

## First deployment

1. Use the separate **iHYPE Staging** Supabase project
   (`rayldncrvaqvzygsdnjr`). Its `pg_trgm` and `citext` extensions are
   installed. Add its direct or session-pooler Postgres URL with TLS
   (`sslmode=require`) as `STAGING_DATABASE_URL` in the staging GitHub
   environment. The workflow rehearses the migrations on empty Postgres
   before applying them to the staging project.
2. Have a Cloudflare account admin create `ihype-staging` if it does not
   exist. Confirm that the GitHub token can edit that Worker, then run the
   manual GitHub workflow to migrate the staging database and deploy the Worker.
   Install Worker secrets
   using `wrangler secret put <NAME> --config wrangler.staging.toml`,
   including a staging runtime `DATABASE_URL` and a unique `AUTH_SECRET`.
   Configure a staging sign-in method and disposable verified artist and
   venue accounts before browser QA. Attach a separate staging media bucket
   when testing audio uploads.
3. Configure Cloudflare Access for staff on `staging.ihype.org`, then attach
   that hostname to the staging Worker. Verify an unauthenticated request is
   challenged. The Worker configuration disables `workers.dev` and version
   preview URLs.
4. In the admins-only **iHYPE Staging** Mux environment, create staging-only
   Video credentials and a webhook for
   `https://staging.ihype.org/api/webhooks/mux`. Configure Access for that
   exact machine endpoint to accept Mux delivery. Keep the app's signature
   verification enabled. Install `MUX_TOKEN_ID`, `MUX_TOKEN_SECRET`, and
   `MUX_WEBHOOK_SECRET` on the staging Worker. Verify a valid signed event is
   accepted and an unsigned request is rejected.
5. Enable video uploads in `wrangler.staging.toml` for the provider QA run.
   Use Mux API test assets for a free provider smoke test. The regular iHYPE
   uploader creates standard assets, so authorize any 1080p and native 4K
   uploads before testing app-level ingest, playback and cleanup. See
   [profile sites and Mux](profile-sites-mux-4k.md) for the test cases.
   Mux staging and production share billing.

The staging workflow accepts database URLs only for the staging project and uses staging credentials.
Ticket payments and R2 video archival are disabled in staging.

## Recover a denied Worker deployment

If Wrangler gets `No access to the specified resource` at
`assets-upload-session`, check that `ihype-staging` exists in the account
identified by `STAGING_CLOUDFLARE_ACCOUNT_ID` and that
`STAGING_CLOUDFLARE_API_TOKEN` has deploy access to that Worker. Cloudflare
documents [Worker Editor access for existing Workers](https://developers.cloudflare.com/workers/authorization/)
and [Workers Scripts Write for the asset-upload endpoint](https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/assets/subresources/upload/methods/create/).
If a Worker-scoped Editor token still gets denied, verify that the permission
policy covers this endpoint with the Cloudflare account admin.

A run can apply staging migrations successfully before Cloudflare rejects the
upload. Check the migration step in the failed run. After fixing the Worker
access, re-run the failed job while the bundle artifact is still available.
Start a new manual run from `main` if the artifact has expired.

## Proposed automated Access smoke (requires operator review)

The draft candidate workflow can check the staging home page, registration page,
and public liveness endpoint through Cloudflare Access using a dedicated service
token. The checks use only GET requests and the exact staging hostname; they do
not log in to the application, create accounts or validate uploads. The separate
cron Worker is not tested.

Before enabling, an authorized operator should review staging environment
isolation and protection, the service identity, application policy, token
lifetime, rotation, and incident response. In Cloudflare Zero Trust:

1. Create a dedicated expiring service token for iHYPE staging CI and configure
   an expiration alert. Avoid an indefinitely valid credential.
2. Attach a separate **Service Auth** policy using that one **Service Token**
   selector to the self-hosted application for `staging.ihype.org` only.
   Do not alter or attach the shared `ihype - Production` policy to new
   destinations. Do not disable Access or create a public-path bypass.
3. In the protected `Staging - ihype` GitHub environment, store the client ID
   and client secret as `STAGING_ACCESS_CLIENT_ID` and
   `STAGING_ACCESS_CLIENT_SECRET`. Enter them directly in the secret manager;
   never commit them, place them in logs, or send them in chat.
4. Verify nonproduction synthetic-only data and downstream services, enforce
   the existing environment controls, and review the exact candidate before
   deployment. Access authenticates the machine, not the application user:
   application-level authentication and authorization remain required.
5. Test the service token and smoke checks in staging, including rejecting a
   missing or invalid credential, before using them as a release gate. Record
   results without recording values. Review the expiry and rotation procedure.

The app-level script uses a hard-coded HTTPS staging origin and does not follow
redirects. A candidate deployed to staging may be able to access staging
runtime resources or requests; the environment and candidate must therefore be
reviewed as a trust boundary. A smoke failure after the Worker deployment means
staging may be partially updated: record the candidate revision, follow the
authorized staging recovery procedure, and do not report the candidate healthy.


## Nightly maintenance and exact-candidate release control

The existing 02:45 America/New_York maintenance audit is the single
maintenance orchestrator. GitHub Nightly remains at 02:00, and backup,
restore and production deployment schedules are unchanged.

The legacy Auto-merge PRs and Refresh stale auto-merge PRs workflows are
retired together: the former's privileged pull_request_target trigger is
restricted by GitHub policy, and the latter could update an armed PR after
its exact candidate was tested. Do not relax the event policy, re-enable
these workflows, or move their privileged writes to another trigger. Review
open PRs for armed auto-merge before releasing this change; do not silently
change any credentials or repository protection settings. Preserve the
historical run evidence.

For eligible, pinned patch/lockfile updates only, the maintenance audit
must re-read the open PR, its head SHA and current main, verify the exact
head's required CI, security, relevant native checks and isolated staging
smoke, verify approval, production health and known-good rollback evidence,
then use the existing protected merge operation with the expected head SHA.
If either revision changes, any check is incomplete, staging or rollback
cannot be verified, or a required review is missing, stop at the validated
PR. Never arm a deferred merge that can happen after its evidence becomes
stale. After an authorized rollout, verify the actual deployed revision
and production smoke. One release at a time; no bypasses, new credentials,
billing changes, or live customer-data tests. Until staging and all release
gates are demonstrated, automatic release remains blocked, not successful.

### Active version evidence for candidate staging

Before replacing staging, require a healthy Access smoke and record the single
active version at 100% traffic using the existing staging deployment token.
Tag the candidate upload with the verified commit SHA, workflow run ID and
attempt. After the fixed-origin Access smoke, read the active staging deployment
and its version metadata, requiring one active version at 100% traffic and an
exact matching tag. No API payloads or credential values are logged. If metadata
read access is denied or the version cannot be verified, stop rather than expand
the credential's permissions. A failure after deployment can leave staging
partially updated; retain both version observations and use the approved recovery
procedure. The previous healthy public smoke plus version ID is a recovery
reference, not proof of an exercised rollback. The tag ties the trusted artifact
deployment to the candidate run; it does not independently attest bundle bytes,
confirm every edge has converged, or replace authenticated feature tests. No
production Worker, route, environment or credential is changed by this check.
