import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const wranglerCli = join(root, "node_modules", "wrangler", "bin", "wrangler.js");
const generatedConfigPath = join(root, "dist", "server", "wrangler.json");
const generatedConfig = JSON.parse(readFileSync(generatedConfigPath, "utf8"));
let origin = generatedConfig.vars?.PUBLIC_BASE_URL;
let trustedOrigin = generatedConfig.vars?.TRUSTED_ORIGIN;
if (!origin || origin !== trustedOrigin) throw new Error("Worker public and trusted origins must match.");
const url = new URL(origin);
if (url.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(url.hostname)) {
  throw new Error("Local acceptance only allows an HTTP loopback origin.");
}
let port = Number(url.port || 80);
const logDirectory = join(root, ".scratch");
const responseLogPath = join(logDirectory, "acceptance-local-response.log");
const diagnosticsLogPath = join(logDirectory, "acceptance-local-diagnostics.log");
const diagnosticsEnabled = process.argv.includes("--local-diagnostics");
const routeProbeOnly = process.argv.includes("--auth-route-probe");
const signupDisabledOnly = process.argv.includes("--signup-disabled-probe");
const browserScriptIndex = process.argv.indexOf("--browser-script");
const browserScript = browserScriptIndex < 0 ? undefined : process.argv[browserScriptIndex + 1];
if (browserScriptIndex >= 0 && (!browserScript || !isAbsolute(browserScript))) {
  throw new Error("--browser-script requires an absolute path to the repository-owned browser harness.");
}
const allowedDiagnosticEvents = new Set([
  "auth_handler_enter", "auth_handler_response", "auth_handler_throw", "auth_api_error",
]);
const allowedDiagnosticNames = new Set(["Error", "TypeError", "RangeError", "APIError", "BetterAuthError", "DrizzleQueryError", "other"]);
const allowedDiagnosticCodes = new Set([
  "none", "INTERNAL_SERVER_ERROR", "BAD_REQUEST", "UNAUTHORIZED", "FORBIDDEN", "NOT_FOUND",
  "INVALID_ORIGIN", "MISSING_OR_NULL_ORIGIN", "INVALID_EMAIL", "INVALID_PASSWORD",
  "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL", "FAILED_TO_CREATE_USER", "FAILED_TO_CREATE_SESSION",
]);
const capturedDiagnosticEvents = [];
let diagnosticMarkersSeen = 0;
if (diagnosticsEnabled) console.log("[MIZAN_LOCAL_DIAG] enabled");
mkdirSync(logDirectory, { recursive: true });
const localEnvironment = { ...process.env, WRANGLER_SEND_METRICS: "false" };
for (const name of ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_API_KEY", "CLOUDFLARE_EMAIL", "CF_API_TOKEN"]) {
  delete localEnvironment[name];
}

function record(name) {
  console.log(`PASS ${name}`);
}

function probePort(candidate) {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.listen(candidate, "127.0.0.1", () => probe.close((error) => resolve(!error)));
  });
}

async function chooseLocalPort(preferred) {
  if (await probePort(preferred)) return preferred;
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close((error) => error ? reject(error) : resolve(typeof address === "object" && address ? address.port : preferred));
    });
  });
}

function runWrangler(args, label) {
  try {
    return spawnSync(process.execPath, [wranglerCli, ...args], {
      cwd: root,
      env: localEnvironment,
      encoding: "utf8",
      stdio: "ignore",
      timeout: 60_000,
      windowsHide: true,
    });
  } catch {
    throw new Error(`${label} failed. Check Wrangler output without printing credentials.`);
  }
}

function applyMigrations() {
  const result = runWrangler(["d1", "migrations", "apply", "DB", "--local", "--config", generatedConfigPath], "Local D1 migration");
  if (result.error || result.status !== 0) throw new Error("Local D1 migrations failed; no remote database was selected.");
}

