import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { policyCommandInsertBindings, policyCommandInsertSql } from "../../../acceptance/tanstack-start/template/src/server/guard-statements";

const template = join(import.meta.dir, "../../../acceptance/tanstack-start/template");
const migration = readFileSync(join(template, "migrations/0001-authorization.sql"), "utf8");
const hostMigration = readFileSync(join(template, "migrations/0002-host.sql"), "utf8");
const runtimePath = "../../../acceptance/tanstack-start/template/src/server/runtime";
const routePath = "../../../acceptance/tanstack-start/template/src/routes/api/records/$recordId";

type Race = "none" | "policy-revision" | "resource-version" | "membership";
type Statement = {
  sql: string;
  bindings: unknown[];
  bind(...values: unknown[]): Statement;
  all<T>(): Promise<{ results: T[] }>;
  first<T>(): Promise<T | null>;
  run(): Promise<{ meta: { changes: number } }>;
};

let db: Database;
let race: Race;
let hookRuns: number;
let attemptedGuardBindings: unknown[];
let activeSessionId: string;

const d1 = {
  prepare(sql: string): Statement {
    let bindings: unknown[] = [];
    return {
      sql,
      bindings,
      bind(...values) { bindings = values; this.bindings = values; return this; },
      async all<T>() { return { results: db.query(sql).all(...bindings) as T[] }; },
      async first<T>() { return (db.query(sql).get(...bindings) as T | null) ?? null; },
      async run() {
        if (sql.includes("UPDATE protected_resource")) {
          hookRuns += 1;
          attemptedGuardBindings = [...bindings];
          if (race === "policy-revision") {
            db.query("UPDATE partition_policy_revision SET revision = revision + 1 WHERE partition_id = 'tenant-a'").run();
          } else if (race === "resource-version") {
            db.query("UPDATE protected_resource SET value = 'competing update', version = version + 1 WHERE resource_id = 'doc-a'").run();
          } else if (race === "membership") {
            db.query("DELETE FROM host_partition_membership WHERE principal_id = 'alice' AND partition_id = 'tenant-a'").run();
          }
        }
        const result = db.query(sql).run(...bindings);
        return { meta: { changes: result.changes } };
      },
    };
  },
};

mock.module(runtimePath, () => ({
  requestD1Session: () => d1,
  requestServices: () => ({
    partitionId: "tenant-a",
    auth: { api: { getSession: async () => ({
      user: { id: "alice" },
      session: { token: activeSessionId },
    }) } },
  }),
  hasTrustedOrigin: () => true,
}));
mock.module("@tanstack/react-router", () => ({
  createFileRoute: (_path: string) => (options: unknown) => ({ options }),
}));

const routeModule = await import(routePath);
const policyModule = await import("../../../acceptance/tanstack-start/template/src/routes/api/policy/index");
const getAudit = policyModule.Route.options.server.handlers.GET as (input: { request: Request }) => Promise<Response>;
const patch = routeModule.Route.options.server.handlers.PATCH as (input: {
  request: Request;
  params: { recordId: string };
}) => Promise<Response>;

