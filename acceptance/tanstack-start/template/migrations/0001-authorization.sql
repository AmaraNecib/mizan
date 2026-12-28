-- Host-owned demonstration schema for the D1 consistency guard.
-- Better Auth owns authentication. The host supplies host_active_session as a
-- read-only relation with the columns used by the guarded statements.

CREATE TABLE partition_policy_revision (
  partition_id TEXT PRIMARY KEY NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 0)
) STRICT;

CREATE TABLE protected_resource (
  resource_id TEXT PRIMARY KEY NOT NULL,
  partition_id TEXT NOT NULL REFERENCES partition_policy_revision(partition_id),
  owner_principal_id TEXT NOT NULL,
  value TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 0),
  UNIQUE (partition_id, resource_id)
) STRICT;

CREATE TABLE authorization_fact (
  partition_id TEXT NOT NULL REFERENCES partition_policy_revision(partition_id),
  subject_principal_id TEXT NOT NULL,
  permission_key TEXT NOT NULL CHECK (length(permission_key) > 0),
  effect TEXT NOT NULL CHECK (effect IN ('grant', 'deny')),
  PRIMARY KEY (partition_id, subject_principal_id, permission_key, effect)
) STRICT;

CREATE TABLE policy_command (
  command_id TEXT PRIMARY KEY NOT NULL,
  partition_id TEXT NOT NULL REFERENCES partition_policy_revision(partition_id),
  actor_principal_id TEXT NOT NULL,
  subject_principal_id TEXT NOT NULL,
  permission_key TEXT NOT NULL CHECK (length(permission_key) > 0),
  operation TEXT NOT NULL CHECK (operation IN ('grant', 'deny', 'revoke')),
  expected_revision INTEGER NOT NULL CHECK (expected_revision >= 0),
  decision_deadline_ms INTEGER NOT NULL,
  now_ms INTEGER NOT NULL,
  session_id TEXT NOT NULL
) STRICT;

CREATE TABLE policy_audit (
  audit_id INTEGER PRIMARY KEY,
  command_id TEXT NOT NULL UNIQUE REFERENCES policy_command(command_id),
  partition_id TEXT NOT NULL REFERENCES partition_policy_revision(partition_id),
  actor_principal_id TEXT NOT NULL,
  subject_principal_id TEXT NOT NULL,
  permission_key TEXT NOT NULL,
  operation TEXT NOT NULL CHECK (operation IN ('grant', 'deny', 'revoke')),
  resulting_revision INTEGER NOT NULL CHECK (resulting_revision > 0),
  recorded_at_ms INTEGER NOT NULL
) STRICT;

CREATE TRIGGER policy_command_guard
BEFORE INSERT ON policy_command
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM partition_policy_revision AS p
    WHERE p.partition_id = NEW.partition_id
      AND p.revision = NEW.expected_revision
  ) THEN RAISE(ABORT, 'stale policy revision') END;

  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM host_active_session AS s
    WHERE s.session_id = NEW.session_id
      AND s.principal_id = NEW.actor_principal_id
      AND s.partition_id = NEW.partition_id
      AND s.revoked_at_ms IS NULL
      AND s.expires_at_ms > CAST(unixepoch('subsec') * 1000 AS INTEGER)
  ) THEN RAISE(ABORT, 'inactive policy command session') END;

  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM host_partition_membership
    WHERE principal_id = NEW.actor_principal_id
      AND partition_id = NEW.partition_id
      AND role = 'administrator'
  ) THEN RAISE(ABORT, 'policy command actor membership') END;

  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM host_partition_membership
    WHERE principal_id = NEW.subject_principal_id
      AND partition_id = NEW.partition_id
  ) THEN RAISE(ABORT, 'policy command target membership') END;

  SELECT CASE WHEN
    CAST(unixepoch('subsec') * 1000 AS INTEGER) IS NULL
    OR CAST(unixepoch('subsec') * 1000 AS INTEGER) >= NEW.decision_deadline_ms
  THEN RAISE(ABORT, 'expired policy decision') END;
END;

CREATE TRIGGER policy_command_apply
AFTER INSERT ON policy_command
BEGIN
  INSERT INTO authorization_fact (
    partition_id, subject_principal_id, permission_key, effect
  )
  SELECT partition_id, subject_principal_id, permission_key, operation
  FROM policy_command
  WHERE command_id = NEW.command_id
    AND operation IN ('grant', 'deny')
  ON CONFLICT (partition_id, subject_principal_id, permission_key, effect)
  DO NOTHING;

  DELETE FROM authorization_fact
  WHERE partition_id = NEW.partition_id
    AND subject_principal_id = NEW.subject_principal_id
    AND permission_key = NEW.permission_key
    AND effect = 'grant'
    AND NEW.operation = 'revoke';

  UPDATE partition_policy_revision
  SET revision = revision + 1
  WHERE partition_id = NEW.partition_id
    AND revision = NEW.expected_revision;

  INSERT INTO policy_audit (
    command_id, partition_id, actor_principal_id, subject_principal_id,
    permission_key, operation, resulting_revision, recorded_at_ms
  )
  SELECT NEW.command_id, NEW.partition_id, NEW.actor_principal_id,
         NEW.subject_principal_id, NEW.permission_key, NEW.operation,
         p.revision, NEW.now_ms
  FROM partition_policy_revision AS p
  WHERE p.partition_id = NEW.partition_id
    AND p.revision = NEW.expected_revision + 1;
END;

-- Bind every value. The caller must submit this statement only after Mizan
-- explicitly allows the host operation. A zero-row result means stale or
-- invalid guard inputs. No command is inserted and no trigger runs.
--
-- INSERT INTO policy_command (
--   command_id, partition_id, actor_principal_id, subject_principal_id,
--   permission_key, operation, expected_revision, decision_deadline_ms,
--   now_ms, session_id
-- )
-- SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
-- WHERE EXISTS (
--   SELECT 1 FROM partition_policy_revision
--   WHERE partition_id = ? AND revision = ?
-- )
-- AND EXISTS (
--   SELECT 1 FROM host_active_session
--   WHERE session_id = ? AND principal_id = ? AND partition_id = ?
--     AND revoked_at_ms IS NULL
--     AND expires_at_ms > CAST(unixepoch('subsec') * 1000 AS INTEGER)
-- )
-- AND CAST(unixepoch('subsec') * 1000 AS INTEGER) < ?;
--
-- Protected resource writes use a conditional UPDATE against the observed
-- resource version and partition revision, plus the host session and decision
-- deadline predicates. Both time checks use SQLite's statement clock. The
-- command's now_ms value is an audit timestamp, not a guard input. The host
-- remains responsible for submitting only after Mizan explicitly allows.
