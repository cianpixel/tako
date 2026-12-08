# Public release checklist

Repository preparation is separate from publishing. This checklist does not change
repository visibility or establish a security support commitment.

## Pending maintainer decisions

- [x] Select MIT and add the corresponding root [LICENSE](../LICENSE), copyright
  2026 Cian. Third-party components retain their respective licenses.
- [ ] Review the provenance and redistribution terms of code, icons, fonts and
  assets, including the external references recorded in
  [the mobile implementation notes](architecture/hub-mobile-orca.md).
- [ ] Review the complete Git history and release artifacts for credentials and
  private data. A scan of current tracked files alone is insufficient. Revoke
  exposed credentials before deciding whether history rewriting is necessary.
- [ ] Configure GitHub private vulnerability reporting or a private contact channel,
  then update [SECURITY.md](../SECURITY.md) with the available reporting method.
- [ ] Confirm repository description, screenshots, supported platforms and release
  version, and verify a clean checkout using the documented build commands.
- [ ] Review deployment configuration for the target account. Copy
  `deploy/cloudflare-hub/wrangler.example.toml` to the ignored local `wrangler.toml`
  and configure your own D1 binding. Keep real deployment identifiers out of the
  example and store secrets through the platform's secret manager.

## Release verification

- [ ] Pass CI, including both frontend builds, Node tests, Go tests and dependency checks.
- [ ] Exercise a packaged Windows installation, provider login/resume, file viewing
  and terminal control on a clean test profile.
- [ ] Check mobile pairing, direct connection, relay fallback and background recovery
  with the Hub and desktop versions intended for release.
- [ ] Include generated third-party notices with each distributed build and inspect
  archive contents and checksums before upload.
- [ ] Change repository visibility or publish releases only after those decisions
  and reviews are complete.
