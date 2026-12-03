import { createMizan, evaluate, inspectAccess, toPublic, type AccessInspectionAdapter, type InspectionAction } from "@mizan/core";
import { expandRoles } from "@mizan/core/normalization";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Packed core consumer failed: ${message}`);
}

const codeMapped: AccessInspectionAdapter<"records:read" | "records:manage", "orgId"> = {
  organizationField: "orgId",
  actionCatalog: ["records:read", "records:manage"],
  roleDefinitions: { kind: "code", definitions: [
    { name: "reader", actions: [{ action: "records:read" }] },
    { name: "auditor", actions: [{ action: "records:read" }] },
  ] },
  async read() {
    return { status: "ok", assignments: [
      { id: "a1", principalId: "p-1", roleName: "reader", scope: { kind: "organization", id: "org-a" } },
      { id: "a2", principalId: "p-1", roleName: "auditor", scope: { kind: "organization", id: "org-a" } },
    ], directEntries: [] };
  },
};
let activeFilterClock = Date.parse("2025-06-02T10:00:00.000Z");
let activeFilterClockCalls = 0;
const activeFilterMapped: AccessInspectionAdapter<"records:read", "orgId"> = {
  organizationField: "orgId",
  actionCatalog: ["records:read"],
  roleDefinitions: { kind: "code", definitions: [{ name: "reader", actions: [{ action: "records:read" }] }] },
  async read() {
    activeFilterClock = Date.parse("2025-06-02T18:00:00.000Z");
    return { status: "ok", assignments: [
      { id: "permanent", principalId: "p-1", roleName: "reader", scope: { kind: "organization", id: "org-a" } },
      { id: "start-inclusive", principalId: "p-1", roleName: "reader", scope: { kind: "organization", id: "org-a" }, startsAt: "2025-06-02T10:00:00.000Z" },
      { id: "expired", principalId: "p-1", roleName: "reader", scope: { kind: "organization", id: "org-a" }, expiresAt: "2025-06-02T10:00:00.000Z" },
      { id: "future", principalId: "p-1", roleName: "reader", scope: { kind: "organization", id: "org-a" }, startsAt: "2025-06-02T11:00:00.000Z" },
      { id: "schedule-open", principalId: "p-1", roleName: "reader", scope: { kind: "organization", id: "org-a" }, schedule: { timezone: "UTC", weeks: [{ day: "monday", times: [{ start: "09:00", end: "17:00" }] }] } },
      { id: "schedule-closed", principalId: "p-1", roleName: "reader", scope: { kind: "organization", id: "org-a" }, schedule: { timezone: "UTC", weeks: [{ day: "tuesday", times: [{ start: "09:00", end: "17:00" }] }] } },
      { id: "overlap-unclassified", principalId: "p-1", roleName: "reader", scope: { kind: "organization", id: "org-a" }, startsAt: "2025-06-02T11:00:00.000Z", schedule: { timezone: "UTC", weeks: [{ day: "tuesday", times: [{ start: "09:00", end: "17:00" }] }] } },
    ], directEntries: [
      { id: "direct-future", principalId: "p-1", action: "records:read", effect: "grant", scope: { kind: "global" }, startsAt: "2025-06-03T00:00:00.000Z" },
    ] };
  },
};
if (false) {
  // @ts-expect-error inactive-status selection is not part of the partial inspection API
  void inspectAccess(activeFilterMapped, { principalId: "p-1", orgId: "org-a" }, { assignmentStatuses: ["expired"] });
}
const storedMapped: AccessInspectionAdapter<"records:read" | "records:manage", "workspaceId"> = {
  organizationField: "workspaceId",
  actionCatalog: ["records:read", "records:manage"],
  roleDefinitions: { kind: "stored" },
  async read() {
    return { status: "ok", assignments: [], directEntries: [], roleDefinitions: [] };
  },
};
if (false) {
  // @ts-expect-error a tenant-bound adapter requires its host-defined scope field
  void inspectAccess(codeMapped, { principalId: "p-1" });
}
// @ts-expect-error the adapter action catalog cannot be narrowed to a different catalog
const invalidAction: AccessInspectionAdapter<"records:read", "orgId"> = { ...codeMapped };
void invalidAction;
// @ts-expect-error role-definition actions cannot carry direct-entry identity fields
const invalidRoleAction: InspectionAction<"records:read"> = { action: "records:read", effect: "grant" };
void invalidRoleAction;

export async function run(): Promise<void> {
  const decisionOnly = createMizan();
  decisionOnly.registerSource("decisions", {
    async resolve() { return { status: "facts", facts: [{ permission: "records:read", effect: "grant" }] }; },
  });
  assert((await decisionOnly.forPrincipal("p-1").can("records:read")), "decision-only source works without inspection support");

  const inspection = await inspectAccess(codeMapped, { principalId: "p-1", orgId: "org-a" });
  if (false) {
    // @ts-expect-error report is available only after narrowing status to ok
    void inspection.report;
  }
  assert(inspection.status === "ok", "code-owned inspection returns a report");
  if (inspection.status === "ok") {
    const action: "records:read" | "records:manage" | undefined = inspection.report.roleAssignments[0]?.actions[0]?.action;
    assert(action === "records:read", "packed inspection retains the typed code-defined action");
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
  const activeReport = await inspectAccess(activeFilterMapped, { principalId: "p-1", orgId: "org-a" }, { now: () => {
    activeFilterClockCalls += 1;
    return activeFilterClock;
  } });
  assert(activeReport.status === "ok", "active-only packed inspection returns a complete report");
  if (activeReport.status === "ok") {
    assert(activeFilterClockCalls === 1, "packed inspection captures the injected instant once before read");
    assert(activeReport.report.roleAssignments.map(({ id }) => id).join(",") === "permanent,start-inclusive,schedule-open",
      "packed inspection includes active rows and excludes expired, future, closed-schedule, and unclassified overlap rows");
    assert(activeReport.report.directAllows.length === 1 && activeReport.report.directAllows[0]?.id === "direct-future",
      "default active filtering leaves direct-entry report behavior unchanged");
    assert(activeReport.report.directDenies.length === 0 && Object.keys(activeReport.report).sort().join(",") === "directAllows,directDenies,roleAssignments",
      "active-only report preserves all report arrays and its existing shape");
  }
  const stored = await inspectAccess(storedMapped, { principalId: "p-1", workspaceId: "org-a" });
  assert(stored.status === "ok" && stored.report.directDenies.length === 0, "stored definitions support the required host scope");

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
