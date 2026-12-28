import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  policyCommandInsertBindings,
  policyCommandInsertSql,
  protectedResourceWriteBindings,
  protectedResourceWriteSql,
} from "../../acceptance/tanstack-start/template/src/server/guard-statements";

const migrationPath = join(import.meta.dir, "../../acceptance/tanstack-start/template/migrations/0001-authorization.sql");
const migration = readFileSync(migrationPath, "utf8");

type WriteInput = {
  resourceId: string;
  partitionId: string;
  principalId: string;
  expectedResourceVersion: number;
  expectedPolicyRevision: number;
  sessionId: string;
  decisionDeadlineMs: number;
  value: string;
};

type PolicyInput = {
  commandId: string;
  partitionId: string;
  actorPrincipalId: string;
  subjectPrincipalId: string;
  permissionKey: string;
  operation: "grant" | "deny" | "revoke";
  expectedRevision: number;
  sessionId: string;
  nowMs: number;
  decisionDeadlineMs: number;
};

describe("host D1 SQL guard (SQLite statement semantics only)", () => {
  let db: Database;

  beforeEach(() => {
    db = new Database(":memory:");
    db.exec(migration);
    db.exec(`
      CREATE TABLE host_active_session (
        session_id TEXT PRIMARY KEY,
        principal_id TEXT NOT NULL,
        partition_id TEXT NOT NULL,
        expires_at_ms INTEGER NOT NULL,
        revoked_at_ms INTEGER
      );
      CREATE TABLE host_partition_membership (
        principal_id TEXT NOT NULL,
        partition_id TEXT NOT NULL,
        role TEXT NOT NULL,
        PRIMARY KEY (principal_id, partition_id)
      );
      INSERT INTO host_partition_membership VALUES ('alice', 'tenant-a', 'administrator');
      INSERT INTO host_partition_membership VALUES ('bob', 'tenant-b', 'administrator');
      INSERT INTO host_active_session VALUES ('session-a', 'alice', 'tenant-a', CAST(unixepoch('subsec') * 1000 AS INTEGER) + 3600000, NULL);
      INSERT INTO host_active_session VALUES ('session-b', 'bob', 'tenant-b', CAST(unixepoch('subsec') * 1000 AS INTEGER) + 3600000, NULL);
      INSERT INTO partition_policy_revision VALUES ('tenant-a', 3);
      INSERT INTO partition_policy_revision VALUES ('tenant-b', 7);
      INSERT INTO protected_resource VALUES ('doc-a', 'tenant-a', 'alice', 'initial', 4);
      INSERT INTO protected_resource VALUES ('doc-b', 'tenant-b', 'bob', 'other', 9);
    `);
  });

  afterEach(() => db.close());

  function write(input: WriteInput) {
    return db.query(protectedResourceWriteSql).run(...protectedResourceWriteBindings(input));
  }

  function command(input: PolicyInput) {
    return db.query(policyCommandInsertSql).run(...policyCommandInsertBindings({
      ...input,
      recordedAtMs: input.nowMs,
    }));
  }

  const baseWrite = (): WriteInput => ({
    resourceId: "doc-a",
    partitionId: "tenant-a",
    principalId: "alice",
    expectedResourceVersion: 4,
    expectedPolicyRevision: 3,
    sessionId: "session-a",
    decisionDeadlineMs: (db.query("SELECT CAST(unixepoch('subsec') * 1000 AS INTEGER) + 60000 AS value").get() as { value: number }).value,
    value: "changed",
  });

  const baseCommand = (overrides: Partial<PolicyInput> = {}): PolicyInput => ({
    commandId: "command-1",
    partitionId: "tenant-a",
    actorPrincipalId: "alice",
    subjectPrincipalId: "alice",
    permissionKey: "document:read",
    operation: "grant",
    expectedRevision: 3,
    sessionId: "session-a",
    nowMs: 1000,
    decisionDeadlineMs: (db.query("SELECT CAST(unixepoch('subsec') * 1000 AS INTEGER) + 60000 AS value").get() as { value: number }).value,
    ...overrides,
  });

  test("allows a protected write when session, deadline, policy revision, and resource version match", () => {
    expect(write(baseWrite()).changes).toBe(1);
    expect(db.query("SELECT value, version FROM protected_resource WHERE resource_id='doc-a'").get()).toEqual({ value: "changed", version: 5 });
  });

  test("stale authorization revision changes no resource row", () => {
    expect(write({ ...baseWrite(), expectedPolicyRevision: 2 }).changes).toBe(0);
    expect(db.query("SELECT value, version FROM protected_resource WHERE resource_id='doc-a'").get()).toEqual({ value: "initial", version: 4 });
  });

  test("stale resource version changes no resource row", () => {
    expect(write({ ...baseWrite(), expectedResourceVersion: 3 }).changes).toBe(0);
    expect(db.query("SELECT value, version FROM protected_resource WHERE resource_id='doc-a'").get()).toEqual({ value: "initial", version: 4 });
  });

  test.each([
    ["revoked", "UPDATE host_active_session SET revoked_at_ms=900 WHERE session_id='session-a'", 1000],
    ["expired", "UPDATE host_active_session SET expires_at_ms=1000 WHERE session_id='session-a'", 1000],
  ])("%s session changes no resource row", (_label, revokeSql, nowMs) => {
    db.exec(revokeSql);
    expect(write(baseWrite()).changes).toBe(0);
    expect(db.query("SELECT value, version FROM protected_resource WHERE resource_id='doc-a'").get()).toEqual({ value: "initial", version: 4 });
  });

  test("execution clock rejects a session that expired after the caller's sampled time", () => {
    const expiredAt = db.query("SELECT CAST(unixepoch('subsec') * 1000 AS INTEGER) AS value").get() as { value: number };
    const staleSample = expiredAt.value - 60_000;
    db.query("UPDATE host_active_session SET expires_at_ms = ? WHERE session_id = 'session-a'").run(expiredAt.value - 1);
    expect(staleSample).toBeLessThan(expiredAt.value - 1);
    expect(write({ ...baseWrite(), decisionDeadlineMs: expiredAt.value + 10_000 }).changes).toBe(0);
    expect(db.query("SELECT value, version FROM protected_resource WHERE resource_id='doc-a'").get()).toEqual({ value: "initial", version: 4 });
  });

  test("execution clock rejects a decision that expired after the caller's sampled time", () => {
    const expiredAt = db.query("SELECT CAST(unixepoch('subsec') * 1000 AS INTEGER) AS value").get() as { value: number };
    const staleSample = expiredAt.value - 60_000;
    expect(staleSample).toBeLessThan(expiredAt.value - 1);
    expect(write({ ...baseWrite(), decisionDeadlineMs: expiredAt.value - 1 }).changes).toBe(0);
    expect(db.query("SELECT value, version FROM protected_resource WHERE resource_id='doc-a'").get()).toEqual({ value: "initial", version: 4 });
  });

  test("grant and deny coexist, and revoke removes only the grant", () => {
    expect(command(baseCommand()).changes).toBe(1);
    expect(command(baseCommand({ commandId: "command-2", operation: "deny", expectedRevision: 4 })).changes).toBe(1);
    expect(db.query("SELECT effect FROM authorization_fact WHERE partition_id='tenant-a' AND subject_principal_id='alice' AND permission_key='document:read' ORDER BY effect").all()).toEqual([{ effect: "deny" }, { effect: "grant" }]);
    expect(db.query("SELECT revision FROM partition_policy_revision WHERE partition_id='tenant-a'").get()).toEqual({ revision: 5 });

    expect(command(baseCommand({ commandId: "command-3", operation: "revoke", expectedRevision: 5 })).changes).toBe(1);
    expect(db.query("SELECT effect FROM authorization_fact WHERE partition_id='tenant-a' AND subject_principal_id='alice' AND permission_key='document:read'").all()).toEqual([{ effect: "deny" }]);
    expect(db.query("SELECT revision FROM partition_policy_revision WHERE partition_id='tenant-a'").get()).toEqual({ revision: 6 });
    expect(db.query("SELECT count(*) AS count FROM policy_audit").get()).toEqual({ count: 3 });
  });

  test("deny is stored as a fact, not evaluated as a decision", () => {
    expect(command(baseCommand({ operation: "deny" })).changes).toBe(1);
    expect(db.query("SELECT effect FROM authorization_fact WHERE permission_key='document:read'").get()).toEqual({ effect: "deny" });
  });

  test("stale policy command changes no fact, revision, command, or audit row", () => {
    expect(command(baseCommand({ expectedRevision: 2 })).changes).toBe(0);
    expect(db.query("SELECT count(*) AS count FROM authorization_fact").get()).toEqual({ count: 0 });
    expect(db.query("SELECT revision FROM partition_policy_revision WHERE partition_id='tenant-a'").get()).toEqual({ revision: 3 });
    expect(db.query("SELECT count(*) AS count FROM policy_command").get()).toEqual({ count: 0 });
    expect(db.query("SELECT count(*) AS count FROM policy_audit").get()).toEqual({ count: 0 });
  });

  test.each([
    ["revoked session", "UPDATE host_active_session SET revoked_at_ms=900 WHERE session_id='session-a'", 1000, 2000],
    ["expired session", "UPDATE host_active_session SET expires_at_ms=1000 WHERE session_id='session-a'", 1000, 2000],
    ["expired decision", "SELECT 1", 2000, 2000],
  ])("rejects a policy command with %s without partial effects", (_label, setupSql, nowMs, deadlineMs) => {
    db.exec(setupSql);
    expect(command(baseCommand({ nowMs, decisionDeadlineMs: deadlineMs })).changes).toBe(0);
    expect(db.query("SELECT count(*) AS count FROM authorization_fact").get()).toEqual({ count: 0 });
    expect(db.query("SELECT revision FROM partition_policy_revision WHERE partition_id='tenant-a'").get()).toEqual({ revision: 3 });
    expect(db.query("SELECT count(*) AS count FROM policy_command").get()).toEqual({ count: 0 });
    expect(db.query("SELECT count(*) AS count FROM policy_audit").get()).toEqual({ count: 0 });
  });

  test("policy command cannot use a session from another partition or actor", () => {
    expect(command(baseCommand({ sessionId: "session-b", actorPrincipalId: "bob", partitionId: "tenant-a" })).changes).toBe(0);
    expect(command(baseCommand({ sessionId: "session-a", actorPrincipalId: "bob" })).changes).toBe(0);
    expect(db.query("SELECT revision FROM partition_policy_revision WHERE partition_id='tenant-a'").get()).toEqual({ revision: 3 });
    expect(db.query("SELECT count(*) AS count FROM policy_audit").get()).toEqual({ count: 0 });
  });

  test("direct stale command insert aborts before changing facts, revision, or audit", () => {
    expect(() => db.query(`
      INSERT INTO policy_command (
        command_id, partition_id, actor_principal_id, subject_principal_id,
        permission_key, operation, expected_revision, decision_deadline_ms,
        now_ms, session_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("raw-stale", "tenant-a", "alice", "alice", "document:read", "grant", 2, (db.query("SELECT CAST(unixepoch('subsec') * 1000 AS INTEGER) + 60000 AS value").get() as { value: number }).value, 1000, "session-a")).toThrow();
    expect(db.query("SELECT count(*) AS count FROM authorization_fact").get()).toEqual({ count: 0 });
    expect(db.query("SELECT revision FROM partition_policy_revision WHERE partition_id='tenant-a'").get()).toEqual({ revision: 3 });
    expect(db.query("SELECT count(*) AS count FROM policy_command").get()).toEqual({ count: 0 });
    expect(db.query("SELECT count(*) AS count FROM policy_audit").get()).toEqual({ count: 0 });
  });

  test("direct command insert aborts when its decision deadline expired after the sampled time", () => {
    const expiredAt = db.query("SELECT CAST(unixepoch('subsec') * 1000 AS INTEGER) AS value").get() as { value: number };
    const recordedAtMs = expiredAt.value - 60_000;
    const decisionDeadlineMs = expiredAt.value - 1;
    expect(recordedAtMs).toBeLessThan(decisionDeadlineMs);
    expect(() => db.query(`
      INSERT INTO policy_command (
        command_id, partition_id, actor_principal_id, subject_principal_id,
        permission_key, operation, expected_revision, decision_deadline_ms,
        now_ms, session_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run("raw-expired", "tenant-a", "alice", "alice", "document:read", "grant", 3, decisionDeadlineMs, recordedAtMs, "session-a")).toThrow();
    expect(db.query("SELECT count(*) AS count FROM authorization_fact").get()).toEqual({ count: 0 });
    expect(db.query("SELECT revision FROM partition_policy_revision WHERE partition_id='tenant-a'").get()).toEqual({ revision: 3 });
    expect(db.query("SELECT count(*) AS count FROM policy_command").get()).toEqual({ count: 0 });
    expect(db.query("SELECT count(*) AS count FROM policy_audit").get()).toEqual({ count: 0 });
  });

  test("audit insertion failure rolls back command, fact, and revision", () => {
    db.exec(`CREATE TRIGGER reject_audit BEFORE INSERT ON policy_audit BEGIN SELECT RAISE(ABORT, 'injected audit failure'); END;`);
    expect(() => command(baseCommand())).toThrow("injected audit failure");
    expect(db.query("SELECT count(*) AS count FROM authorization_fact").get()).toEqual({ count: 0 });
    expect(db.query("SELECT revision FROM partition_policy_revision WHERE partition_id='tenant-a'").get()).toEqual({ revision: 3 });
    expect(db.query("SELECT count(*) AS count FROM policy_command").get()).toEqual({ count: 0 });
    expect(db.query("SELECT count(*) AS count FROM policy_audit").get()).toEqual({ count: 0 });
  });

  test("principal or partition mismatch cannot read-modify another protected row", () => {
    expect(write({ ...baseWrite(), resourceId: "doc-b", partitionId: "tenant-b", principalId: "alice", expectedPolicyRevision: 7, expectedResourceVersion: 9 }).changes).toBe(0);
    expect(write({ ...baseWrite(), resourceId: "doc-b", partitionId: "tenant-a", expectedResourceVersion: 9 }).changes).toBe(0);
    expect(db.query("SELECT value, version FROM protected_resource WHERE resource_id='doc-b'").get()).toEqual({ value: "other", version: 9 });
  });

  test("command IDs cannot be replayed for a second mutation", () => {
    expect(command(baseCommand()).changes).toBe(1);
    expect(() => command(baseCommand({ expectedRevision: 4, operation: "deny" }))).toThrow();
    expect(db.query("SELECT revision FROM partition_policy_revision WHERE partition_id='tenant-a'").get()).toEqual({ revision: 4 });
    expect(db.query("SELECT effect FROM authorization_fact WHERE permission_key='document:read'").get()).toEqual({ effect: "grant" });
    expect(db.query("SELECT count(*) AS count FROM policy_audit").get()).toEqual({ count: 1 });
  });

  test("unknown policy operations are rejected by the schema", () => {
    expect(() => command(baseCommand({ operation: "unsupported" as PolicyInput["operation"] }))).toThrow();
  });
});
