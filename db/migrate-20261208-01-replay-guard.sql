-- Durable replay guard shared by SSO JTI, internal API nonce, and break-glass TOTP.
BEGIN;
CREATE TABLE IF NOT EXISTS replay_guard (
    key        TEXT PRIMARY KEY,
    expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_replay_guard_expires_at ON replay_guard (expires_at);
COMMIT;
