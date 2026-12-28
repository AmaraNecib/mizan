import { readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MAX_REQUESTS = 40;
const TIMEOUT_MS = 5_000;
const FIXTURE_SENTINEL = "MIZAN_TANSTACK_LIVE_FIXTURES_V1";

export function validateLiveTarget(originValue, fixturePath) {
  if (typeof originValue !== "string") throw new Error("LIVE_ORIGIN_REQUIRED");
  let origin;
  try {
    const url = new URL(originValue);
    if (url.protocol !== "https:" || !/^mizan-tanstack-acceptance-test\.[a-z0-9-]+\.workers\.dev$/i.test(url.hostname) || url.port || url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error();
    origin = url.origin;
  } catch { throw new Error("LIVE_ORIGIN_INVALID"); }
  if (typeof fixturePath !== "string" || !isAbsolute(fixturePath)) throw new Error("LIVE_FIXTURE_ABSOLUTE_PATH_REQUIRED");
  return { origin, fixturePath: resolve(fixturePath) };
}

export function validateFixtures(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) || value.sentinel !== FIXTURE_SENTINEL || value.partition !== "sample-projects" || Object.keys(value).some((key) => !["sentinel", "partition", "accounts", "outsider", "otherPartitionResource"].includes(key))) throw new Error("LIVE_FIXTURE_SENTINEL_OR_PARTITION_INVALID");
  const accounts = value.accounts;
  if (!accounts || !["administrator", "member", "target"].every((key) => accounts[key] && typeof accounts[key] === "object") || Object.keys(accounts).some((key) => !["administrator", "member", "target"].includes(key))) throw new Error("LIVE_FIXTURE_ACCOUNTS_INVALID");
  const outsider = value.outsider;
  if (!outsider || Object.keys(outsider).some((key) => key !== "subjectId") || typeof outsider.subjectId !== "string" || outsider.subjectId.length < 1) throw new Error("LIVE_FIXTURE_OUTSIDER_INVALID");
  const other = value.otherPartitionResource;
  if (!other || Object.keys(other).some((key) => !["id", "value", "version", "ownerSubjectId", "partitionId"].includes(key)) || other.id !== "mizan-live-other-partition-record" || other.value !== "Live other-partition fixture baseline" || !Number.isSafeInteger(other.version) || other.version < 1 || other.partitionId !== "sample-other" || !Object.values(accounts).some((account) => account.subjectId === other.ownerSubjectId)) throw new Error("LIVE_FIXTURE_OTHER_PARTITION_INVALID");
  const ids = new Set();
  for (const [role, account] of Object.entries(accounts)) {
    if (Object.keys(account).some((key) => !["email", "password", "subjectId", "resource", "writeValue", "permissions"].includes(key)) || typeof account.email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(account.email) || typeof account.password !== "string" || account.password.length < 12 || typeof account.subjectId !== "string" || account.subjectId.length < 1) throw new Error("LIVE_FIXTURE_CREDENTIALS_INVALID");
    const expectedResourceId = `mizan-live-${role}-record`;
    if (!account.resource || Object.keys(account.resource).some((key) => !["id", "value", "version"].includes(key)) || account.resource.id !== expectedResourceId || ids.has(account.resource.id)) throw new Error("LIVE_FIXTURE_RESOURCE_INVALID");
    ids.add(account.resource.id);
    const expectedBaseline = `Live ${role} fixture baseline`;
    const expectedWrite = `Live ${role} acceptance update`;
    if (account.resource.value !== expectedBaseline || !Number.isSafeInteger(account.resource.version) || account.resource.version < 1) throw new Error("LIVE_FIXTURE_RESOURCE_BASELINE_INVALID");
    if (account.writeValue !== expectedWrite) throw new Error("LIVE_FIXTURE_WRITE_VALUE_INVALID");
    if (!account.permissions || Object.keys(account.permissions).some((key) => !["manage", "read", "write"].includes(key)) || account.permissions.read !== "projects.read" || account.permissions.write !== (role === "administrator" ? "allowed" : role === "member" ? "grant-and-deny" : "denied")) throw new Error("LIVE_FIXTURE_PERMISSION_VALUES_INVALID");
    if (role === "administrator" && account.permissions.manage !== "projects.manage") throw new Error("LIVE_FIXTURE_ADMIN_PERMISSION_INVALID");
    if (role !== "administrator" && account.permissions.manage !== undefined) throw new Error("LIVE_FIXTURE_MEMBER_PERMISSION_INVALID");
  }
  if (new Set([...Object.values(accounts).map((account) => account.subjectId), outsider.subjectId]).size !== 4) throw new Error("LIVE_FIXTURE_PRINCIPALS_NOT_DISTINCT");
  if (ids.has(other.id)) throw new Error("LIVE_FIXTURE_RESOURCE_INVALID");
  if (new Set(Object.values(accounts).map((account) => account.email)).size !== 3) throw new Error("LIVE_FIXTURE_ACCOUNTS_NOT_DISTINCT");
  return value;
}

