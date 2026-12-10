# Tako documentation

[English](README.md) | [Tiếng Việt](README.vi.md)

Start with the [repository README](../README.md) for current commands and structure,
and [CONTRIBUTING.md](../CONTRIBUTING.md) for development checks.

## Current implementation and operations

- [Dependencies and notices](dependencies.md)
- [Hub deployment and transport behavior](../deploy/cloudflare-hub/README.md) ([Tiếng Việt](../deploy/cloudflare-hub/README.vi.md))
- [Botkeep deployment](../deploy/botkeep/README.md) ([Tiếng Việt](../deploy/botkeep/README.vi.md))
- [Tailscale remote access](security/remote-tailscale-guide.en.md) ([Tiếng Việt](security/remote-tailscale-guide.md))
- [Hub mobile implementation and Orca reference mapping](architecture/hub-mobile-orca.md)
- [Hub testing](../apps/hub/tests/TESTING.md)
- [File preview testing](../apps/ui/tests/FILE_PREVIEW_TESTING.md)
- [Terminal control testing](../apps/ui/tests/TERMINAL_CONTROL_TESTING.md)
- [Public release preparation](publication.md)

## Design history

The specification, initial architecture and research record decisions and observations
at the time they were written. They can contain older commands, versions and planned
behavior. Current source, tests and operational guides take precedence for how to
run the project today.

- [Product specification v1.1](spec/tako-spec-v1.1.md)
- [Archived specification v1.0](spec/archive/tako-spec-v1.0.md)
- [Initial backend design](architecture/backend-design.md)
- [Initial frontend design](architecture/frontend-design.md)
- Research evidence: `research/`
- Architecture decision records: `adr/`

Keep historical evidence dated. Use relative links and portable example paths in
new documentation; keep host-specific configuration outside Git.
