# Artist audio revocation

Artist audio under the legacy `/cdn/artist-media/` path is not public simply
because a key is known. The Worker checks the exact stored key against the
current catalog row and permits only released, verified, discoverable,
non-demo artists, or an authenticated owner preview. All artist audio
responses (including ranges and HEAD) are private/no-store. The established
artist artwork subtree remains image-only; other profile images and ad audio
retain their existing policy. Canonical member playback uses
`/api/media/<hexId>`, which rechecks the same rule and preserves owner previews.
Pending, hidden, unverified, removed and deleted audio is unavailable to other
users. Saved playlists and favourites store catalog identity, not supplied
URLs; existing rows resolve current metadata and are not deleted when a
track is held. An eligible metadata-only row may remain visible as unavailable.

## Release checks

- Verify Cloudflare's route on ihype.org reaches the Worker for `/cdn/*`;
  source config binds `ihype-media` and uses ihype.org as the URL origin.
  Dashboard-managed edge rules, R2 custom domains and r2.dev public access
  are not proven by source. Verify with authorized read-only operator
  configuration evidence. Do not expose direct bucket endpoints or route
  around the Worker, and do not change vendor settings from this runbook.
- Deploy and purge existing Cloudflare cache. Cached copies already saved to
  a recipient browser or downloader cannot be recalled; the canonical URL
  change avoids newly using old raw cached URLs. Never claim DRM or deletion
  of already downloaded bytes. Legacy external R2 URLs still need operator
  inventory and revocation verification; the proxy does not fall back to
  fetching its own CDN if the binding is unavailable.
- The mandatory Workerd synthetic chime test covers release and subsequent
  hold, verification, discoverability and deletion on the same key, owner
  preview, anonymous/member range and HEAD, no-store, and saved-media
  spoofing. Do not fetch a real customer track to prove these controls.
