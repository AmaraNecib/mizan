import { accept, createAuthorizer, type Source, type SourceOutcome, type SourceQuery } from "@mizan/compose";
import { policyCommandInsertBindings, policyCommandInsertSql, protectedResourceWriteBindings, protectedResourceWriteSql } from "./guard-statements";
import { hasTrustedOrigin, requestD1Session, requestServices } from "./runtime";

const maxDecisionAgeMs = 250;
const managedPermissions = new Set(["projects.read", "projects.write"]);
type Principal = { id: string; sessionToken: string };
type Fact = { permission: string; effect: "grant" | "deny" };
type Resource = { resourceId: string; partitionId: string; ownerPrincipalId: string; value: string; version: number };
type AuthContext = {
  principalId: string;
  partitionId: string;
  role: "member" | "administrator";
  policyRevision: number;
  snapshotAtMs: number;
  facts: Fact[];
};
type SnapshotRow = {
  partition_id: string;
  role: "member" | "administrator";
  revision: number;
  snapshot_at_ms: number;
  permission_key: string | null;
  effect: "grant" | "deny" | null;
  resource_id: string | null;
  owner_principal_id: string | null;
  value: string | null;
  version: number | null;
};
type PolicyOperation = "grant" | "deny" | "revoke";

export class HttpFault extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

async function verifiedPrincipal(request: Request): Promise<Principal> {
  const { auth } = requestServices();
  const result = await auth.api.getSession({ headers: request.headers });
  if (!result?.session || !result.user.id || !result.session.token) throw new HttpFault(401, "Sign in to access projects.");
  return { id: result.user.id, sessionToken: result.session.token };
}

async function loadRequestSnapshot(principal: Principal, resourceId?: string) {
  const { partitionId } = requestServices();
  const d1Session = requestD1Session();
  const { results } = await d1Session.prepare(`
    SELECT m.partition_id, m.role, p.revision,
           CAST(unixepoch('subsec') * 1000 AS INTEGER) AS snapshot_at_ms,
           f.permission_key, f.effect, r.resource_id, r.owner_principal_id, r.value, r.version
    FROM host_partition_membership AS m
    JOIN partition_policy_revision AS p ON p.partition_id = m.partition_id
    JOIN host_active_session AS s
      ON s.session_id = ? AND s.principal_id = m.principal_id AND s.partition_id = m.partition_id
     AND s.revoked_at_ms IS NULL AND s.expires_at_ms > CAST(unixepoch('subsec') * 1000 AS INTEGER)
    LEFT JOIN authorization_fact AS f ON f.partition_id = m.partition_id AND f.subject_principal_id = m.principal_id
    LEFT JOIN protected_resource AS r
      ON r.partition_id = m.partition_id AND r.owner_principal_id = m.principal_id
     AND (? IS NULL OR r.resource_id = ?)
    WHERE m.principal_id = ? AND m.partition_id = ?
  `).bind(principal.sessionToken, resourceId ?? null, resourceId ?? null, principal.id, partitionId).all<SnapshotRow>();
  const first = results[0];
  if (!first) throw new HttpFault(401, "Sign in to access projects.");
  const factsByKey = new Map<string, Fact>();
  const resourcesById = new Map<string, Resource>();
  for (const row of results) {
    if (row.permission_key && row.effect) factsByKey.set(`${row.permission_key}\u0000${row.effect}`, { permission: row.permission_key, effect: row.effect });
    if (row.resource_id && row.owner_principal_id && row.value !== null && row.version !== null) {
      resourcesById.set(row.resource_id, { resourceId: row.resource_id, partitionId: row.partition_id, ownerPrincipalId: row.owner_principal_id, value: row.value, version: row.version });
    }
  }
  return {
    d1Session,
    context: { principalId: principal.id, partitionId: first.partition_id, role: first.role, policyRevision: first.revision, snapshotAtMs: first.snapshot_at_ms, facts: [...factsByKey.values()] } satisfies AuthContext,
    resources: [...resourcesById.values()],
  };
}

function makeAuthorizer(context: AuthContext) {
  const source: Source<AuthContext> = {
    contribution: "project-permissions",
    recognitionDomains: ["project-permissions"],
    resolve(query: SourceQuery<AuthContext>): SourceOutcome {
      return {
        status: "complete",
        binding: { subjectId: query.subjectId, partitionKey: query.partitionKey, action: query.action, scope: query.scope },
        contribution: "project-permissions", recognitionDomains: ["project-permissions"],
        snapshot: { knownActions: ["projects.read", "projects.write", "projects.manage", "projects.audit"], facts: query.context.facts },
        assurance: { consistency: "current", dataAsOf: query.context.snapshotAtMs, revision: String(query.context.policyRevision) },
      };
    },
  };
  const sourcePlan = accept(source, { consistency: "current", maxAgeMs: maxDecisionAgeMs });
  return createAuthorizer({
    policy: { riskLevels: ["private"] },
    bindContext: (value: AuthContext) => ({ subjectId: value.principalId, partitionKey: value.partitionId, scope: { partition: value.partitionId } }),
    actions: {
      "projects.read": { source: sourcePlan, recognitionRequirements: ["project-permissions"] },
      "projects.write": { source: sourcePlan, recognitionRequirements: ["project-permissions"] },
      "projects.manage": { source: sourcePlan, recognitionRequirements: ["project-permissions"] },
      "projects.audit": { source: sourcePlan, recognitionRequirements: ["project-permissions"] },
    },
  });
}

