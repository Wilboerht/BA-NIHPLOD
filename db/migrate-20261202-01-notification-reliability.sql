ALTER TABLE complaints
    ADD COLUMN IF NOT EXISTS dead_lettered_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS complaints_dead_lettered_at_idx ON complaints(dead_lettered_at);

CREATE TABLE IF NOT EXISTS auth_revocation_tasks (
    jti TEXT PRIMARY KEY,
    exp_at TIMESTAMPTZ NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    dead_lettered_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS auth_revocation_tasks_retry_idx
    ON auth_revocation_tasks(dead_lettered_at, exp_at);
