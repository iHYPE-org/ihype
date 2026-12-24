# Runbook — public signup and store access

Public signup does not require an invitation. The retired admission flags and environment variables are no longer read, and access-request submission and admission-code issuance are retired. Existing invite records are retained as history. Member HYPE referral links remain supported.

Store release tracks separately determine who can install the native apps.
Before submitting a build, check the current store-submission instructions and
verify the registration and sign-in flows with a test account.

## Emergency registration switch

`registrations_enabled` is a separate runtime flag, enabled by default.
It controls whether new registrations are accepted at all. Consult the current
admin controls and verify their effect before changing it; closing registration
will prevent new accounts from being created.

The health endpoint's `safety.inviteOnlySignup` field reports the invitation
requirement. It is not a substitute for an end-to-end signup test or a check
of the separate registrations switch.

Historical invitation code and referral paths may still exist for compatibility
and attribution. Do not treat their presence as evidence that signup requires
an invitation.
