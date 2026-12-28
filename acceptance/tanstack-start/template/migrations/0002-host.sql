-- Better Auth owns these authentication tables. Their integer timestamps are
-- epoch milliseconds, matching Drizzle's timestamp_ms mode in schema.ts.
CREATE TABLE IF NOT EXISTS "user" (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  emailVerified INTEGER NOT NULL DEFAULT 0,
  image TEXT,
  createdAt INTEGER NOT NULL,
  updatedAt INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS "session" (
  id TEXT PRIMARY KEY NOT NULL,
  token TEXT NOT NULL UNIQUE,
  userId TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  expiresAt INTEGER NOT NULL,
  createdAt INTEGER NOT NULL,
  updatedAt INTEGER NOT NULL,
  ipAddress TEXT,
  userAgent TEXT
) STRICT;

CREATE TABLE IF NOT EXISTS "account" (
  id TEXT PRIMARY KEY NOT NULL,
  accountId TEXT NOT NULL,
  providerId TEXT NOT NULL,
  userId TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  accessToken TEXT,
  refreshToken TEXT,
  idToken TEXT,
  accessTokenExpiresAt INTEGER,
  refreshTokenExpiresAt INTEGER,
  scope TEXT,
  password TEXT,
  createdAt INTEGER NOT NULL,
  updatedAt INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS "verification" (
  id TEXT PRIMARY KEY NOT NULL,
  identifier TEXT NOT NULL,
  value TEXT NOT NULL,
  expiresAt INTEGER NOT NULL,
  createdAt INTEGER,
  updatedAt INTEGER
) STRICT;

CREATE TABLE IF NOT EXISTS host_partition_membership (
  principal_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  partition_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('member', 'administrator')),
  PRIMARY KEY (principal_id, partition_id)
) STRICT;

CREATE TABLE IF NOT EXISTS partition_policy_revision (
  partition_id TEXT PRIMARY KEY NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 0)
) STRICT;

CREATE TABLE IF NOT EXISTS protected_resource (
  resource_id TEXT PRIMARY KEY NOT NULL,
  partition_id TEXT NOT NULL REFERENCES partition_policy_revision(partition_id),
  owner_principal_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  value TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 0)
) STRICT;

-- This is a read-only view over genuine Better Auth sessions and host-owned
-- partition membership. No parallel session or authentication relation exists.
CREATE VIEW IF NOT EXISTS host_active_session AS
SELECT s.token AS session_id,
       s.userId AS principal_id,
       m.partition_id,
       s.expiresAt AS expires_at_ms,
       NULL AS revoked_at_ms
FROM "session" AS s
JOIN host_partition_membership AS m ON m.principal_id = s.userId;
