import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { policyCommandInsertBindings, policyCommandInsertSql } from "../../acceptance/tanstack-start/template/src/server/guard-statements";

const migration = readFileSync(join(import.meta.dir, "../../acceptance/tanstack-start/template/migrations/0001-authorization.sql"), "utf8");

describe("policy command membership guard", () => {
  let db: Database;
  beforeEach(() => {
    db = new Database(":memory:");
    db.exec(migration);
    db.exec(`
      CREATE TABLE host_active_session (
        session_id TEXT PRIMARY KEY, principal_id TEXT NOT NULL, partition_id TEXT NOT NULL,
        expires_at_ms INTEGER NOT NULL, revoked_at_ms INTEGER
      );
      CREATE TABLE host_partition_membership (
        principal_id TEXT NOT NULL, partition_id TEXT NOT NULL, role TEXT NOT NULL,
        PRIMARY KEY (principal_id, partition_id)
      );
      INSERT INTO host_active_session VALUES ('session-admin', 'admin', 'tenant-a', CAST(unixepoch('subsec') * 1000 AS INTEGER) + 60000, NULL);
      INSERT INTO host_active_session VALUES ('session-member', 'member', 'tenant-a', CAST(unixepoch('subsec') * 1000 AS INTEGER) + 60000, NULL);
      INSERT INTO host_partition_membership VALUES ('admin', 'tenant-a', 'administrator');
      INSERT INTO host_partition_membership VALUES ('member', 'tenant-a', 'member');
      INSERT INTO partition_policy_revision VALUES ('tenant-a', 4);
    `);
  });
  afterEach(() => db.close());

  function command(overrides: Partial<Parameters<typeof policyCommandInsertBindings>[0]> = {}) {
    const now = Date.now();
    return db.query(policyCommandInsertSql).run(...policyCommandInsertBindings({
      commandId: crypto.randomUUID(), partitionId: "tenant-a", actorPrincipalId: "admin",
      subjectPrincipalId: "member", permissionKey: "projects.write", operation: "grant",
      expectedRevision: 4, decisionDeadlineMs: now + 5000, recordedAtMs: now,
      sessionId: "session-admin", ...overrides,
    }));
  }

  test("administrator command requires a member target and atomically writes fact, revision, and audit", () => {
    expect(command().changes).toBe(1);
    expect(db.query("SELECT effect FROM authorization_fact").all()).toEqual([{ effect: "grant" }]);
    expect(db.query("SELECT revision FROM partition_policy_revision").get()).toEqual({ revision: 5 });
    expect(db.query("SELECT actor_principal_id, subject_principal_id, operation FROM policy_audit").all()).toEqual([
      { actor_principal_id: "admin", subject_principal_id: "member", operation: "grant" },
    ]);
  });

  test("RETURNING identifies the inserted command without counting trigger effects", () => {
    const now = Date.now();
    const input = {
      commandId: "returning-command", partitionId: "tenant-a", actorPrincipalId: "admin",
      subjectPrincipalId: "member", permissionKey: "projects.write", operation: "grant" as const,
      expectedRevision: 4, decisionDeadlineMs: now + 5000, recordedAtMs: now, sessionId: "session-admin",
    };
    const sql = `${policyCommandInsertSql} RETURNING command_id`;
    expect(db.query(sql).get(...policyCommandInsertBindings(input))).toEqual({ command_id: input.commandId });
    expect(db.query("SELECT count(*) AS count FROM policy_audit").get()).toEqual({ count: 1 });
    expect(db.query("SELECT revision FROM partition_policy_revision").get()).toEqual({ revision: 5 });
    expect(db.query(sql).get(...policyCommandInsertBindings({ ...input, commandId: "stale-command" }))).toBeNull();
    expect(db.query("SELECT count(*) AS count FROM policy_audit").get()).toEqual({ count: 1 });
  });

  test.each(["non-administrator", "non-member target"])("direct insert rejects %s before trigger effects", (scenario) => {
    if (scenario === "non-administrator") {
      db.exec("UPDATE host_partition_membership SET role = 'member' WHERE principal_id = 'admin'");
    }
    const now = Date.now();
    const input = {
      commandId: crypto.randomUUID(), partitionId: "tenant-a", actorPrincipalId: "admin",
      subjectPrincipalId: scenario === "non-member target" ? "outsider" : "member",
      permissionKey: "projects.write", operation: "grant" as const, expectedRevision: 4,
      decisionDeadlineMs: now + 5000, recordedAtMs: now, sessionId: "session-admin",
    };
    const directInsert = "INSERT INTO policy_command (command_id, partition_id, actor_principal_id, subject_principal_id, permission_key, operation, expected_revision, decision_deadline_ms, now_ms, session_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";
    expect(() => db.query(directInsert).run(...policyCommandInsertBindings(input).slice(0, 10))).toThrow(/policy command .* membership/);
    expect(db.query("SELECT count(*) AS count FROM authorization_fact").get()).toEqual({ count: 0 });
    expect(db.query("SELECT revision FROM partition_policy_revision").get()).toEqual({ revision: 4 });
    expect(db.query("SELECT count(*) AS count FROM policy_command").get()).toEqual({ count: 0 });
    expect(db.query("SELECT count(*) AS count FROM policy_audit").get()).toEqual({ count: 0 });
  });

  test("non-administrator and non-member target change no fact, revision, command, or audit", () => {
    const denied = command({ actorPrincipalId: "member", sessionId: "session-member" });
    expect(denied.changes).toBe(0);
    expect(command({ subjectPrincipalId: "outsider" }).changes).toBe(0);
    expect(db.query("SELECT count(*) AS count FROM authorization_fact").get()).toEqual({ count: 0 });
    expect(db.query("SELECT revision FROM partition_policy_revision").get()).toEqual({ revision: 4 });
    expect(db.query("SELECT count(*) AS count FROM policy_command").get()).toEqual({ count: 0 });
    expect(db.query("SELECT count(*) AS count FROM policy_audit").get()).toEqual({ count: 0 });
  });
});
