// Parameterized SQL shared by the host adapter and the Bun SQLite contract tests.
// The host calls these statements only after Mizan returns an explicit allow.

export type GuardSqlValue = string | number;

export interface ProtectedResourceWriteInput {
  value: string;
  resourceId: string;
  partitionId: string;
  principalId: string;
  expectedResourceVersion: number;
  expectedPolicyRevision: number;
  sessionId: string;
  decisionDeadlineMs: number;
}

export interface PolicyCommandInsertInput {
  commandId: string;
  partitionId: string;
  actorPrincipalId: string;
  subjectPrincipalId: string;
  permissionKey: string;
  operation: "grant" | "deny" | "revoke";
  expectedRevision: number;
  decisionDeadlineMs: number;
  recordedAtMs: number;
  sessionId: string;
}

export const protectedResourceWriteSql = `
  UPDATE protected_resource
  SET value = ?, version = version + 1
  WHERE resource_id = ?
    AND partition_id = ?
    AND owner_principal_id = ?
    AND version = ?
    AND EXISTS (
      SELECT 1 FROM partition_policy_revision AS p
      WHERE p.partition_id = protected_resource.partition_id
        AND p.revision = ?
    )
    AND EXISTS (
      SELECT 1 FROM host_active_session AS s
      WHERE s.session_id = ?
        AND s.principal_id = ?
        AND s.partition_id = protected_resource.partition_id
        AND s.revoked_at_ms IS NULL
        AND s.expires_at_ms > CAST(unixepoch('subsec') * 1000 AS INTEGER)
    )
    AND CAST(unixepoch('subsec') * 1000 AS INTEGER) < ?
`;

export function protectedResourceWriteBindings(input: ProtectedResourceWriteInput): GuardSqlValue[] {
  return [
    input.value,
    input.resourceId,
    input.partitionId,
    input.principalId,
    input.expectedResourceVersion,
    input.expectedPolicyRevision,
    input.sessionId,
    input.principalId,
    input.decisionDeadlineMs,
  ];
}

export const policyCommandInsertSql = `
  INSERT INTO policy_command (
    command_id, partition_id, actor_principal_id, subject_principal_id,
    permission_key, operation, expected_revision, decision_deadline_ms,
    now_ms, session_id
  )
  SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
  WHERE EXISTS (
    SELECT 1 FROM partition_policy_revision
    WHERE partition_id = ? AND revision = ?
  )
    AND EXISTS (
      SELECT 1 FROM host_active_session
      WHERE session_id = ? AND principal_id = ? AND partition_id = ?
        AND revoked_at_ms IS NULL
        AND expires_at_ms > CAST(unixepoch('subsec') * 1000 AS INTEGER)
    )
    AND CAST(unixepoch('subsec') * 1000 AS INTEGER) < ?
    AND EXISTS (
      SELECT 1 FROM host_partition_membership AS actor_membership
      WHERE actor_membership.principal_id = ?
        AND actor_membership.partition_id = ?
        AND actor_membership.role = 'administrator'
    )
    AND EXISTS (
      SELECT 1 FROM host_partition_membership AS subject_membership
      WHERE subject_membership.principal_id = ?
        AND subject_membership.partition_id = ?
    )
`;

export function policyCommandInsertBindings(input: PolicyCommandInsertInput): GuardSqlValue[] {
  return [
    input.commandId,
    input.partitionId,
    input.actorPrincipalId,
    input.subjectPrincipalId,
    input.permissionKey,
    input.operation,
    input.expectedRevision,
    input.decisionDeadlineMs,
    input.recordedAtMs,
    input.sessionId,
    input.partitionId,
    input.expectedRevision,
    input.sessionId,
    input.actorPrincipalId,
    input.partitionId,
    input.decisionDeadlineMs,
    input.actorPrincipalId,
    input.partitionId,
    input.subjectPrincipalId,
    input.partitionId,
  ];
}