function safeAssert(condition, code) {
  if (!condition) throw new Error(code);
}

export async function runLiveAcceptance({ origin, fixtures, fetchImpl = fetch, timeoutMs = TIMEOUT_MS, requestLimit = MAX_REQUESTS }) {
  const target = validateLiveTarget(origin, "/validated-fixture-path");
  const checked = validateFixtures(fixtures);
  let requests = 0;
  const makeRequest = async (path, { method = "GET", body, cookie, originHeader = false } = {}) => {
    safeAssert(requests < requestLimit && requests < MAX_REQUESTS, "LIVE_REQUEST_BUDGET_EXCEEDED");
    const url = new URL(path, target.origin);
    safeAssert(url.origin === target.origin, "LIVE_CROSS_ORIGIN_REQUEST_REJECTED");
    const headers = new Headers();
    if (cookie) headers.set("Cookie", cookie);
    if (body !== undefined) headers.set("Content-Type", "application/json");
    if (originHeader) headers.set("Origin", target.origin);
    requests++;
    let response;
    try {
      response = await fetchImpl(url, {
        method, headers, redirect: "manual", signal: AbortSignal.timeout(timeoutMs),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch { throw new Error("LIVE_REQUEST_FAILED"); }
    safeAssert(response.type !== "opaqueredirect" && !(response.status >= 300 && response.status < 400), "LIVE_REDIRECT_REJECTED");
    return response;
  };
  const requireStatus = (response, status, code) => safeAssert(response.status === status, code);
  const readJson = async (response, code) => {
    try {
      const reader = response.body?.getReader();
      if (!reader) throw new Error();
      const chunks = [];
      let size = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 65_536) {
          await reader.cancel();
          throw new Error();
        }
        chunks.push(value);
      }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
      return JSON.parse(new TextDecoder().decode(bytes));
    } catch { throw new Error(code); }
  };
  const captureCookie = (response) => {
    const cookies = new Map();
    for (const line of response.headers.getSetCookie()) {
      const pair = line.split(";", 1)[0];
      const index = pair.indexOf("=");
      if (index > 0) cookies.set(pair.slice(0, index), pair.slice(index + 1));
    }
    return [...cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  };
  const signin = async (account) => {
    const response = await makeRequest("/api/auth/sign-in/email", { method: "POST", originHeader: true, body: { email: account.email, password: account.password } });
    requireStatus(response, 200, "LIVE_SIGNIN_REJECTED");
    await readJson(response, "LIVE_SIGNIN_RESPONSE_INVALID");
    const cookie = captureCookie(response);
    safeAssert(cookie.length > 0, "LIVE_SESSION_COOKIE_MISSING");
    return cookie;
  };
  const recordRead = async (cookie, account) => {
    const response = await makeRequest("/api/records", { cookie });
    requireStatus(response, 200, "LIVE_READ_REJECTED");
    const data = await readJson(response, "LIVE_READ_RESPONSE_INVALID");
    safeAssert(data.partitionId === checked.partition && data.principalId === account.subjectId && Array.isArray(data.records), "LIVE_PARTITION_OR_PRINCIPAL_INVALID");
    const ownResource = Object.values(checked.accounts).find((entry) => entry.subjectId === account.subjectId)?.resource.id;
    safeAssert(data.records.length === 1 && data.records.every((record) => record.id === ownResource), "LIVE_READ_RESOURCE_DISCLOSURE");
    return data.records.find((record) => record.id === account.resource.id);
  };

  const anonymous = await makeRequest("/api/records");
  requireStatus(anonymous, 401, "LIVE_ANONYMOUS_READ_NOT_DENIED");
  const anonymousBody = await readJson(anonymous, "LIVE_ANONYMOUS_RESPONSE_INVALID");
  safeAssert(JSON.stringify(anonymousBody) === JSON.stringify({ error: "Sign in to access projects." }), "LIVE_ANONYMOUS_PAYLOAD_PRESENT");

  const adminCookie = await signin(checked.accounts.administrator);
  const memberCookie = await signin(checked.accounts.member);
  const targetCookie = await signin(checked.accounts.target);
  const adminBefore = await recordRead(adminCookie, checked.accounts.administrator);
  const memberBefore = await recordRead(memberCookie, checked.accounts.member);
  const targetBefore = await recordRead(targetCookie, checked.accounts.target);
  for (const [actual, fixture] of [[adminBefore, checked.accounts.administrator.resource], [memberBefore, checked.accounts.member.resource], [targetBefore, checked.accounts.target.resource]]) {
    safeAssert(actual && actual.value === fixture.value && actual.version === fixture.version, "LIVE_FIXTURE_BASELINE_MISMATCH");
  }
  const partitionOverride = await makeRequest(`/api/records?partitionId=${encodeURIComponent(checked.otherPartitionResource.partitionId)}&principalId=${encodeURIComponent(checked.accounts.member.subjectId)}`, { cookie: adminCookie });
  requireStatus(partitionOverride, 200, "LIVE_PARTITION_OVERRIDE_READ_REJECTED");
  const partitionOverrideData = await readJson(partitionOverride, "LIVE_PARTITION_OVERRIDE_RESPONSE_INVALID");
  safeAssert(partitionOverrideData.partitionId === checked.partition && partitionOverrideData.principalId === checked.accounts.administrator.subjectId && partitionOverrideData.records.length === 1 && partitionOverrideData.records[0].id === checked.accounts.administrator.resource.id, "LIVE_PARTITION_OVERRIDE_DISCLOSED_OTHER_RECORD");
  const partitionWrite = await makeRequest(`/api/records/${encodeURIComponent(checked.otherPartitionResource.id)}?partitionId=${encodeURIComponent(checked.otherPartitionResource.partitionId)}`, { method: "PATCH", cookie: adminCookie, originHeader: true, body: { value: "Live other-partition acceptance update", version: checked.otherPartitionResource.version } });
  requireStatus(partitionWrite, 404, "LIVE_PARTITION_WRITE_NOT_HIDDEN");
  const adminAfterPartitionRejection = await recordRead(adminCookie, checked.accounts.administrator);
  safeAssert(adminAfterPartitionRejection?.value === adminBefore.value && adminAfterPartitionRejection?.version === adminBefore.version, "LIVE_PARTITION_REJECTION_CHANGED_VISIBLE_RESOURCE");
  let setupRevision;
  for (const operation of ["grant", "deny"]) {
    const established = await makeRequest("/api/policy", {
      method: "POST", cookie: adminCookie, originHeader: true,
      body: { subjectId: checked.accounts.member.subjectId, permission: "projects.write", operation },
    });
    requireStatus(established, 200, "LIVE_DENY_PRECEDENCE_SETUP_REJECTED");
    const confirmation = await readJson(established, "LIVE_DENY_PRECEDENCE_SETUP_INVALID");
    safeAssert(confirmation.operation === operation && confirmation.subjectId === checked.accounts.member.subjectId
      && confirmation.permission === "projects.write" && Number.isSafeInteger(confirmation.revision) && confirmation.revision > 0
      && (setupRevision === undefined || confirmation.revision === setupRevision + 1), "LIVE_DENY_PRECEDENCE_SETUP_INVALID");
    setupRevision = confirmation.revision;
  }
  const memberGrantAndDeny = await makeRequest(`/api/records/${encodeURIComponent(checked.accounts.member.resource.id)}`, { method: "PATCH", cookie: memberCookie, originHeader: true, body: { value: checked.accounts.member.writeValue, version: checked.accounts.member.resource.version } });
  requireStatus(memberGrantAndDeny, 403, "LIVE_DENY_DID_NOT_OVERRIDE_GRANT");
  const memberAfterGrantAndDeny = await recordRead(memberCookie, checked.accounts.member);
  safeAssert(memberAfterGrantAndDeny?.value === memberBefore.value && memberAfterGrantAndDeny?.version === memberBefore.version, "LIVE_DENY_OVERRIDE_MUTATED_RESOURCE");
  const auditBeforeRejectionsResponse = await makeRequest("/api/policy", { cookie: adminCookie });
  requireStatus(auditBeforeRejectionsResponse, 200, "LIVE_AUDIT_READ_REJECTED");
  const auditBeforeRejections = await readJson(auditBeforeRejectionsResponse, "LIVE_AUDIT_RESPONSE_INVALID");
  safeAssert(Array.isArray(auditBeforeRejections.audit), "LIVE_AUDIT_RESPONSE_INVALID");
  const nonAdminManagement = await makeRequest("/api/policy", { method: "POST", cookie: memberCookie, originHeader: true, body: { subjectId: checked.accounts.target.subjectId, permission: "projects.write", operation: "revoke" } });
  requireStatus(nonAdminManagement, 403, "LIVE_NON_ADMIN_MANAGEMENT_NOT_REJECTED");
  const outsiderManagement = await makeRequest("/api/policy", { method: "POST", cookie: adminCookie, originHeader: true, body: { subjectId: checked.outsider.subjectId, permission: "projects.write", operation: "grant" } });
  requireStatus(outsiderManagement, 404, "LIVE_OUTSIDER_MANAGEMENT_NOT_HIDDEN");
  const auditAfterRejectionsResponse = await makeRequest("/api/policy", { cookie: adminCookie });
  requireStatus(auditAfterRejectionsResponse, 200, "LIVE_AUDIT_READ_REJECTED");
  const auditAfterRejections = await readJson(auditAfterRejectionsResponse, "LIVE_AUDIT_RESPONSE_INVALID");
  safeAssert(JSON.stringify(auditAfterRejections.audit) === JSON.stringify(auditBeforeRejections.audit), "LIVE_REJECTED_MANAGEMENT_CHANGED_AUDIT");
  const targetAfterRejections = await recordRead(targetCookie, checked.accounts.target);
  safeAssert(targetAfterRejections?.value === targetBefore.value && targetAfterRejections?.version === targetBefore.version, "LIVE_REJECTED_MANAGEMENT_CHANGED_RESOURCE");
  const anonymousWrite = await makeRequest(`/api/records/${checked.accounts.administrator.resource.id}`, {
    method: "PATCH", originHeader: true,
    body: { value: checked.accounts.administrator.writeValue, version: checked.accounts.administrator.resource.version },
  });
  requireStatus(anonymousWrite, 401, "LIVE_ANONYMOUS_WRITE_NOT_DENIED");
  const afterAnonymousWrite = await recordRead(adminCookie, checked.accounts.administrator);
  safeAssert(afterAnonymousWrite?.value === adminBefore.value && afterAnonymousWrite?.version === adminBefore.version, "LIVE_ANONYMOUS_WRITE_MUTATED_RESOURCE");
  const crossPrincipalWrite = await makeRequest(`/api/records/${checked.accounts.member.resource.id}`, {
    method: "PATCH", cookie: adminCookie, originHeader: true,
    body: { value: checked.accounts.member.writeValue, version: checked.accounts.member.resource.version },
  });
  requireStatus(crossPrincipalWrite, 404, "LIVE_CROSS_PRINCIPAL_WRITE_NOT_DENIED");
  const allowed = await makeRequest(`/api/records/${encodeURIComponent(checked.accounts.administrator.resource.id)}`, {
    method: "PATCH", cookie: adminCookie, originHeader: true,
    body: { value: checked.accounts.administrator.writeValue, version: checked.accounts.administrator.resource.version },
  });
  requireStatus(allowed, 200, "LIVE_ALLOWED_WRITE_REJECTED");
  const allowedData = await readJson(allowed, "LIVE_ALLOWED_WRITE_RESPONSE_INVALID");
  safeAssert(allowedData.value === checked.accounts.administrator.writeValue, "LIVE_ALLOWED_WRITE_RESULT_INVALID");
  const adminAfterWrite = await recordRead(adminCookie, checked.accounts.administrator);
  safeAssert(adminAfterWrite?.value === checked.accounts.administrator.writeValue && adminAfterWrite?.version === checked.accounts.administrator.resource.version + 1, "LIVE_ALLOWED_WRITE_NOT_PERSISTED");
  const denied = await makeRequest(`/api/records/${encodeURIComponent(checked.accounts.member.resource.id)}`, {
    method: "PATCH", cookie: memberCookie, originHeader: true,
    body: { value: checked.accounts.member.writeValue, version: checked.accounts.member.resource.version },
  });
  requireStatus(denied, 403, "LIVE_DENIED_WRITE_NOT_DENIED");
  const memberAfter = await recordRead(memberCookie, checked.accounts.member);
  safeAssert(memberAfter?.value === checked.accounts.member.resource.value && memberAfter?.version === checked.accounts.member.resource.version, "LIVE_DENIED_WRITE_MUTATED_RESOURCE");

  const targetDenied = await makeRequest(`/api/records/${encodeURIComponent(checked.accounts.target.resource.id)}`, {
    method: "PATCH", cookie: targetCookie, originHeader: true,
    body: { value: checked.accounts.target.writeValue, version: checked.accounts.target.resource.version },
  });
  requireStatus(targetDenied, 403, "LIVE_TARGET_WRITE_NOT_DENIED_BEFORE_GRANT");
  const auditBefore = auditAfterRejections;
  const grant = await makeRequest("/api/policy", { method: "POST", cookie: adminCookie, originHeader: true, body: { subjectId: checked.accounts.target.subjectId, permission: "projects.write", operation: "grant" } });
  requireStatus(grant, 200, "LIVE_MANAGEMENT_GRANT_REJECTED");
  const grantData = await readJson(grant, "LIVE_MANAGEMENT_GRANT_RESPONSE_INVALID");
  safeAssert(Number.isSafeInteger(grantData.revision) && grantData.revision > 0, "LIVE_MANAGEMENT_GRANT_RESPONSE_INVALID");
  const targetWrite = await makeRequest(`/api/records/${encodeURIComponent(checked.accounts.target.resource.id)}`, {
    method: "PATCH", cookie: targetCookie, originHeader: true,
    body: { value: checked.accounts.target.writeValue, version: checked.accounts.target.resource.version },
  });
  requireStatus(targetWrite, 200, "LIVE_GRANTED_WRITE_REJECTED");
  const revoke = await makeRequest("/api/policy", { method: "POST", cookie: adminCookie, originHeader: true, body: { subjectId: checked.accounts.target.subjectId, permission: "projects.write", operation: "revoke" } });
  requireStatus(revoke, 200, "LIVE_MANAGEMENT_REVOKE_REJECTED");
  const revokeData = await readJson(revoke, "LIVE_MANAGEMENT_REVOKE_RESPONSE_INVALID");
  safeAssert(revokeData.revision === grantData.revision + 1, "LIVE_MANAGEMENT_REVOKE_RESPONSE_INVALID");
  const auditAfterResponse = await makeRequest("/api/policy", { cookie: adminCookie });
  requireStatus(auditAfterResponse, 200, "LIVE_AUDIT_READ_REJECTED");
  const auditAfter = await readJson(auditAfterResponse, "LIVE_AUDIT_RESPONSE_INVALID");
  safeAssert(Array.isArray(auditAfter.audit) && auditAfter.audit.length === Math.min(50, auditBefore.audit.length + 2), "LIVE_GRANT_REVOKE_AUDIT_MISSING");
  const recentAudit = auditAfter.audit.slice(0, 2);
  safeAssert(recentAudit[0]?.operation === "revoke" && recentAudit[1]?.operation === "grant" && recentAudit.every((event) => event.actorId === checked.accounts.administrator.subjectId && event.targetId === checked.accounts.target.subjectId && event.permission === "projects.write"), "LIVE_GRANT_REVOKE_AUDIT_INVALID");
  const auditKeys = ["actorId", "targetId", "permission", "operation", "revision", "recordedAt"].sort().join(",");
  safeAssert(recentAudit.every((event) => Object.keys(event).sort().join(",") === auditKeys && Number.isSafeInteger(event.recordedAt) && event.recordedAt > 0), "LIVE_GRANT_REVOKE_AUDIT_INVALID");
  safeAssert(recentAudit[0].revision === revokeData.revision && recentAudit[1].revision === grantData.revision && recentAudit[0].recordedAt >= recentAudit[1].recordedAt, "LIVE_GRANT_REVOKE_AUDIT_INVALID");
  const staleWrite = await makeRequest(`/api/records/${encodeURIComponent(checked.accounts.target.resource.id)}`, {
    method: "PATCH", cookie: targetCookie, originHeader: true,
    body: { value: checked.accounts.target.resource.value, version: checked.accounts.target.resource.version + 1 },
  });
  requireStatus(staleWrite, 403, "LIVE_REVOKED_WRITE_NOT_DENIED");
  const replay = await makeRequest("/api/records", { cookie: targetCookie });
  requireStatus(replay, 200, "LIVE_POST_REVOKE_READ_REJECTED");
  const replayData = await readJson(replay, "LIVE_POST_REVOKE_RESPONSE_INVALID");
  const targetRecord = replayData.records.find((record) => record.id === checked.accounts.target.resource.id);
  safeAssert(targetRecord?.value === checked.accounts.target.writeValue && targetRecord?.version === checked.accounts.target.resource.version + 1, "LIVE_POST_REVOKE_RESOURCE_STATE_INVALID");
  const signout = await makeRequest("/api/auth/sign-out", { method: "POST", cookie: adminCookie, originHeader: true });
  requireStatus(signout, 200, "LIVE_SIGNOUT_REJECTED");
  const replaySession = await makeRequest("/api/records", { cookie: adminCookie });
  requireStatus(replaySession, 401, "LIVE_SIGNOUT_REPLAY_ACCEPTED");
  return { httpScenariosPassed: true, liveAcceptanceComplete: false, requests, proof: "HTTP checks passed. Full live acceptance requires authorized same-deployed-D1 before/after verification of facts, revisions, audit and hidden partition resources around rejected operations." };
}

function loadFixtures(path) {
  if (!isAbsolute(path)) throw new Error("LIVE_FIXTURE_ABSOLUTE_PATH_REQUIRED");
  let value;
  try { value = JSON.parse(readFileSync(path, "utf8")); } catch { throw new Error("LIVE_FIXTURE_JSON_INVALID"); }
  return validateFixtures(value);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 4) throw new Error("USAGE: npm run accept:live -- https://test.workers.dev /absolute/path/to/untracked-fixtures.json");
    const { origin, fixturePath } = validateLiveTarget(process.argv[2], process.argv[3]);
    const fixtures = loadFixtures(fixturePath);
    const result = await runLiveAcceptance({ origin, fixtures });
    console.log(`LIVE_HTTP_SCENARIOS_PASSED requests=${result.requests}`);
    console.log("LIVE_ACCEPTANCE_INCOMPLETE: authorized same-deployed-D1 before/after verification of rejected-operation state is required.");
    console.log("This is a run result, not persisted deployment proof. Keep fixtures and credentials out of reports.");
  } catch (error) {
    console.error(error instanceof Error ? error.message : "LIVE_ACCEPTANCE_REJECTED");
    process.exitCode = 1;
  }
}
