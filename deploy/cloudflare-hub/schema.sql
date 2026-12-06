-- Cloudflare D1 Schema for Tako Hub (1:1 compatible with internal/hub/store.go)
CREATE TABLE IF NOT EXISTS hub_users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL DEFAULT '',
  github_id TEXT NOT NULL DEFAULT '',
  github_login TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS hub_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES hub_users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS hub_hosts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES hub_users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  hostname TEXT NOT NULL,
  os TEXT NOT NULL,
  arch TEXT NOT NULL,
  version TEXT NOT NULL DEFAULT '',
  public_key TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  last_seen_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS hub_paired_devices (
  id TEXT PRIMARY KEY,
  host_id TEXT NOT NULL REFERENCES hub_hosts(id) ON DELETE CASCADE,
  device_name TEXT NOT NULL,
  resume_token_hash TEXT NOT NULL UNIQUE,
  last_seen_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS hub_device_codes (
  device_code_hash TEXT PRIMARY KEY,
  user_code TEXT NOT NULL UNIQUE COLLATE NOCASE,
  hostname TEXT NOT NULL,
  os TEXT NOT NULL,
  arch TEXT NOT NULL,
  version TEXT NOT NULL,
  public_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  approved_host_id TEXT NOT NULL DEFAULT '',
  issued_raw_host_token TEXT NOT NULL DEFAULT '',
  approved_username TEXT NOT NULL DEFAULT '',
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS hub_invites (
  token_hash TEXT PRIMARY KEY,
  host_id TEXT NOT NULL REFERENCES hub_hosts(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS hub_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
