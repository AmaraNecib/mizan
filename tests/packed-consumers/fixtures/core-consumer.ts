import * as core from "@mizan/core";
import {
  defineStates,
  evaluate,
  inspectAccess,
  toPublic,
  type AccessInspectionAdapter,
  type AccessInspectionOptions,
  type AccessInspectionResult,
  type AccessInspectionReadContext,
  type AssignmentStates,
  type AssignmentStatus,
  type InspectionAction,
  type ScheduleWindow,
  type SupportedAssignmentStatuses,
} from "@mizan/core";
import { expandRoles } from "@mizan/core/normalization";

type PackedRootInspectionResult = AccessInspectionResult<"records:read">;
const rootInspectionResultTypeProbe: PackedRootInspectionResult | undefined = undefined;
void rootInspectionResultTypeProbe;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Packed core consumer failed: ${message}`);
}

const codeStates = defineStates("ACTIVE", "FUTURE");
const allStates = defineStates("ACTIVE", "FUTURE", "OUTSIDE_SCHEDULE", "EXPIRED");
const literalRoleDefinitions = { kind: "code", definitions: [
  { name: "reader", actions: [{ action: "records:read" }] },
  { name: "auditor", actions: [{ action: "records:read" }] },
] } as const;
const codeMapped: AccessInspectionAdapter<"records:read" | "records:manage", "orgId", typeof codeStates> = {
  states: codeStates,
  organizationField: "orgId",
  actionCatalog: ["records:read", "records:manage"],
  roleDefinitions: literalRoleDefinitions,
  async read() {
    return { status: "ok", assignments: [
      { id: "a1", principalId: "p-1", roleName: "reader", scope: { kind: "organization", id: "org-a" } },
      { id: "a2", principalId: "p-1", roleName: "auditor", scope: { kind: "organization", id: "org-a" } },
    ], directEntries: [] };
  },
};
const broadMapped: AccessInspectionAdapter<"records:read", "orgId", typeof allStates, true> = {
  supportsAllOrganizations: true,
  states: allStates,
  organizationField: "orgId",
  actionCatalog: ["records:read"],
  roleDefinitions: { kind: "code", definitions: [{ name: "reader", actions: [{ action: "records:read" }] }] },
  async read(query) {
    if ("organizationScope" in query && query.organizationScope !== "all-organizations") {
      throw new Error("unexpected broad query selector");
    }
    return { status: "ok", assignments: [
      { id: "acme-reader", principalId: "p-1", roleName: "reader", scope: { kind: "organization", id: "org-a" } },
      { id: "beta-reader", principalId: "p-1", roleName: "reader", scope: { kind: "organization", id: "org-b" } },
    ], directEntries: [
      { id: "global-grant", principalId: "p-1", action: "records:read", effect: "grant", scope: { kind: "global" } },
      { id: "beta-deny", principalId: "p-1", action: "records:read", effect: "deny", scope: { kind: "organization", id: "org-b" } },
    ] };
  },
};
const stateAlias = codeMapped.states;
const activeState: "active" = stateAlias.ACTIVE;
const futureState: "future" = stateAlias.FUTURE;
void activeState;
void futureState;
const packedSaraAssignment = {
  id: "sara-finance-acme",
  principalId: "p-1",
  roleName: "reader",
  scope: { kind: "organization" as const, id: "org-a" },
  startsAt: "2026-01-08T00:00:00Z",
  expiresAt: "2026-01-19T09:00:00Z",
  schedule: { timezone: "UTC", weeks: [{ day: "monday" as const, times: [{ start: "09:00", end: "17:00" }] }] },
  restrictions: { resource: "invoice", source: "role-assignment" },
};
const packedDirectGrant = {
  id: "direct-future",
  principalId: "p-1",
  action: "records:read" as const,
  effect: "grant" as const,
  scope: { kind: "global" as const },
  startsAt: "2026-02-01T00:00:00Z",
};
const activeFilterReadContexts: AccessInspectionReadContext<SupportedAssignmentStatuses<typeof allStates>>[] = [];
const activeFilterMapped: AccessInspectionAdapter<"records:read", "orgId", typeof allStates> = {
  states: allStates,
  organizationField: "orgId",
  actionCatalog: ["records:read"],
  roleDefinitions: { kind: "code", definitions: [{ name: "reader", actions: [{ action: "records:read" }] }] },
  async read(_query, context) {
    activeFilterReadContexts.push(context);
    return { status: "ok", assignments: [packedSaraAssignment], directEntries: [packedDirectGrant] };
  },
};
const futureOnlyStates = defineStates("FUTURE");
let futureOnlyReads = 0;
const futureOnlyMapped: AccessInspectionAdapter<"records:read", "orgId", typeof futureOnlyStates> = {
  ...activeFilterMapped,
  states: futureOnlyStates,
  async read() {
    futureOnlyReads += 1;
    return { status: "ok", assignments: [packedSaraAssignment], directEntries: [packedDirectGrant] };
  },
};
const unavailableMapped: AccessInspectionAdapter<"records:read", "orgId", typeof allStates> = {
  ...activeFilterMapped,
  async read() { return { status: "unavailable" }; },
};
if (false) {
  // @ts-expect-error this adapter does not advertise expired assignments
  void inspectAccess(codeMapped, { principalId: "p-1", orgId: "org-a" }, { assignmentStatuses: ["expired"] });
  // @ts-expect-error a scoped-only adapter cannot accept an all-organizations query
  void inspectAccess(codeMapped, { principalId: "p-1", organizationScope: "all-organizations" });
  // @ts-expect-error the broad query still requires the explicit selector value
  void inspectAccess(broadMapped, { principalId: "p-1", organizationScope: "all" });
  // @ts-expect-error all-organizations query cannot also name an organization
  void inspectAccess(broadMapped, { principalId: "p-1", orgId: "org-a", organizationScope: "all-organizations" });
  // @ts-expect-error helper output exposes only requested canonical properties
  void stateAlias.EXPIRED;
  // @ts-expect-error explicit state values remain literal-narrow through the adapter property
  const invalidStateValue: "expired" = stateAlias.FUTURE;
  void invalidStateValue;
  void inspectAccess(codeMapped, { principalId: "p-1", orgId: "org-a" }, { assignmentStatuses: ["future", "active"] });
  void inspectAccess(activeFilterMapped, { principalId: "p-1", orgId: "org-a" }, { assignmentStatuses: "all-supported" });
  // @ts-expect-error misspelled state keys are not accepted
  defineStates("FUTUER");
  // @ts-expect-error a status must be selected as a supported array item or all-supported
  void inspectAccess(codeMapped, { principalId: "p-1", orgId: "org-a" }, { assignmentStatuses: "expired" });
}
const storedStates = defineStates("ACTIVE");
const storedMapped: AccessInspectionAdapter<"records:read" | "records:manage", "workspaceId", typeof storedStates> = {
  states: storedStates,
  organizationField: "workspaceId",
  actionCatalog: ["records:read", "records:manage"],
  roleDefinitions: { kind: "stored" },
  async read() {
    return {
      status: "ok",
      assignments: [{ id: "stored-reader", principalId: "p-1", roleName: "reader", scope: { kind: "organization", id: "org-a" } }],
      directEntries: [],
      roleDefinitions: [{ name: "reader", actions: [{ action: "records:read" }] }],
    };
  },
};
if (false) {
  // @ts-expect-error a tenant-bound adapter requires its host-defined scope field; this is not an all-organizations query
  void inspectAccess(codeMapped, { principalId: "p-1" });
}
const { states: _missingStates, ...withoutStates } = codeMapped;
void _missingStates;
// @ts-expect-error every adapter must declare its supported states
const invalidMissingStates: AccessInspectionAdapter<"records:read" | "records:manage", "orgId", typeof codeStates> = withoutStates;
void invalidMissingStates;

function inspectWith<States extends AssignmentStates>(
  adapter: AccessInspectionAdapter<"records:read" | "records:manage", "orgId", States>,
  options: AccessInspectionOptions<SupportedAssignmentStatuses<States>>,
) {
  return inspectAccess(adapter, { principalId: "p-1", orgId: "org-a" }, options);
}
if (false) {
  // @ts-expect-error the generic wrapper preserves codeMapped's active/future state subset
  void inspectWith(codeMapped, { assignmentStatuses: ["expired"] });
}
// Widening to AssignmentStates loses the adapter's subset and cannot prove EXPIRED unsupported.
const widenedAdapter: AccessInspectionAdapter<"records:read" | "records:manage", "orgId", AssignmentStates> = codeMapped;
const widenedOptions: AccessInspectionOptions<SupportedAssignmentStatuses<AssignmentStates>> = { assignmentStatuses: ["expired"] };
void widenedAdapter;
void widenedOptions;

// @ts-expect-error the adapter action catalog cannot be narrowed to a different catalog
const invalidAction: AccessInspectionAdapter<"records:read", "orgId", typeof codeStates> = { ...codeMapped };
void invalidAction;
// @ts-expect-error role-definition actions cannot carry direct-entry identity fields
const invalidRoleAction: InspectionAction<"records:read"> = { action: "records:read", effect: "grant" };
void invalidRoleAction;

export async function run(): Promise<void> {
  const retiredExecutionExports = ["createMizan", "Mizan", "PrincipalEvaluator", "can", "decide", "matchesPermission"] as const;
  for (const name of retiredExecutionExports) {
    assert(!Object.hasOwn(core, name), `retired core export ${name} is absent at runtime`);
  }

  const broadResult = await inspectAccess(broadMapped, { principalId: "p-1", organizationScope: "all-organizations" });
  assert(broadResult.status === "ok", "explicit broad query returns a complete report");
  if (broadResult.status === "ok") {
    assert(broadResult.report.roleAssignments.map(({ id }) => id).join(",") === "acme-reader,beta-reader",
      "broad reports preserve distinct organization assignment origins");
    assert(broadResult.report.directAllows[0]?.scope.kind === "global" && broadResult.report.directDenies[0]?.scope.kind === "organization",
      "broad reports preserve global grant and organization denial origins");
    const betaOnly = broadResult.report.roleAssignments.filter((assignment) => assignment.scope.kind === "organization" && assignment.scope.id === "org-b");
    assert(betaOnly.length === 1 && betaOnly[0]?.id === "beta-reader", "consumers can filter a broad report locally with Array.filter");
    const arrays: readonly (readonly unknown[])[] = [broadResult.report.roleAssignments, broadResult.report.directAllows, broadResult.report.directDenies];
    assert(arrays.length === 3, "successful broad reports keep every collection present");
  }
  const decisionOnly = evaluate({
    action: "records:read",
    at: 1_000,
    snapshot: { knownActions: ["records:read"], facts: [{ permission: "records:read", effect: "grant" }] },
  });
  assert(decisionOnly.outcome === "allow", "direct evaluator works without composition");

  const inspection = await inspectAccess({ ...codeMapped, roleDefinitions: literalRoleDefinitions }, { principalId: "p-1", orgId: "org-a" });
  if (false) {
    // @ts-expect-error report is available only after narrowing status to ok
    void inspection.report;
  }
  assert(inspection.status === "ok", "code-owned inspection returns a report");
  if (inspection.status === "ok") {
    const action: "records:read" | "records:manage" | undefined = inspection.report.roleAssignments[0]?.actions[0]?.action;
    assert(action === "records:read", "packed inspection retains the typed code-defined action");
    const role: "reader" | "auditor" | undefined = inspection.report.roleAssignments[0]?.roleName;
    assert(role === "reader", "packed inspection retains literal code-owned role names");
    if (false) {
      // @ts-expect-error the adapter does not declare this role
      const misspelledRole: (typeof inspection.report.roleAssignments)[number]["roleName"] = "auditro";
      void misspelledRole;
    }
    const auditorRows = inspection.report.roleAssignments.filter((assignment) => assignment.roleName === "auditor");
    assert(auditorRows.length === 1 && auditorRows[0]?.id === "a2", "consumer can filter role rows without losing origin identity");
    assert(inspection.report.roleAssignments.filter((assignment) => assignment.actions.some((item) => item.action === "records:read")).length === 2,
      "the same action remains separately attributed to both roles");
    const noFactsDecision = evaluate({ action: "records:read", at: 1_000, snapshot: { knownActions: ["records:read"], facts: [] } });
    assert(noFactsDecision.outcome === "deny" && inspection.report.roleAssignments.length === 2,
      "an inspection report describes records and does not itself grant a decision");
    // @ts-expect-error an action outside the adapter catalog cannot be inferred from the report
    const invalidReportAction: "records:archive" | undefined = inspection.report.roleAssignments[0]?.actions[0]?.action;
    void invalidReportAction;
    if (false) {
      // @ts-expect-error complete success reports expose readonly arrays
      inspection.report.directAllows = [];
    }
  }
  const transitions: readonly [string, AssignmentStatus, ScheduleWindow][] = [
    ["2026-01-07T12:00:00Z", "future", "closed"],
    ["2026-01-08T00:00:00Z", "outside-schedule", "closed"],
    ["2026-01-09T12:00:00Z", "outside-schedule", "closed"],
    ["2026-01-12T10:00:00Z", "active", "open"],
    ["2026-01-19T09:00:00Z", "expired", "open"],
    ["2026-01-23T12:00:00Z", "expired", "closed"],
    ["2026-01-26T10:00:00Z", "expired", "open"],
  ];
  for (let index = 0; index < transitions.length; index += 1) {
    const [at, expectedStatus, expectedWindow] = transitions[index]!;
    let clockCalls = 0;
    const result = await inspectAccess(activeFilterMapped, { principalId: "p-1", orgId: "org-a" }, {
      now: () => { clockCalls += 1; return Date.parse(at); },
      assignmentStatuses: "all-supported",
    });
    assert(result.status === "ok", "packed all-supported inspection returns a complete report");
    if (result.status === "ok") {
      const [row] = result.report.roleAssignments;
      assert(result.report.roleAssignments.length === 1 && row?.id === "sara-finance-acme" && row.assignmentStatus === expectedStatus && row.scheduleWindow === expectedWindow,
        `packed status transition at ${at} is exact`);
      assert(row.startsAt === "2026-01-08T00:00:00Z" && row.expiresAt === "2026-01-19T09:00:00Z" && row.restrictions?.source === "role-assignment",
        "packed report preserves original assignment bounds and restrictions");
      assert(result.report.directAllows.length === 1 && result.report.directAllows[0]?.id === "direct-future" && result.report.directDenies.length === 0,
        "assignment selection does not filter direct entries");
      assert(Object.keys(result.report).sort().join(",") === "directAllows,directDenies,roleAssignments",
        "packed report keeps all arrays and its existing top-level shape");
    }
    const context = activeFilterReadContexts[index];
    assert(clockCalls === 1 && context?.instant === Date.parse(at), "packed read receives the one captured epoch instant");
    assert(context?.assignmentStatuses.join(",") === "active,future,outside-schedule,expired", "all-supported means exactly the adapter's advertised states");
    assert(Object.isFrozen(context) && Object.isFrozen(context?.assignmentStatuses), "packed read context and selection are immutable");
  }

  const defaultFuture = await inspectAccess(activeFilterMapped, { principalId: "p-1", orgId: "org-a" }, { now: () => Date.parse("2026-01-07T12:00:00Z") });
  assert(defaultFuture.status === "ok" && defaultFuture.report.roleAssignments.length === 0 && defaultFuture.report.directAllows.length === 1,
    "omitted selection means active only and leaves direct entries alone");
  const selectedFuture = await inspectAccess(activeFilterMapped, { principalId: "p-1", orgId: "org-a" }, {
    now: () => Date.parse("2026-01-07T12:00:00Z"), assignmentStatuses: ["future"],
  });
  assert(selectedFuture.status === "ok" && selectedFuture.report.roleAssignments[0]?.assignmentStatus === "future",
    "a supported singleton selection returns the matching inactive assignment");
  const unsupportedDefault = await inspectAccess(futureOnlyMapped, { principalId: "p-1", orgId: "org-a" }, { now: () => Date.parse("2026-01-07T12:00:00Z") });
  assert(unsupportedDefault.status === "unsupported" && futureOnlyReads === 0,
    "a missing ACTIVE capability is unsupported before read, never widened");
  const uncheckedInspect = inspectAccess as unknown as (adapter: unknown, query: unknown, options: unknown) => Promise<unknown>;
  const unsupportedBroad = await uncheckedInspect(futureOnlyMapped, { principalId: "p-1", organizationScope: "all-organizations" }, undefined);
  assert(typeof unsupportedBroad === "object" && unsupportedBroad !== null &&
    "status" in unsupportedBroad && unsupportedBroad.status === "unsupported" && futureOnlyReads === 0,
    "scoped-only adapters reject broad requests before reading");
  let missingOrganizationRejected = false;
  try {
    await uncheckedInspect(codeMapped, { principalId: "p-1" }, undefined);
  } catch (error) {
    missingOrganizationRejected = error instanceof Error && /organization/i.test(error.message);
  }
  assert(missingOrganizationRejected, "omitting organization scope is invalid, never broad");
  const unsupportedSelection = await uncheckedInspect(futureOnlyMapped, { principalId: "p-1", orgId: "org-a" }, {
    now: () => Date.parse("2026-01-07T12:00:00Z"), assignmentStatuses: ["expired"],
  });
  assert(typeof unsupportedSelection === "object" && unsupportedSelection !== null &&
    "status" in unsupportedSelection && unsupportedSelection.status === "unsupported" && futureOnlyReads === 0,
    "a valid but unadvertised status selection is unsupported before read");
  const unavailable = await inspectAccess(unavailableMapped, { principalId: "p-1", orgId: "org-a" }, {
    now: () => Date.parse("2026-01-12T10:00:00Z"), assignmentStatuses: ["active"],
  });
  assert(unavailable.status === "unavailable" && !("report" in unavailable), "unavailable inspection never returns a partial report");
  const stored = await inspectAccess(storedMapped, { principalId: "p-1", workspaceId: "org-a" });
  assert(stored.status === "ok" && stored.report.roleAssignments[0]?.actions[0]?.action === "records:read",
    "packed stored definitions map a nonempty assignment");
  const removedStoredGrant: AccessInspectionAdapter<"records:read" | "records:manage", "orgId", typeof storedStates> = {
    states: storedStates,
    organizationField: "orgId",
    actionCatalog: ["records:read", "records:manage"],
    roleDefinitions: { kind: "stored" },
    async read() {
      return {
        status: "ok",
        assignments: [{ id: "reader-after-revoke", principalId: "p-1", roleName: "reader", scope: { kind: "organization", id: "org-a" } }],
        directEntries: [],
        roleDefinitions: [{ name: "reader", actions: [] }],
      };
    },
  };
  const revoked = await inspectAccess(removedStoredGrant, { principalId: "p-1", orgId: "org-a" });
  assert(revoked.status === "ok" && revoked.report.roleAssignments[0]?.roleName === "reader" &&
    revoked.report.roleAssignments[0]?.actions.length === 0,
  "a still-present stored role with its grant removed does not regain the code-owned grant");

  const normalized = expandRoles(
    [{ name: "reader", permissions: [{ permission: "records:read", effect: "grant" }] }],
    [{ roleName: "reader" }],
  );
  assert(normalized.facts.length === 1, "normalization subpath emits the assigned permission");
  assert(normalized.facts[0]?.permission === "records:read", "colon key remains exact through normalization");

  const base = {
    action: "records:read",
    at: 1_000,
    snapshot: { knownActions: ["records:read"], facts: normalized.facts },
  } as const;
  const allowed = evaluate(base);
  assert(allowed.outcome === "allow", "known direct grant allows");
  assert(allowed.code === "granted", "known grant reports its decision code");

  const denied = evaluate({
    ...base,
    snapshot: {
      ...base.snapshot,
      facts: [...base.snapshot.facts, { permission: "records:read", effect: "deny" as const }],
    },
  });
  assert(denied.outcome === "deny" && denied.code === "explicit-deny", "matching denial overrides a grant");

  const unknown = evaluate({
    ...base,
    action: "records:archive",
    snapshot: { knownActions: [], facts: [{ permission: "*", effect: "grant" }] },
  });
  assert(unknown.outcome === "deny" && unknown.code === "unknown-action", "unknown wildcard-covered key denies by default");

  const publicDecision = toPublic(allowed);
  assert(publicDecision.allowed, "public projection exposes the allowed boolean");
  assert(Object.keys(publicDecision).length === 1, "public projection exposes no internal decision fields");
}
