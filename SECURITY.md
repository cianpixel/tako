# Security reporting

[English](SECURITY.md) | [Tiếng Việt](SECURITY.vi.md)

Do not post credentials, private keys, pairing codes, session contents or exploit
details in a public issue.

If GitHub private vulnerability reporting is enabled, use the repository's
**Security → Report a vulnerability** page. If that option is unavailable, open an
issue requesting a private contact channel without including sensitive details.
A response-time or supported-version policy has not yet been established.

A useful private report includes the affected commit/version, platform, connection
type, reproduction steps, impact and a minimal example with synthetic data.

Tako can run commands and access files through provider CLIs. Remote access and
pairing grant access to that workspace. Keep the desktop, Hub and provider tools
updated, and review the permissions selected for each agent.

Runtime databases, account homes, logs, environment files and TLS keys belong
outside version control. If a credential is accidentally shared, revoke or rotate
it at its issuer; deleting a file or commit does not invalidate the credential.