function verifyBrowserIdentities(first, second, firstValue, secondValue) {
  if (!browserScript) return;
  const result = spawnSync(process.env.MIZAN_TEST_BUN ?? "bun", [browserScript], {
    cwd: root, env: localEnvironment, encoding: "utf8", timeout: 90_000, windowsHide: true,
    input: JSON.stringify({ origin, first, second, firstValue, secondValue }),
  });
  const allowed = new Set([
    "PASS BROWSER-SSR isolated account views",
    "PASS BROWSER-CACHE signout and account switch",
  ]);
  const passed = new Set();
  for (const line of (result.stdout ?? "").split(/\r?\n/)) {
    if (allowed.has(line)) { console.log(line); passed.add(line); }
    if (/^FAIL BROWSER (input|startup|navigation|signin|ssr|signout|switch|switch-email|switch-password|switch-submit|switch-auth|switch-auth-denied|switch-data|switch-wait|switch-identity|switch-value|switch-stale|console|cleanup)$/.test(line)) console.log(line);
  }
  if (result.error || result.status !== 0 || passed.size !== allowed.size) {
    throw new Error("Browser identity acceptance failed; browser payloads were not logged.");
  }
}

function policyStateSnapshot() {
  const sql = `
    SELECT partition_id, subject_principal_id, permission_key, effect FROM authorization_fact
      ORDER BY partition_id, subject_principal_id, permission_key, effect;
    SELECT partition_id, revision FROM partition_policy_revision ORDER BY partition_id;
    SELECT count(*) AS commands FROM policy_command;
    SELECT count(*) AS audits FROM policy_audit;
  `;
  const result = spawnSync(process.execPath, [wranglerCli, "d1", "execute", "DB", "--local", "--config", generatedConfigPath, "--json", "--command", sql], {
    cwd: root, env: localEnvironment, encoding: "utf8", timeout: 60_000, windowsHide: true,
  });
  if (result.error || result.status !== 0) throw new Error("Local policy snapshot failed.");
  try {
    const statements = JSON.parse(result.stdout);
    if (!Array.isArray(statements) || statements.length !== 4 || statements.some((statement) => !Array.isArray(statement.results))) {
      throw new Error();
    }
    return statements.map((statement) => statement.results);
  } catch {
    throw new Error("Local policy snapshot did not return the expected bounded fixture schema.");
  }
}

function provision(firstId, secondId, thirdId) {
  const result = spawnSync(process.execPath, [join(root, "scripts", "provision-local.mjs"), firstId, secondId, thirdId, generatedConfigPath], {
    cwd: root,
    env: localEnvironment,
    encoding: "utf8",
    stdio: "ignore",
    timeout: 60_000,
    windowsHide: true,
  });
  if (result.error || result.status !== 0) throw new Error("Local synthetic fixture provisioning failed.");
}

