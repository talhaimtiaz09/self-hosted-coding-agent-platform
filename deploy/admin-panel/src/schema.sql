-- Admin-panel database schema. Applied on startup; idempotent.

CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT    NOT NULL UNIQUE,
    email         TEXT,
    password_hash TEXT,                          -- bcrypt; populated in phase 3
    is_admin      INTEGER NOT NULL DEFAULT 0,    -- 0/1
    created_at    TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS projects (
    id           TEXT    PRIMARY KEY,            -- slug, ^[a-z0-9-]+$
    name         TEXT    NOT NULL,               -- display name
    hostname     TEXT    NOT NULL UNIQUE,        -- e.g. sandbox.acme.example.com
    status       TEXT    NOT NULL DEFAULT 'active',  -- active|stopped|deleted
    state_dir    TEXT    NOT NULL,               -- host path
    repos_dir    TEXT    NOT NULL,               -- host path
    compose_file TEXT    NOT NULL,               -- host path to rendered compose
    traefik_file TEXT    NOT NULL,               -- host path to rendered traefik fragment
    created_at   TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at   TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS project_members (
    project_id TEXT    NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id)    ON DELETE CASCADE,
    role       TEXT    NOT NULL DEFAULT 'member',       -- owner|member
    added_at   TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (project_id, user_id)
);

CREATE TABLE IF NOT EXISTS sessions (
    id         TEXT    PRIMARY KEY,              -- random opaque token
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT    NOT NULL,
    created_at TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_sessions_user      ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires   ON sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_members_user       ON project_members(user_id);
