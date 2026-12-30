import assert from "node:assert/strict";
import test from "node:test";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runLiveAcceptance, validateFixtures, validateLiveTarget } from "../../acceptance/tanstack-start/template/scripts/accept-live.mjs";
import { deploymentBuildInvocation, validateDeploymentConfig } from "../../acceptance/tanstack-start/template/scripts/build-deployment.mjs";

const fixtures = {
  sentinel: "MIZAN_TANSTACK_LIVE_FIXTURES_V1",
  partition: "sample-projects",
  accounts: {
    administrator: account("administrator", "mizan-live-administrator-record", "projects.manage"),
    member: account("member", "mizan-live-member-record", "projects.read"),
    target: account("target", "mizan-live-target-record", "projects.read"),
  },
  outsider: { subjectId: "subject-outsider" },
  otherPartitionResource: { id: "mizan-live-other-partition-record", value: "Live other-partition fixture baseline", version: 1, ownerSubjectId: "subject-administrator", partitionId: "sample-other" },
};

function account(name, id, permission) {
  return {
    email: `${name}@example.test`, password: "synthetic-live-password",
    subjectId: `subject-${name}`,
    resource: { id, value: `Live ${name} fixture baseline`, version: 1 },
    writeValue: `Live ${name} acceptance update`,
    permissions: permission === "projects.manage"
      ? { manage: permission, read: "projects.read", write: "allowed" }
      : { read: permission, write: name === "member" ? "grant-and-deny" : "denied" },
  };
}

function response(status, body = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

test("deployment config rejects absent or unsafe target fields", () => {
  const configPath = resolve(process.cwd(), "acceptance/tanstack-start/template/wrangler.test.json");
  assert.throws(() => validateDeploymentConfig({}, "relative.json"), /TARGET_CONFIG_ABSOLUTE_PATH_REQUIRED/);
  const config = {
    name: "mizan-tanstack-acceptance-test", main: "@tanstack/react-start/server-entry",
    compatibility_date: "2026-12-01", compatibility_flags: ["nodejs_compat"], assets: { binding: "ASSETS", directory: "dist/client" },
    d1_databases: [{ binding: "DB", database_name: "mizan-tanstack-acceptance-test", database_id: "123e4567-e89b-42d3-a456-426614174000" }],
    vars: { PUBLIC_BASE_URL: "https://mizan-tanstack-acceptance-test.test.workers.dev", TRUSTED_ORIGIN: "https://mizan-tanstack-acceptance-test.test.workers.dev", APP_PARTITION_KEY: "sample-projects" },
  };
  assert.equal(validateDeploymentConfig(config, configPath).origin, config.vars.PUBLIC_BASE_URL);
  assert.throws(() => validateDeploymentConfig({ ...config, name: "wrong-worker" }, configPath), /TARGET_WORKER_NAME_INVALID/);
  assert.throws(() => validateDeploymentConfig({ ...config, r2_buckets: [] }, configPath), /TARGET_CONFIG_UNSUPPORTED_FIELD/);
});

test("deployment invocation selects installed Vite and strips Cloudflare credentials", () => {
  const configPath = fileURLToPath(new URL("../../acceptance/tanstack-start/template/wrangler.test.json", import.meta.url));
  const invocation = deploymentBuildInvocation(configPath, {
    execPath: "/trusted/node", environment: {
      PATH: "trusted path", CLOUDFLARE_API_TOKEN: "synthetic secret", CF_API_KEY: "synthetic key",
      cloudflare_email: "synthetic identity", MIZAN_ACCEPTANCE_WRANGLER_CONFIG: "untrusted inherited path",
    },
  });
  assert.equal(invocation.executable, "/trusted/node");
  assert.deepEqual(invocation.args, [resolve(invocation.options.cwd, "node_modules/vite/bin/vite.js"), "build"]);
  assert.equal(invocation.options.cwd, resolve(configPath, ".."));
  assert.equal(invocation.options.env.MIZAN_ACCEPTANCE_WRANGLER_CONFIG, configPath);
  assert.equal(invocation.options.env.WRANGLER_SEND_METRICS, "false");
  assert.equal(invocation.options.env.PATH, "trusted path");
  assert.equal(Object.keys(invocation.options.env).some((key) => /^(?:CLOUDFLARE_|CF_)/i.test(key)), false);
});

test("live target and fixtures reject missing origin, non-HTTPS target, and unsafe fixture shape", () => {
  assert.throws(() => validateLiveTarget(undefined, "/tmp/fixtures.json"), /LIVE_ORIGIN_REQUIRED/);
  assert.throws(() => validateLiveTarget("http://localhost:3000", "/tmp/fixtures.json"), /LIVE_ORIGIN_INVALID/);
  assert.throws(() => validateLiveTarget("https://example.com", "/tmp/fixtures.json"), /LIVE_ORIGIN_INVALID/);
  assert.throws(() => validateLiveTarget("https://mizan-tanstack-acceptance-test.test.workers.dev", "fixtures.json"), /LIVE_FIXTURE_ABSOLUTE_PATH_REQUIRED/);
  assert.throws(() => validateFixtures({ ...fixtures, sentinel: "" }), /LIVE_FIXTURE_SENTINEL_OR_PARTITION_INVALID/);
  assert.throws(() => validateFixtures({ ...fixtures, partition: "other" }), /LIVE_FIXTURE_SENTINEL_OR_PARTITION_INVALID/);
  assert.throws(() => validateFixtures({ ...fixtures, extra: "not allowed" }), /LIVE_FIXTURE_SENTINEL_OR_PARTITION_INVALID/);
});

test("live runner rejects missing target or invalid fixture before the injected fetch runs", async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; return response(200); };
  await assert.rejects(runLiveAcceptance({ origin: undefined, fixtures, fetchImpl }), /LIVE_ORIGIN_REQUIRED/);
  await assert.rejects(runLiveAcceptance({ origin: "https://mizan-tanstack-acceptance-test.test.workers.dev", fixtures: { ...fixtures, sentinel: "bad" }, fetchImpl }), /LIVE_FIXTURE_SENTINEL_OR_PARTITION_INVALID/);
  const { outsider: _outsider, ...incompleteFixtures } = fixtures;
  await assert.rejects(runLiveAcceptance({ origin: "https://mizan-tanstack-acceptance-test.test.workers.dev", fixtures: incompleteFixtures, fetchImpl }), /LIVE_FIXTURE_OUTSIDER_INVALID/);
  assert.equal(calls, 0);
});

