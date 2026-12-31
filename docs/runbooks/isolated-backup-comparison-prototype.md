# Isolated backup comparison prototype

This draft is a **synthetic-data prototype**, not a recovery tool or a deployed
backup system. `scripts/recovery-snapshot-diff.mjs` compares arrays of JSON-like
rows supplied by a caller and returns aggregate added, changed, removed and
unchanged counts. It holds rows and identifiers in process memory; the result
does not contain rows or identifiers. Run its offline tests with
`node --test scripts/recovery-snapshot-diff.test.mjs`.

It does not open databases, download backups, compare media, identify corruption
or compromise, export records, restore records, or verify authorization.
A changed row is not evidence of compromise; a missing row may represent an
intentional deletion and must never be restored automatically. It does not
capture changes between snapshots and can't recover data after the newest backup.

Before comparing actual backups, separately design and review an isolated,
network-restricted recovery workflow: verify the selected backups and database
versions; restore into two distinct disposable nonproduction databases with
integrations disabled and no production credentials; restrict access and log
retention; minimize data copied; review intentional deletions, privacy and
retention requirements; reconcile files and external providers; and establish
explicit human approval, authorization, secure transfer and audit for any
selective restoration. Validate with synthetic data first and do not incur
unapproved charges. Do not run this prototype on real customer data.

Monitor total account-wide backup and media storage, operations, plan allowances,
billing reset dates and trends when authorized telemetry is available. Forecast
headroom and warn within the established 60-day funding horizon; missing data
is unknown, not zero. No monitoring, storage or billing settings are modified
by this prototype.