export async function workspaceIdentity(request: Request) {
  const principal = await verifiedPrincipal(request);
  const { context } = await loadRequestSnapshot(principal);
  return { principalId: principal.id, partitionId: context.partitionId };
}

export async function listRecords(request: Request) {
  const principal = await verifiedPrincipal(request);
  const snapshot = await loadRequestSnapshot(principal);
  const allowed = await makeAuthorizer(snapshot.context).forContext(snapshot.context).can("projects.read");
  if (!allowed) throw new HttpFault(403, "Project access denied.");
  return { principalId: principal.id, partitionId: snapshot.context.partitionId, records: snapshot.resources.map((record) => ({ id: record.resourceId, value: record.value, version: record.version })) };
}

export async function updateRecord(request: Request, input: { id: string; value: string; version: number }) {
  const principal = await verifiedPrincipal(request);
  if (!hasTrustedOrigin(request)) throw new HttpFault(403, "Request origin is not trusted.");
  if (!input.id || typeof input.value !== "string" || input.value.length > 240 || !Number.isSafeInteger(input.version) || input.version < 0) throw new HttpFault(400, "Invalid project update.");
  const snapshot = await loadRequestSnapshot(principal, input.id);
  const record = snapshot.resources.find((candidate) => candidate.resourceId === input.id);
  if (!record) throw new HttpFault(404, "Project not found.");
  if (record.version !== input.version) throw new HttpFault(409, "Project changed. Refresh and retry.");
  const authorizer = makeAuthorizer(snapshot.context).forContext(snapshot.context);
  if (!await authorizer.can("projects.read") || !await authorizer.can("projects.write")) throw new HttpFault(403, "Project access denied.");
  const changed = await snapshot.d1Session.prepare(protectedResourceWriteSql).bind(...protectedResourceWriteBindings({
    value: input.value, resourceId: record.resourceId, partitionId: snapshot.context.partitionId, principalId: principal.id,
    expectedResourceVersion: record.version, expectedPolicyRevision: snapshot.context.policyRevision,
    sessionId: principal.sessionToken, decisionDeadlineMs: snapshot.context.snapshotAtMs + maxDecisionAgeMs,
  })).run();
  if (changed.meta.changes !== 1) throw new HttpFault(409, "Authorization or project state changed. Refresh and retry.");
  return { id: record.resourceId, value: input.value, version: record.version + 1 };
}

async function requireManager(request: Request, mutation = false) {
  const principal = await verifiedPrincipal(request);
  if (mutation && !hasTrustedOrigin(request)) throw new HttpFault(403, "Request origin is not trusted.");
  const snapshot = await loadRequestSnapshot(principal);
  if (snapshot.context.role !== "administrator") throw new HttpFault(403, "Project management denied.");
  const authorizer = makeAuthorizer(snapshot.context).forContext(snapshot.context);
  if (!await authorizer.can("projects.manage")) throw new HttpFault(403, "Project management denied.");
  return { principal, snapshot };
}

export async function listPolicyAudit(request: Request) {
  const { snapshot } = await requireManager(request);
  const { results } = await snapshot.d1Session.prepare(`
    SELECT actor_principal_id AS actorId, subject_principal_id AS targetId,
           permission_key AS permission, operation, resulting_revision AS revision, recorded_at_ms AS recordedAt
    FROM policy_audit WHERE partition_id = ? ORDER BY audit_id DESC LIMIT 50
  `).bind(snapshot.context.partitionId).all();
  return { partitionId: snapshot.context.partitionId, audit: results };
}

export async function mutatePolicy(request: Request, input: { subjectId: string; permission: string; operation: PolicyOperation }) {
  const { principal, snapshot } = await requireManager(request, true);
  if (!input.subjectId || !managedPermissions.has(input.permission) || !["grant", "deny", "revoke"].includes(input.operation)) throw new HttpFault(400, "Invalid policy command.");
  if (input.subjectId === principal.id) throw new HttpFault(400, "Choose another project member.");
  const membership = await snapshot.d1Session.prepare("SELECT 1 AS found FROM host_partition_membership WHERE principal_id = ? AND partition_id = ?")
    .bind(input.subjectId, snapshot.context.partitionId).first();
  if (!membership) throw new HttpFault(404, "Project member not found.");
  const allowed = await makeAuthorizer(snapshot.context).forContext(snapshot.context).can("projects.manage");
  if (!allowed) throw new HttpFault(403, "Project management denied.");
  const now = Date.now();
  const commandId = crypto.randomUUID();
  const result = await snapshot.d1Session.prepare(`${policyCommandInsertSql} RETURNING command_id`).bind(...policyCommandInsertBindings({
    commandId, partitionId: snapshot.context.partitionId, actorPrincipalId: principal.id,
    subjectPrincipalId: input.subjectId, permissionKey: input.permission, operation: input.operation,
    expectedRevision: snapshot.context.policyRevision, decisionDeadlineMs: snapshot.context.snapshotAtMs + maxDecisionAgeMs,
    recordedAtMs: now, sessionId: principal.sessionToken,
  })).first<{ command_id: string }>();
  if (result?.command_id !== commandId) throw new HttpFault(409, "Authorization state changed. Refresh and retry.");
  return { operation: input.operation, subjectId: input.subjectId, permission: input.permission, revision: snapshot.context.policyRevision + 1 };
}
