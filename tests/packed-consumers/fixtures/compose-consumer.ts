import {
  accept,
  createAuthorizer,
  forAction,
  type Source,
  type SourceOutcome,
  type SourceQuery,
} from "@mizan/compose";

type HostContext = { readonly principalId: string };
type Grant = { readonly permission: string; readonly effect: "grant" | "deny" };
const knownActions = ["records:read", "access:grant", "access:revoke"] as const;
const binding = { subjectId: "principal-1", partitionKey: "local-fixture", scope: {} } as const;
const acceptance = { consistency: "current", maxAgeMs: 5_000 } as const;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Packed compose consumer failed: ${message}`);
}

function sourceFor(facts: readonly Grant[]): Source<HostContext> {
  return {
    contribution: "permissions",
    recognitionDomains: [],
    resolve: async (query: SourceQuery<HostContext>): Promise<SourceOutcome> => ({
      status: "complete",
      binding: { ...binding, subjectId: query.context.principalId, action: query.action },
      contribution: "permissions",
      recognitionDomains: [],
      snapshot: { knownActions, facts },
      assurance: { consistency: "current", dataAsOf: query.startedAt },
    }),
  };
}

function authorizerFor(facts: readonly Grant[], sourceOverride?: Source<HostContext>) {
  const source = accept(sourceOverride ?? sourceFor(facts), acceptance);
  return createAuthorizer({
    policy: { riskLevels: ["low"] },
    bindContext: (context: HostContext) => ({ ...binding, subjectId: context.principalId }),
    actions: {
      "records:read": { source, recognitionRequirements: [] },
      "access:grant": { source, recognitionRequirements: [] },
      "access:revoke": { source, recognitionRequirements: [] },
    },
    routes: { "*": { source, recognitionRequirements: [] } },
    clock: () => 1_000,
  });
}

type FileResource = { readonly id: string };
const isFileResource = (value: unknown): value is FileResource =>
  typeof value === "object" && value !== null && "id" in value && typeof value.id === "string";

type ExactAction = typeof knownActions[number];
type HostRequest = {
  readonly verifiedContext: HostContext | null;
  readonly completeFacts: readonly Grant[];
};

// The host authenticates verifiedContext and supplies a complete trusted snapshot.
// This middleware demonstrates enforcement, not token verification or a database read.
function requirePermission(action: ExactAction) {
  return async (request: HostRequest): Promise<{ readonly status: number }> => {
    if (request.verifiedContext === null) return { status: 401 };
    const authorization = authorizerFor(request.completeFacts).forContext(request.verifiedContext);
    return { status: await authorization.can(action) ? 200 : 403 };
  };
}

const auditLimit = 8;
type AuditEntry = {
  readonly actorId: string;
  readonly permission: string;
  readonly at: number;
  readonly action: "access:grant" | "access:revoke";
  readonly outcome: "allowed" | "denied";
};

/** Host-owned example wrapper. The host supplies storage, audit, and write consistency. */
function createAdministrativeHost(
  request: ReturnType<ReturnType<typeof authorizerFor>["forContext"]>,
  state: Set<string>,
  audit: AuditEntry[],
  withHostWriteBoundary: <Result>(operation: () => Promise<Result>) => Promise<Result>,
  hostAudit: { readonly actorId: string; readonly now: () => number },
) {
  async function change(action: "access:grant" | "access:revoke", permission: string): Promise<boolean> {
    return withHostWriteBoundary(async () => {
      const allowed = await request.can(action);
      audit.push({ actorId: hostAudit.actorId, permission, at: hostAudit.now(), action, outcome: allowed ? "allowed" : "denied" });
      if (audit.length > auditLimit) audit.shift();
      if (!allowed) return false;
      if (action === "access:grant") state.add(permission);
      else state.delete(permission);
      return true;
    });
  }
  return {
    grant: (permission: string) => change("access:grant", permission),
    revoke: (permission: string) => change("access:revoke", permission),
  };
}

export async function run(): Promise<void> {
  const allowedRequest = authorizerFor([
    { permission: "records:read", effect: "grant" },
    { permission: "access:grant", effect: "grant" },
    { permission: "access:revoke", effect: "grant" },
  ]).forContext({ principalId: "principal-1" });
  assert(await allowedRequest.can("records:read"), "known exact colon key allows through compose");

  let observations = 0;
  let confirmations = 0;
  let frozen = false;
  const grantSource = accept(sourceFor([]), acceptance);
  const grantRule = forAction<HostContext>().action("records:read", isFileResource).observe(({ confirmation, resource }) => {
    observations += 1;
    if (frozen) return { status: "deny" };
    return {
      status: resource.id === "file-1" ? "match" as const : "no-match" as const,
      confirmCurrent: (candidate) => {
        confirmations += 1;
        return candidate === confirmation ? { status: "confirmed" as const } : { status: "shared-unavailable" as const, code: "wrong-confirmation" };
      },
    };
  });
  const grantAuthorizer = createAuthorizer({
    policy: { riskLevels: ["low"] },
    bindContext: (context: HostContext) => ({ ...binding, subjectId: context.principalId }),
    actions: { "records:read": { source: grantSource, recognitionRequirements: [], grant: grantRule } },
    clock: () => 1_000,
  });
  const granted = await grantAuthorizer.forContext({ principalId: "principal-1" }).decide("records:read", { id: "file-1" });
  assert(granted.outcome === "allow" && granted.code === "granted", "packed grant observation allows a confirmed resource");
  assert(Number(observations) === 1 && Number(confirmations) === 1, "packed grant uses one joint observation and one confirmation");
  const deniedGrant = await grantAuthorizer.forContext({ principalId: "principal-1" }).decide("records:read", { id: "file-2" });
  assert(deniedGrant.outcome === "deny" && deniedGrant.code === "no-applicable-grant", "packed grant rejects a non-matching resource");
  assert(Number(observations) === 2 && Number(confirmations) === 2, "packed grant confirms each observed decision exactly once");
  frozen = true;
  const frozenGrant = await grantAuthorizer.forContext({ principalId: "principal-1" }).decide("records:read", { id: "file-1" });
  assert(frozenGrant.outcome === "deny" && frozenGrant.code === "condition-denied", "packed grant cannot override a shared freeze");
  assert(Number(observations) === 3 && Number(confirmations) === 2, "a shared denial needs no confirmation");
  const noRule = authorizerFor([]).forContext({ principalId: "principal-1" });
  const noRuleDecision = await noRule.decide("records:read");
  assert(noRuleDecision.outcome === "deny" && noRuleDecision.code === "no-applicable-grant", "packed action without a grant rule remains denied");
  assert(Number(observations) === 3 && Number(confirmations) === 2, "without opt-in, neither host callback runs");

  const deniedRequest = authorizerFor([
    { permission: "records:read", effect: "grant" },
    { permission: "records:read", effect: "deny" },
  ]).forContext({ principalId: "principal-1" });
  const denial = await deniedRequest.decide("records:read");
  assert(denial.outcome === "deny" && denial.code === "explicit-deny", "explicit denial overrides composed grant");

  const unknownRequest = authorizerFor([
    { permission: "*", effect: "grant" },
  ]).forContext({ principalId: "principal-1" });
  const unknown = await unknownRequest.decideDynamic({ action: "records.archive" });
  assert(unknown.outcome === "deny" && unknown.code === "unknown-action", "unknown wildcard-covered key denies by default");

  const sourceFault = new Error("expected host source failure");
  const failingSource: Source<HostContext> = {
    ...sourceFor([]),
    resolve: async () => { throw sourceFault; },
  };
  let observedFault: unknown;
  try {
    await authorizerFor([], failingSource).forContext({ principalId: "principal-1" }).decide("records:read");
  } catch (error) {
    observedFault = error;
  }
  assert(observedFault === sourceFault, "a rejected async source preserves the exact developer error through the installed package");

  const middleware = requirePermission("records:read");
  assert((await middleware({ verifiedContext: null, completeFacts: [] })).status === 401, "middleware rejects a missing verified identity");
  assert((await middleware({ verifiedContext: { principalId: "principal-2" }, completeFacts: [{ permission: "records:read", effect: "grant" }] })).status === 200, "middleware permits a known grant for the bound verified identity");
  assert((await middleware({ verifiedContext: { principalId: "principal-1" }, completeFacts: [{ permission: "records:read", effect: "grant" }, { permission: "records:read", effect: "deny" }] })).status === 403, "middleware enforces denial overriding a grant");
  assert((await middleware({ verifiedContext: { principalId: "principal-1" }, completeFacts: [] })).status === 403, "middleware enforces default denial without trusted grants");

  const unknownAdministration = await unknownRequest.decideDynamic({ action: "access:unknown" });
  assert(unknownAdministration.outcome === "deny" && unknownAdministration.code === "unknown-action", "unknown administration action denies despite a wildcard grant");

  const state = new Set<string>();
  const audit: AuditEntry[] = [];
  const host = createAdministrativeHost(
    allowedRequest,
    state,
    audit,
    async (operation) => operation(),
    { actorId: "principal-1", now: () => 1_000 },
  );
  assert(await host.grant("reports:read"), "host wrapper authorizes a grant operation");
  assert(state.has("reports:read"), "host-owned fixture store records the grant");
  assert(await host.revoke("reports:read"), "host wrapper authorizes a revoke operation");
  assert(!state.has("reports:read"), "host-owned fixture store removes the grant");
  assert(audit.length === 2 && audit[0]?.outcome === "allowed", "host wrapper records successful administration");
  assert(audit[0]?.actorId === "principal-1" && audit[0]?.permission === "reports:read" && audit[0]?.at === 1_000, "host audit retains actor, target and trusted fixture time");
  const deniedState = new Set<string>();
  const deniedAudit: AuditEntry[] = [];
  const deniedAdministrator = authorizerFor([
    { permission: "access:grant", effect: "grant" },
    { permission: "access:grant", effect: "deny" },
  ]).forContext({ principalId: "principal-1" });
  const deniedHost = createAdministrativeHost(deniedAdministrator, deniedState, deniedAudit, async (operation) => operation(), { actorId: "principal-1", now: () => 1_000 });
  assert(!(await deniedHost.grant("reports:read")), "host wrapper rejects a denied operation");
  assert(deniedAudit[0]?.outcome === "denied" && deniedState.size === 0, "denied operation is audited without a write");
  for (let index = 0; index < 10; index += 1) await host.revoke(`reports:${index}`);
  assert(Number(audit.length) === auditLimit, "host-owned audit retention stays bounded");

  // This local boundary is a fixture, not a Mizan transaction. A real host must
  // implement it with its own transaction, lock, or other consistency guarantee.
  // Mizan authorizes the operation; it does not own persistence, audit, or atomicity.
}