describe("record PATCH concurrency interleavings (test-owned SQLite; actual route and Mizan)", () => {
  beforeEach(() => {
    db = new Database(":memory:");
    db.exec(migration);
    db.exec(hostMigration);
    db.exec(`
      INSERT INTO "user" (id, name, email, createdAt, updatedAt) VALUES ('alice', 'Fixture Alice', 'alice@example.test', 0, 0);
      INSERT INTO host_partition_membership VALUES ('alice', 'tenant-a', 'member');
      INSERT INTO partition_policy_revision VALUES ('tenant-a', 3);
      INSERT INTO authorization_fact VALUES ('tenant-a', 'alice', 'projects.read', 'grant');
      INSERT INTO authorization_fact VALUES ('tenant-a', 'alice', 'projects.write', 'grant');
      INSERT INTO protected_resource VALUES ('doc-a', 'tenant-a', 'alice', 'initial', 4);
    `);
    activeSessionId = "session-a";
    const expiry = Date.now() + 3_600_000;
    db.query('INSERT INTO "session" (id, token, userId, expiresAt, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)')
      .run("auth-session-a", activeSessionId, "alice", expiry, 0, 0);
    race = "none";
    hookRuns = 0;
    attemptedGuardBindings = [];
  });

  afterEach(() => db.close());

  async function sendPatch(value: string, version = 4) {
    return patch({
      request: new Request("https://app.example.test/api/records/doc-a", {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: "session=session-a", origin: "https://app.example.test" },
        body: JSON.stringify({ value, version }),
      }),
      params: { recordId: "doc-a" },
    });
  }

  test("allows the control write through the actual HTTP handler", async () => {
    const response = await sendPatch("authorized update");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: "doc-a", value: "authorized update", version: 5 });
    expect(db.query("SELECT value, version FROM protected_resource WHERE resource_id='doc-a'").get()).toEqual({ value: "authorized update", version: 5 });
    expect(hookRuns).toBe(1);
    expect(attemptedGuardBindings[4]).toBe(4);
    expect(attemptedGuardBindings[5]).toBe(3);
  });

  test("negative resource version is malformed and changes no row", async () => {
    const response = await sendPatch("invalid version update", -1);
    expect(response.status).toBe(400);
    expect(hookRuns).toBe(0);
    expect(db.query("SELECT value, version FROM protected_resource WHERE resource_id='doc-a'").get()).toEqual({ value: "initial", version: 4 });
  });

  test("membership removal invalidates the real active-session view at the write boundary", async () => {
    race = "membership";
    const response = await sendPatch("write after membership removal");
    expect(response.status).toBe(409);
    expect(hookRuns).toBe(1);
    expect(db.query('SELECT count(*) AS count FROM "session" WHERE token = ? AND expiresAt > ?').get(activeSessionId, Date.now())).toEqual({ count: 1 });
    expect(db.query("SELECT count(*) AS count FROM host_active_session").get()).toEqual({ count: 0 });
    expect(db.query("SELECT revision FROM partition_policy_revision WHERE partition_id='tenant-a'").get()).toEqual({ revision: 3 });
    expect(db.query("SELECT value, version FROM protected_resource WHERE resource_id='doc-a'").get()).toEqual({ value: "initial", version: 4 });
  });

  test("audit GET returns the newest 50 of 51 historical commands", async () => {
    db.exec("UPDATE host_partition_membership SET role = 'administrator' WHERE principal_id = 'alice'");
    db.exec("INSERT INTO authorization_fact VALUES ('tenant-a', 'alice', 'projects.manage', 'grant')");
    const now = Date.now();
    const recordedAt = now - 1000;
    for (let index = 0; index < 51; index += 1) {
      const result = db.query(policyCommandInsertSql).run(...policyCommandInsertBindings({
        commandId: `history-${index}`, partitionId: "tenant-a", actorPrincipalId: "alice", subjectPrincipalId: "alice",
        permissionKey: "projects.read", operation: "grant", expectedRevision: 3 + index,
        decisionDeadlineMs: now + 60_000, recordedAtMs: recordedAt + index, sessionId: activeSessionId,
      }));
      expect(result.changes).toBe(1);
    }
    const response = await getAudit({ request: new Request("https://app.example.test/api/policy") });
    expect(response.status).toBe(200);
    const body = await response.json() as { audit: Array<{ revision: number; recordedAt: number }> };
    expect(body.audit).toHaveLength(50);
    expect(body.audit.map((row) => row.revision)).toEqual(Array.from({ length: 50 }, (_, index) => 54 - index));
    expect(body.audit.map((row) => row.recordedAt)).toEqual(Array.from({ length: 50 }, (_, index) => recordedAt + 50 - index));
    expect(db.query("SELECT count(*) AS count FROM policy_audit").get()).toEqual({ count: 51 });
  });

  test.each([
    ["CON-01 policy revision", "policy-revision", "revision"],
    ["CON-02 resource version", "resource-version", "resource"],
  ] as const)("%s returns HTTP 409 after the deterministic write-boundary interleave", async (_label, interleave, changedState) => {
    race = interleave;
    const response = await sendPatch("stale authorized update");
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "Authorization or project state changed. Refresh and retry." });
    expect(hookRuns).toBe(1);
    expect(attemptedGuardBindings[4]).toBe(4);
    expect(attemptedGuardBindings[5]).toBe(3);

    if (changedState === "revision") {
      expect(db.query("SELECT revision FROM partition_policy_revision WHERE partition_id='tenant-a'").get()).toEqual({ revision: 4 });
      expect(db.query("SELECT value, version FROM protected_resource WHERE resource_id='doc-a'").get()).toEqual({ value: "initial", version: 4 });
    } else {
      expect(db.query("SELECT value, version FROM protected_resource WHERE resource_id='doc-a'").get()).toEqual({ value: "competing update", version: 5 });
      expect(db.query("SELECT revision FROM partition_policy_revision WHERE partition_id='tenant-a'").get()).toEqual({ revision: 3 });
    }
  });
});