test("missing CLI arguments exit before Vite or fetch can run", () => {
  const directory = mkdtempSync(join(tmpdir(), "mizan-cli-boundary-"));
  const marker = join(directory, "unexpected-work");
  const preload = join(directory, "guard.mjs");
  writeFileSync(preload, `import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { writeFileSync } from 'node:fs';
const unexpected = () => { writeFileSync(${JSON.stringify(marker)}, 'unexpected work'); throw new Error('CLI_BOUNDARY_WORK'); };
childProcess.spawnSync = unexpected;
syncBuiltinESMExports();
globalThis.fetch = unexpected;
`);
  const runtime = process.execPath;
  const preloadArgs = process.versions.bun ? ["--preload", preload] : ["--import", pathToFileURL(preload).href];
  try {
    for (const [script, args] of [["build-deployment.mjs", []], ["accept-live.mjs", []], ["accept-live.mjs", ["https://mizan-tanstack-acceptance-test.test.workers.dev"]]]) {
      const path = fileURLToPath(new URL(`../../acceptance/tanstack-start/template/scripts/${script}`, import.meta.url));
      const result = spawnSync(runtime, [...preloadArgs, path, ...args], { encoding: "utf8", timeout: 10_000 });
      assert.ifError(result.error);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /USAGE:/);
      assert.equal(existsSync(marker), false);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("live runner rejects an oversized valid JSON body before using its content", async () => {
  let calls = 0;
  const body = JSON.stringify({ error: "Sign in to access projects." }) + " ".repeat(65_536);
  await assert.rejects(runLiveAcceptance({
    origin: "https://mizan-tanstack-acceptance-test.test.workers.dev", fixtures,
    fetchImpl: async () => { calls++; return new Response(body, { status: 401 }); },
  }), /LIVE_ANONYMOUS_RESPONSE_INVALID/);
  assert.equal(calls, 1);
});

test("live runner stops on redirects and never follows them", async () => {
  let calls = 0;
  await assert.rejects(runLiveAcceptance({
    origin: "https://mizan-tanstack-acceptance-test.test.workers.dev", fixtures,
    fetchImpl: async (_request, options) => { calls++; assert.equal(options.redirect, "manual"); return response(302); },
  }), /LIVE_REDIRECT_REJECTED/);
  assert.equal(calls, 1);
});

test("live runner exercises the full bounded protocol with isolated cookies and revoked writes", async () => {
  const records = new Map(Object.entries(fixtures.accounts).map(([role, entry]) => [role, structuredClone(entry.resource)]));
  const otherPartitionRecord = structuredClone(fixtures.otherPartitionResource);
  const audit = [];
  const observed = new Set();
  let revision = 1;
  let granted = false;
  const memberEffects = new Set();
  let signedOut = false;
  let deniedAfterRevoke = false;
  const baselineReads = new Set();
  const fakeFetch = async (url, options) => {
    assert.equal(options.redirect, "manual");
    const cookie = options.headers.get("Cookie") ?? "";
    const cookiePairs = new Map(cookie.split(";").map((part) => {
      const separator = part.indexOf("=");
      return [part.slice(0, separator).trim(), part.slice(separator + 1).trim()];
    }));
    const role = Object.keys(fixtures.accounts).find((candidate) => cookiePairs.get(`actor-${candidate}`) === "synthetic");
    if (role) {
      if (cookiePairs.get("better-auth.session_token") !== `synthetic-${role}`) return response(401);
      for (const other of Object.keys(fixtures.accounts).filter((candidate) => candidate !== role)) assert.equal(cookiePairs.has(`actor-${other}`), false);
    }
    if (url.pathname === "/api/auth/sign-in/email") {
      const body = JSON.parse(options.body);
      const entry = Object.entries(fixtures.accounts).find(([, account]) => account.email === body.email);
      assert(entry);
      const [name] = entry;
      if (body.password !== fixtures.accounts[name].password) return response(401);
      const result = response(200, { user: { id: fixtures.accounts[name].subjectId } });
      result.headers.append("Set-Cookie", `better-auth.session_token=synthetic-${name}; Path=/; HttpOnly; Secure`);
      result.headers.append("Set-Cookie", `actor-${name}=synthetic; Path=/; Secure`);
      return result;
    }
    if (url.pathname === "/api/auth/sign-out") {
      if (role !== "administrator" || cookiePairs.get("better-auth.session_token") !== "synthetic-administrator") return response(401);
      signedOut = true;
      return response(200);
    }
    if (options.method === "PATCH") assert.equal(baselineReads.size, 3, "All fixture baselines must be checked before any protected write request");
    if (!role || signedOut && role === "administrator") return response(401, { error: "Sign in to access projects." });
    if (url.pathname === "/api/policy") {
      if (options.method === "GET") return role === "administrator" ? response(200, { partitionId: fixtures.partition, audit }) : response(403);
      if (role !== "administrator") { observed.add("nonadmin-management-denied"); return response(403); }
      const input = JSON.parse(options.body);
      if (input.subjectId === fixtures.outsider.subjectId) { observed.add("outsider-management-hidden"); return response(404); }
      assert.equal([fixtures.accounts.target.subjectId, fixtures.accounts.member.subjectId].includes(input.subjectId), true);
      if (input.subjectId === fixtures.accounts.member.subjectId) memberEffects.add(input.operation);
      else granted = input.operation === "grant";
      audit.unshift({ actorId: fixtures.accounts.administrator.subjectId, targetId: input.subjectId, permission: "projects.write", operation: input.operation, revision: ++revision, recordedAt: Date.now() });
      return response(200, { revision, operation: input.operation, subjectId: input.subjectId, permission: input.permission });
    }
    if (options.method === "PATCH") {
      const body = JSON.parse(options.body);
      if (url.pathname === `/api/records/${otherPartitionRecord.id}`) { observed.add("partition-write-hidden"); return response(404); }
      if (url.pathname !== `/api/records/${records.get(role).id}`) return response(404);
      if (role === "member") assert.deepEqual([...memberEffects].sort(), ["deny", "grant"]);
      if (role === "member" && memberEffects.has("deny") || role === "target" && !granted) {
        if (role === "member") observed.add("grant-plus-denial-rejected");
        if (role === "target" && audit[0]?.operation === "revoke") deniedAfterRevoke = true;
        return response(403);
      }
      assert.equal(body.version, records.get(role).version);
      records.set(role, { ...records.get(role), value: body.value, version: body.version + 1 });
      return response(200, records.get(role));
    }
    baselineReads.add(role);
    if (url.searchParams.has("partitionId")) {
      assert.notEqual(url.searchParams.get("principalId"), fixtures.accounts[role].subjectId, "The principal override must differ from the authenticated principal");
      observed.add("partition-override-ignored");
    }
    return response(200, { partitionId: fixtures.partition, principalId: fixtures.accounts[role].subjectId, records: [records.get(role)] });
  };
  const result = await runLiveAcceptance({ origin: "https://mizan-tanstack-acceptance-test.test.workers.dev", fixtures, fetchImpl: fakeFetch });
  assert.equal(result.httpScenariosPassed, true);
  assert.equal(result.liveAcceptanceComplete, false);
  assert.equal(result.requests <= 40, true);
  assert.match(result.proof, /same-deployed-D1 before\/after verification/);
  assert.equal(deniedAfterRevoke, true);
  for (const scenario of ["partition-override-ignored", "partition-write-hidden", "grant-plus-denial-rejected", "nonadmin-management-denied", "outsider-management-hidden"]) assert.equal(observed.has(scenario), true, `Missing protocol scenario: ${scenario}`);
  assert.deepEqual(otherPartitionRecord, fixtures.otherPartitionResource);
  assert.equal(records.get("member").value, fixtures.accounts.member.resource.value);
  for (const corruptField of ["revision", "recordedAt", "signoutCookie", "setupConfirmation"]) {
    for (const [role, entry] of Object.entries(fixtures.accounts)) records.set(role, structuredClone(entry.resource));
    audit.length = 0;
    revision = 1;
    granted = false;
    memberEffects.clear();
    signedOut = false;
    baselineReads.clear();
    await assert.rejects(runLiveAcceptance({
      origin: "https://mizan-tanstack-acceptance-test.test.workers.dev", fixtures,
      fetchImpl: async (url, options) => {
        if (corruptField === "signoutCookie" && url.pathname === "/api/auth/sign-out") {
          const headers = new Headers(options.headers);
          headers.set("Cookie", headers.get("Cookie").replace("better-auth.session_token=synthetic-administrator", "better-auth.session_token=synthetic-administrator-extra"));
          return fakeFetch(url, { ...options, headers });
        }
        const result = await fakeFetch(url, options);
        if (corruptField === "setupConfirmation" && url.pathname === "/api/policy" && options.method === "POST" && JSON.parse(options.body).subjectId === fixtures.accounts.member.subjectId) return response(200, {});
        if (!["signoutCookie", "setupConfirmation"].includes(corruptField) && url.pathname === "/api/policy" && options.method === "GET" && audit[0]?.operation === "revoke") {
          const body = await result.json();
          body.audit[0][corruptField] = -1;
          return response(200, body);
        }
        return result;
      },
    }), corruptField === "signoutCookie" ? /LIVE_SIGNOUT_REJECTED/ : corruptField === "setupConfirmation" ? /LIVE_DENY_PRECEDENCE_SETUP_INVALID/ : /LIVE_GRANT_REVOKE_AUDIT_INVALID/);
  }
});

test("live runner enforces its request budget", async () => {
  let calls = 0;
  await assert.rejects(runLiveAcceptance({
    origin: "https://mizan-tanstack-acceptance-test.test.workers.dev", fixtures, requestLimit: 1,
    fetchImpl: async () => { calls++; return response(401, { error: "Sign in to access projects." }); },
  }), /LIVE_REQUEST_BUDGET_EXCEEDED/);
  assert.equal(calls, 1);
  await assert.rejects(runLiveAcceptance({
    origin: "https://mizan-tanstack-acceptance-test.test.workers.dev", fixtures, requestLimit: 0,
    fetchImpl: async () => { calls++; return response(401); },
  }), /LIVE_REQUEST_BUDGET_EXCEEDED/);
  assert.equal(calls, 1);
});