function collectDiagnosticChunk(state, chunk) {
  if (!diagnosticsEnabled) return;
  const text = state.pending + chunk.toString("utf8");
  diagnosticMarkersSeen += text.match(/\[MIZAN_LOCAL_DIAG\]/g)?.length ?? 0;
  const lines = text.split(/\r?\n/);
  state.pending = lines.pop()?.slice(-1_024) ?? "";
  for (const line of lines) {
    if (line.length > 1_024) continue;
    const clean = line.replace(/\u001b\[[0-9;]*m/g, "");
    const match = clean.match(/\[MIZAN_LOCAL_DIAG\]\s+([a-z0-9_]+)\s+([A-Za-z]+)\s+([A-Za-z0-9_]+)\s+([^\s]+)\s*$/);
    if (!match) continue;
    const [, event, rawName, rawCode, rawStatus] = match;
    if (!allowedDiagnosticEvents.has(event)) continue;
    const name = allowedDiagnosticNames.has(rawName) ? rawName : "other";
    const code = allowedDiagnosticCodes.has(rawCode) ? rawCode : "none";
    const status = rawStatus === "none" ? "none" : /^\d{3}$/.test(rawStatus) && Number(rawStatus) >= 100 && Number(rawStatus) <= 599 ? Number(rawStatus) : "none";
    if (capturedDiagnosticEvents.length < 500) capturedDiagnosticEvents.push({ event, name, code, status });
  }
}

function startWorker() {
  const child = spawn(process.execPath, [
    wranglerCli,
    "dev",
    "--local",
    "--config",
    generatedConfigPath,
    "--ip",
    "127.0.0.1",
    "--port",
    String(port),
  ], {
    cwd: root,
    env: localEnvironment,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const stdoutState = { pending: "" };
  const stderrState = { pending: "" };
  child.stdout.on("data", (chunk) => collectDiagnosticChunk(stdoutState, chunk));
  child.stderr.on("data", (chunk) => collectDiagnosticChunk(stderrState, chunk));
  child.stdout.on("end", () => collectDiagnosticChunk(stdoutState, Buffer.from("\n")));
  child.stderr.on("end", () => collectDiagnosticChunk(stderrState, Buffer.from("\n")));
  const exited = new Promise((resolve) => child.once("close", (code, signal) => resolve({ code, signal })));
  return { child, exited };
}

async function stopWorker(worker) {
  if (!worker || worker.child.exitCode !== null || worker.child.signalCode !== null) return;
  worker.child.kill();
  let result = await Promise.race([
    worker.exited,
    new Promise((resolve) => setTimeout(() => resolve(null), 3_000)),
  ]);
  if (result === null && process.platform === "win32" && worker.child.pid) {
    const taskkill = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
    spawnSync(taskkill, ["/PID", String(worker.child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    result = await Promise.race([
      worker.exited,
      new Promise((resolve) => setTimeout(() => resolve(null), 5_000)),
    ]);
  }
  if (result === null) throw new Error("The Worker process tree did not exit after targeted cleanup.");
}

async function waitForWorker(worker) {
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    if (worker.child.exitCode !== null || worker.child.signalCode !== null) {
      throw new Error("The local Worker exited during startup; no HTTP readiness response arrived.");
    }
    let response;
    try {
      response = await fetch(new URL("/api/records", origin), { signal: AbortSignal.timeout(1_500) });
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
      continue;
    }
    if (response.ok || response.status === 401) return;
    if (response.status >= 500) {
      writeFileSync(responseLogPath, `${JSON.stringify({ event: "worker_startup_http_error", status: response.status })}\n`);
      throw new Error(`Local Worker returned HTTP ${response.status} during startup.`);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("The local Worker did not become ready within 45 seconds.");
}

class HttpClient {
  cookies = new Map();

  cookieHeader() {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  }

  async request(path, options = {}) {
    const headers = new Headers(options.headers);
    const cookieHeader = this.cookieHeader();
    if (cookieHeader) headers.set("Cookie", cookieHeader);
    const response = await fetch(new URL(path, origin), { ...options, headers });
    for (const line of response.headers.getSetCookie()) {
      const pair = line.split(";", 1)[0];
      const separator = pair.indexOf("=");
      if (separator < 1) continue;
      const name = pair.slice(0, separator);
      const value = pair.slice(separator + 1);
      const expiredByAge = /(?:^|;)\s*max-age=0(?:;|$)/i.test(line);
      const expires = line.match(/(?:^|;)\s*expires=([^;]+)/i)?.[1];
      const expiredByDate = expires !== undefined && Date.parse(expires) <= Date.now();
      if (expiredByAge || expiredByDate) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return response;
  }

  async json(path, { method = "GET", body, originHeader = false } = {}) {
    const headers = new Headers();
    if (body !== undefined) headers.set("Content-Type", "application/json");
    if (originHeader) headers.set("Origin", trustedOrigin);
    return this.request(path, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
}

async function captureLocalDiagnosticEvents() {
  if (!diagnosticsEnabled) return;
  writeFileSync(diagnosticsLogPath, `${JSON.stringify({ markersSeen: diagnosticMarkersSeen, events: capturedDiagnosticEvents }, null, 2)}\n`);
}

async function expectStatus(response, expected, label) {
  if (response.status === expected) return;
  let code = "none";
  try {
    const body = await response.clone().json();
    if (typeof body?.code === "string" && allowedDiagnosticCodes.has(body.code)) code = body.code;
  } catch {}
  writeFileSync(responseLogPath, `${JSON.stringify({ event: "http_status_mismatch", expected, status: response.status, code })}\n`);
  throw new Error(`${label} returned HTTP ${response.status}.`);
}

function parseJson(response) {
  return response.json();
}

function makeCredentials(label) {
  const tag = randomBytes(10).toString("hex");
  return {
    email: `${label}-${tag}@example.test`,
    name: `Local ${label}`,
    password: randomBytes(32).toString("base64url"),
  };
}

async function createAccount(credentials) {
  const client = new HttpClient();
  const response = await client.json("/api/auth/sign-up/email", {
    method: "POST",
    originHeader: true,
    body: credentials,
  });
  await expectStatus(response, 200, "Better Auth sign-up");
  const result = await parseJson(response);
  assert.equal(typeof result.user?.id, "string");
  return result.user.id;
}

async function signIn(credentials) {
  const client = new HttpClient();
  const response = await client.json("/api/auth/sign-in/email", {
    method: "POST",
    originHeader: true,
    body: { email: credentials.email, password: credentials.password },
  });
  await expectStatus(response, 200, "Better Auth sign-in");
  const result = await parseJson(response);
  assert.equal(typeof result.user?.id, "string");
  assert.ok(client.cookieHeader().length > 0);
  return client;
}

function recordFor(result, id) {
  const record = result.records.find((entry) => entry.id === id);
  assert.ok(record);
  return record;
}

let worker;
let generatedSecretPath;
try {
  port = await chooseLocalPort(port);
  if (port !== Number(url.port || 80)) {
    origin = `http://127.0.0.1:${port}`;
    trustedOrigin = origin;
    generatedConfig.vars.PUBLIC_BASE_URL = origin;
    generatedConfig.vars.TRUSTED_ORIGIN = trustedOrigin;
  }
  if (diagnosticsEnabled) generatedConfig.vars.MIZAN_LOCAL_DIAGNOSTICS = "1";
  else delete generatedConfig.vars.MIZAN_LOCAL_DIAGNOSTICS;
  writeFileSync(generatedConfigPath, `${JSON.stringify(generatedConfig, null, 2)}\n`);
  const secret = randomBytes(32).toString("base64url");
  const secretPath = join(dirname(generatedConfigPath), ".dev.vars");
  const diagnosticFlag = diagnosticsEnabled ? "MIZAN_LOCAL_DIAGNOSTICS=1\n" : "";
  const signupFlag = signupDisabledOnly ? "" : "MIZAN_LOCAL_SIGNUP=1\n";
  writeFileSync(secretPath, `BETTER_AUTH_SECRET=${secret}\n${signupFlag}${diagnosticFlag}`, { mode: 0o600, flag: "wx" });
  generatedSecretPath = secretPath;
  applyMigrations();

  worker = startWorker();
  await waitForWorker(worker);
  const anonymous = new HttpClient();
  const noSessionRead = await anonymous.request("/api/records");
  assert.equal(noSessionRead.status, 401);
  const noSessionWrite = await anonymous.json("/api/records/project-first", {
    method: "PATCH",
    originHeader: true,
    body: { value: "unauthorized mutation", version: 1 },
  });
  assert.equal(noSessionWrite.status, 401);
  record("AUTH-01/02 unauthenticated GET/PATCH return 401");

  if (signupDisabledOnly) {
    const credentials = makeCredentials("disabled-signup");
    const response = await anonymous.json("/api/auth/sign-up/email", {
      method: "POST", originHeader: true,
      body: { name: "Synthetic disabled signup", ...credentials },
    });
    assert.equal(response.status, 400);
    const body = await response.json();
    assert.equal(body.code, "EMAIL_PASSWORD_SIGN_UP_DISABLED");
    record("AUTH-SIGNUP default configuration rejects public account creation");
  } else if (routeProbeOnly) {
    const response = await anonymous.request("/api/auth/get-session");
    assert.equal(response.status, 200, "Local auth route probe must return 200.");
    console.log(`[MIZAN_LOCAL_DIAG] auth_route_probe status=${response.status}`);
  } else {
    const firstCredentials = makeCredentials("first");
    const secondCredentials = makeCredentials("second");
    const thirdCredentials = makeCredentials("third");
  const firstId = await createAccount(firstCredentials);
  const secondId = await createAccount(secondCredentials);
  const thirdId = await createAccount(thirdCredentials);
  const outsiderId = await createAccount(makeCredentials("unprovisioned"));
  await stopWorker(worker);
  worker = undefined;
  provision(firstId, secondId, thirdId);
  worker = startWorker();
  await waitForWorker(worker);

  const first = await signIn(firstCredentials);
  const second = await signIn(secondCredentials);
  const third = await signIn(thirdCredentials);
  const firstListResponse = await first.request("/api/records");
  const secondListResponse = await second.request("/api/records");
  const thirdListResponse = await third.request("/api/records");
  assert.equal(firstListResponse.status, 200);
  assert.equal(secondListResponse.status, 200);
  assert.equal(thirdListResponse.status, 200);
  const firstList = await parseJson(firstListResponse);
  const secondList = await parseJson(secondListResponse);
  const thirdList = await parseJson(thirdListResponse);
  assert.equal(firstList.records.some((entry) => entry.id === "project-second"), false);
  assert.equal(secondList.records.some((entry) => entry.id === "project-first"), false);
  assert.equal(thirdList.records.some((entry) => entry.id === "project-first"), false);
  const partitionTamper = await first.request(`/api/records?partitionId=sample-other&principalId=${encodeURIComponent(secondId)}`);
  assert.equal(partitionTamper.status, 200);
  const tamperedList = await parseJson(partitionTamper);
  assert.equal(tamperedList.partitionId, "sample-projects");
  assert.equal(tamperedList.principalId, firstId);
  assert.equal(tamperedList.records.some((entry) => entry.id === "project-other-partition"), false);
  const crossPartitionWrite = await first.json("/api/records/project-other-partition?partitionId=sample-other", {
    method: "PATCH", originHeader: true, body: { value: "cross-partition mutation", version: 1 },
  });
  assert.equal(crossPartitionWrite.status, 404);
  record("AUTH-03/ISO-01 authenticated reads and writes ignore browser partition tampering");

  const firstRecord = recordFor(firstList, "project-first");
  const anonymousExistingRead = await anonymous.request("/api/records");
  assert.equal(anonymousExistingRead.status, 401);
  const anonymousBody = await anonymousExistingRead.json();
  assert.deepEqual(anonymousBody, { error: "Sign in to access projects." }, "Anonymous response violated the public error contract; response body omitted.");
  for (const privateRecord of [...firstList.records, ...secondList.records, ...thirdList.records]) {
    assert.equal(JSON.stringify(anonymousBody).includes(privateRecord.value), false);
    assert.equal(JSON.stringify(anonymousBody).includes(privateRecord.id), false);
  }
  record("AUTH-01 anonymous response contains no provisioned record data");
  const anonymousExistingWrite = await anonymous.json("/api/records/project-first", {
    method: "PATCH", originHeader: true,
    body: { value: "anonymous mutation against a provisioned row", version: firstRecord.version },
  });
  assert.equal(anonymousExistingWrite.status, 401);
  const afterAnonymousWrite = await parseJson(await first.request("/api/records"));
  assert.deepEqual(recordFor(afterAnonymousWrite, "project-first"), firstRecord);
  record("AUTH-02 anonymous write to a provisioned row leaves value and version unchanged");
  for (const [path, method] of [["/api/records/project-first", "PATCH"], ["/api/policy", "POST"]]) {
    const malformed = await first.request(path, {
      method, headers: { "Content-Type": "application/json", Origin: trustedOrigin }, body: "{",
    });
    assert.equal(malformed.status, 400);
  }
  const negativeVersion = await first.json("/api/records/project-first", {
    method: "PATCH", originHeader: true, body: { value: "negative version update", version: -1 },
  });
  assert.equal(negativeVersion.status, 400);
  const afterMalformed = await parseJson(await first.request("/api/records"));
  assert.deepEqual(recordFor(afterMalformed, "project-first"), firstRecord);
  record("HTTP-400 malformed resource and policy JSON fail without mutation");
  const allowedWrite = await first.json("/api/records/project-first", {
    method: "PATCH",
    originHeader: true,
    body: { value: "Allowed local update", version: firstRecord.version },
  });
  assert.equal(allowedWrite.status, 200);
  const allowedResult = await parseJson(allowedWrite);
  assert.equal(allowedResult.value, "Allowed local update");
  const firstAfterAllow = await parseJson(await first.request("/api/records"));
  assert.equal(recordFor(firstAfterAllow, "project-first").value, "Allowed local update");
  record("DEC-01 explicit grant allows a real D1 write");

  const staleWrite = await first.json("/api/records/project-first", {
    method: "PATCH",
    originHeader: true,
    body: { value: "Stale version mutation", version: firstRecord.version },
  });
  assert.equal(staleWrite.status, 409);
  const firstAfterConflict = await parseJson(await first.request("/api/records"));
  assert.equal(recordFor(firstAfterConflict, "project-first").value, "Allowed local update");
  record("CON-02 stale resource version returns 409 with row unchanged");

  const secondRecord = recordFor(secondList, "project-second");
  const deniedWrite = await second.json("/api/records/project-second", {
    method: "PATCH",
    originHeader: true,
    body: { value: "Denied local mutation", version: secondRecord.version },
  });
  assert.equal(deniedWrite.status, 403);
  const secondAfterDeny = await parseJson(await second.request("/api/records"));
  assert.equal(recordFor(secondAfterDeny, "project-second").value, secondRecord.value);
  assert.equal(recordFor(secondAfterDeny, "project-second").version, secondRecord.version);
  record("DEC-02 matching grant plus denial returns 403 with row unchanged");

  const auditBefore = await first.request("/api/policy");
  assert.equal(auditBefore.status, 200);
  const policyBeforeDeniedCommands = policyStateSnapshot();
  const auditBeforeRows = (await parseJson(auditBefore)).audit;
  const auditBeforeCount = auditBeforeRows.length;
  const nonAdminCommand = await second.json("/api/policy", {
    method: "POST", originHeader: true,
    body: { subjectId: thirdId, permission: "projects.write", operation: "revoke" },
  });
  assert.equal(nonAdminCommand.status, 403);
  const auditAfterDenial = await first.request("/api/policy");
  assert.deepEqual((await parseJson(auditAfterDenial)).audit, auditBeforeRows);
  const outsiderCommand = await first.json("/api/policy", {
    method: "POST", originHeader: true,
    body: { subjectId: outsiderId, permission: "projects.write", operation: "grant" },
  });
  assert.equal(outsiderCommand.status, 404);
  assert.deepEqual((await parseJson(await first.request("/api/policy"))).audit, auditBeforeRows);
  assert.deepEqual(policyStateSnapshot(), policyBeforeDeniedCommands);
  record("AUTHZ-05 non-administrator and outsider-target commands leave facts, revisions and audit unchanged");

  const thirdBeforeGrant = recordFor(thirdList, "project-revocation");
  const beforeGrantWrite = await third.json("/api/records/project-revocation", {
    method: "PATCH", originHeader: true,
    body: { value: "write before grant", version: thirdBeforeGrant.version },
  });
  assert.equal(beforeGrantWrite.status, 403);
  const grantResponse = await first.json("/api/policy", {
    method: "POST", originHeader: true,
    body: { subjectId: thirdId, permission: "projects.write", operation: "grant" },
  });
  assert.equal(grantResponse.status, 200);
  const grantResult = await parseJson(grantResponse);
  const afterGrantWrite = await third.json("/api/records/project-revocation", {
    method: "PATCH", originHeader: true,
    body: { value: thirdBeforeGrant.value, version: thirdBeforeGrant.version },
  });
  assert.equal(afterGrantWrite.status, 200);
  const thirdStaleRecord = recordFor(await parseJson(await third.request("/api/records")), "project-revocation");
  assert.equal(thirdStaleRecord.version, thirdBeforeGrant.version + 1);
  const revokeResponse = await first.json("/api/policy", {
    method: "POST", originHeader: true,
    body: { subjectId: thirdId, permission: "projects.write", operation: "revoke" },
  });
  assert.equal(revokeResponse.status, 200);
  const revokeResult = await parseJson(revokeResponse);
  assert.equal(revokeResult.revision, grantResult.revision + 1);
  const staleUiWrite = await third.json("/api/records/project-revocation", {
    method: "PATCH", originHeader: true,
    body: { value: "stale UI write after revoke", version: thirdStaleRecord.version },
  });
  assert.equal(staleUiWrite.status, 403);
  const thirdAfterRevoke = await parseJson(await third.request("/api/records"));
  assert.equal(recordFor(thirdAfterRevoke, "project-revocation").value, "Revocation target project note");
  assert.equal(recordFor(thirdAfterRevoke, "project-revocation").version, thirdStaleRecord.version);
  const auditAfterRevoke = await first.request("/api/policy");
  const auditRows = (await parseJson(auditAfterRevoke)).audit;
  assert.equal(auditRows.length, Math.min(50, auditBeforeCount + 2));
  for (const entry of auditRows) {
    assert.deepEqual(Object.keys(entry).sort(), ["actorId", "targetId", "permission", "operation", "revision", "recordedAt"].sort());
    assert.equal(Number.isSafeInteger(entry.revision) && entry.revision > 0, true);
    assert.equal(Number.isSafeInteger(entry.recordedAt) && entry.recordedAt > 0, true);
  }
  assert.equal(auditRows[0].revision, revokeResult.revision);
  assert.equal(auditRows[1].revision, grantResult.revision);
  assert.equal(auditRows[0].recordedAt >= auditRows[1].recordedAt, true);
  assert.deepEqual(auditRows.slice(0, 2).map(({ actorId, targetId, operation }) => ({ actorId, targetId, operation })), [
    { actorId: firstId, targetId: thirdId, operation: "revoke" },
    { actorId: firstId, targetId: thirdId, operation: "grant" },
  ]);
  record("AUTHZ-06 administrator grant/revoke are audited; stale post-revoke write leaves D1 unchanged");

  verifyBrowserIdentities(firstCredentials, secondCredentials, "Allowed local update", secondRecord.value);

  const replayCookie = first.cookieHeader();
  const signOutResponse = await first.json("/api/auth/sign-out", { method: "POST", originHeader: true });
  assert.equal(signOutResponse.status, 200);
  const replay = await fetch(new URL("/api/records", origin), { headers: { Cookie: replayCookie } });
  assert.equal(replay.status, 401);
  record("AUTH-04 sign-out invalidates the captured session cookie");

  }
  console.log(signupDisabledOnly ? "Signup-disabled HTTP probe completed." : routeProbeOnly ? "Local auth route probe completed." : "Local HTTP acceptance completed with generated synthetic credentials kept in memory.");
} catch (error) {
  console.error(error instanceof Error ? error.message : "Local HTTP acceptance failed.");
  if (diagnosticsEnabled) console.error(`Sanitized local diagnostics: ${diagnosticsLogPath}`);
  process.exitCode = 1;
} finally {
  try {
    await stopWorker(worker);
  } finally {
    try {
      await captureLocalDiagnosticEvents();
    } finally {
      if (generatedSecretPath) unlinkSync(generatedSecretPath);
    }
  }
}
