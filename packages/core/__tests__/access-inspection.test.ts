import { describe, expect, it } from "bun:test";
import { evaluate } from "../src/direct-evaluation.js";
import { createMizan, type AuthorizationFact } from "../src/index.js";
import { defineStates, inspectAccess, type AccessInspectionAdapter, type AssignmentStates } from "../src/access-inspection.js";
import { handleInspectionRequest } from "./fixtures/access-inspection-host.js";

const definitions = [{ name: "finance", actions: [
  { action: "invoice:approve", scope: { kind: "organization" as const, id: "acme" }, startsAt: "2025-01-01T00:00:00.000Z", expiresAt: "2026-01-01T00:00:00.000Z", restrictions: { resource: "invoice" } },
  { action: "invoice:delete", scope: { kind: "organization" as const, id: "beta" } },
] }] as const;

const betaAcmeDirectEntries = [
  { id: "global-grant", principalId: "sara", action: "invoice:approve", effect: "grant", scope: { kind: "global" } },
  { id: "beta-deny", principalId: "sara", action: "invoice:approve", effect: "deny", scope: { kind: "organization", id: "beta" } },
] as const;

const fixedInspectionInstant = Date.parse("2025-06-02T10:00:00.000Z");
const testAssignmentStates = defineStates("ACTIVE", "FUTURE", "OUTSIDE_SCHEDULE", "EXPIRED");
type TestAccessInspectionAdapter = AccessInspectionAdapter<"invoice:approve" | "invoice:read", "orgId", typeof testAssignmentStates>;

function inspectAt<Action extends string, OrganizationField extends string, States extends AssignmentStates>(
  source: AccessInspectionAdapter<Action, OrganizationField, States>,
  query: { readonly principalId: string } & Record<OrganizationField, string>,
  now: () => number,
) {
  return inspectAccess(source, query, { now });
}

function adapter(overrides: Partial<Omit<TestAccessInspectionAdapter, "states">> = {}) {
  return {
    organizationField: "orgId",
    actionCatalog: ["invoice:approve", "invoice:read", "invoice:delete"],
    roleDefinitions: { kind: "stored" },
    states: testAssignmentStates,
    async read() {
      return {
        status: "ok" as const,
        assignments: [
          { id: "a1", principalId: "sara", roleName: "finance", scope: { kind: "organization" as const, id: "acme" }, startsAt: "2025-01-01T00:00:00.000Z", expiresAt: "2026-01-01T00:00:00.000Z" },
          { id: "a2", principalId: "sara", roleName: "finance", scope: { kind: "organization" as const, id: "acme" }, expiresAt: "2027-01-01T00:00:00.000Z" },
          { id: "a3", principalId: "sara", roleName: "finance", scope: { kind: "organization" as const, id: "beta" }, expiresAt: "2024-01-01T00:00:00.000Z" },
        ],
        directEntries: [
          { id: "d1", principalId: "sara", action: "invoice:approve" as const, effect: "grant" as const, scope: { kind: "global" as const }, startsAt: "2025-02-01T00:00:00Z", restrictions: { resource: "invoice" } },
          { id: "d2", principalId: "sara", action: "invoice:approve" as const, effect: "deny" as const, scope: { kind: "organization" as const, id: "acme" }, expiresAt: "2025-12-31T23:59:59Z", schedule: { timezone: "UTC", weeks: [{ day: "monday" as const, times: [{ start: "09:00", end: "17:00" }] }] } },
          { id: "d3", principalId: "sara", action: "invoice:approve" as const, effect: "deny" as const, scope: { kind: "organization" as const, id: "beta" } },
        ],
        roleDefinitions: definitions,
      };
    },
    ...overrides,
  } satisfies TestAccessInspectionAdapter;
}

describe("inspectAccess", () => {
  it("inspects all organizations only when the adapter declares broad support", async () => {
    const broadContexts: string[][] = [];
    const broadSource: AccessInspectionAdapter<
      "invoice:approve",
      "orgId",
      typeof testAssignmentStates,
      true
    > = {
      supportsAllOrganizations: true,
      organizationField: "orgId",
      actionCatalog: ["invoice:approve"],
      roleDefinitions: { kind: "stored" },
      states: testAssignmentStates,
      async read(query, context) {
        expect(query).toEqual({ principalId: "sara", organizationScope: "all-organizations" });
        expect(Object.isFrozen(query)).toBe(true);
        broadContexts.push([...context.assignmentStatuses]);
        return {
          status: "ok",
          assignments: [
            { id: "acme-active", principalId: "sara", roleName: "finance_manager", scope: { kind: "organization", id: "acme" } },
            { id: "beta-expired", principalId: "sara", roleName: "finance_manager", scope: { kind: "organization", id: "beta" }, expiresAt: "2025-01-01T00:00:00Z" },
            { id: "nour-active", principalId: "sara", roleName: "auditor", scope: { kind: "organization", id: "nour" } },
          ],
          directEntries: [
            { id: "global-grant", principalId: "sara", action: "invoice:approve", effect: "grant", scope: { kind: "global" } },
            { id: "beta-deny", principalId: "sara", action: "invoice:approve", effect: "deny", scope: { kind: "organization", id: "beta" } },
          ],
          roleDefinitions: [
            { name: "finance_manager", actions: [{ action: "invoice:approve", scope: { kind: "organization", id: "acme" } }] },
            { name: "auditor", actions: [{ action: "invoice:approve", scope: { kind: "organization", id: "nour" } }] },
          ],
        };
      },
    };
    let narrowReads = 0;
    const narrowSource = adapter({ async read() {
      narrowReads += 1;
      return { status: "ok", assignments: [], directEntries: [], roleDefinitions: [] };
    } });
    const allQuery = { principalId: "sara", organizationScope: "all-organizations" } as const;
    const active = await inspectAccess(broadSource, allQuery, { now: () => fixedInspectionInstant });
    expect(active.status).toBe("ok");
    if (active.status !== "ok") throw new Error("expected complete broad report");
    expect(active.report.roleAssignments.map(({ id, assignmentStatus, scope }) => ({ id, assignmentStatus, scope }))).toEqual([
      { id: "acme-active", assignmentStatus: "active", scope: { kind: "organization", id: "acme" } },
      { id: "nour-active", assignmentStatus: "active", scope: { kind: "organization", id: "nour" } },
    ]);
    expect(active.report.directAllows.map(({ id, scope }) => ({ id, scope }))).toEqual([{ id: "global-grant", scope: { kind: "global" } }]);
    expect(active.report.directDenies).toEqual([{ id: "beta-deny", principalId: "sara", action: "invoice:approve", effect: "deny", scope: { kind: "organization", id: "beta" } }]);
    expect(active.report.roleAssignments.map(({ actions }) => actions[0]?.scope)).toEqual([
      { kind: "organization", id: "acme" },
      { kind: "organization", id: "nour" },
    ]);

    const history = await inspectAccess(broadSource, allQuery, {
      now: () => fixedInspectionInstant,
      assignmentStatuses: ["active", "expired"],
    });
    expect(history.status).toBe("ok");
    if (history.status !== "ok") throw new Error("expected complete history report");
    expect(history.report.roleAssignments.map(({ id, assignmentStatus, scope }) => ({ id, assignmentStatus, scope }))).toEqual([
      { id: "acme-active", assignmentStatus: "active", scope: { kind: "organization", id: "acme" } },
      { id: "beta-expired", assignmentStatus: "expired", scope: { kind: "organization", id: "beta" } },
      { id: "nour-active", assignmentStatus: "active", scope: { kind: "organization", id: "nour" } },
    ]);
    expect(broadContexts).toEqual([["active"], ["active", "expired"]]);

    const narrowTyped = narrowSource as unknown as AccessInspectionAdapter<"invoice:approve", "orgId", typeof testAssignmentStates, false>;
    const unsupported = await inspectAccess(narrowTyped, allQuery as never);
    expect(unsupported).toEqual({ status: "unsupported" });
    expect(narrowReads).toBe(0);

    const narrowBetaAdapter = adapter({ async read() {
      return {
        status: "ok",
        assignments: [{ id: "sara-beta-expired", principalId: "sara", roleName: "finance", scope: { kind: "organization", id: "beta" }, expiresAt: "2024-01-01T00:00:00.000Z" }],
        directEntries: betaAcmeDirectEntries,
        roleDefinitions: definitions,
      };
    } });
    const narrowBeta = await inspectAt(narrowBetaAdapter, { principalId: "sara", orgId: "beta" }, () => fixedInspectionInstant);
    expect(narrowBeta).toEqual({ status: "ok", report: { roleAssignments: [], directAllows: [{ ...betaAcmeDirectEntries[0] }], directDenies: [{ ...betaAcmeDirectEntries[1] }] } });
    const narrowBetaHistory = await inspectAccess(narrowBetaAdapter, { principalId: "sara", orgId: "beta" }, { now: () => fixedInspectionInstant, assignmentStatuses: ["expired"] });
    expect(narrowBetaHistory).toMatchObject({ status: "ok", report: { roleAssignments: [{ id: "sara-beta-expired", assignmentStatus: "expired" }] } });

    const betaView = await inspectAccess(narrowBetaAdapter, { principalId: "sara", orgId: "beta" });
    const acmeView = await inspectAccess(narrowBetaAdapter, { principalId: "sara", orgId: "acme" });
    expect(betaView).toMatchObject({ status: "ok", report: { directAllows: [{ id: "global-grant" }], directDenies: [{ id: "beta-deny" }] } });
    expect(acmeView).toMatchObject({ status: "ok", report: { directAllows: [{ id: "global-grant" }], directDenies: [] } });

    const decisionFacts: AuthorizationFact[] = betaAcmeDirectEntries.map(({ action, effect, scope }) => ({
      permission: action,
      effect,
      ...(scope.kind === "organization" ? { scope: scope.id } : {}),
    }));
    const authorizer = createMizan();
    authorizer.registerSource("direct-entries", { async resolve() { return { status: "facts", facts: decisionFacts }; } });
    const principal = authorizer.forPrincipal("sara");
    await expect(principal.decide("invoice:approve", { scope: "beta" })).resolves.toMatchObject({ decision: "deny", reason: "matching-denial" });
    await expect(principal.decide("invoice:approve", { scope: "acme" })).resolves.toMatchObject({ decision: "allow" });

    let getterCalls = 0;
    const ambiguous = Object.defineProperties({}, {
      principalId: { enumerable: true, value: "sara" },
      orgId: { enumerable: true, value: "beta" },
      organizationScope: { enumerable: true, get() { getterCalls += 1; return "all-organizations"; } },
    });
    await expect(inspectAccess(broadSource, ambiguous as never)).rejects.toThrow(/query|data property/i);
    expect(getterCalls).toBe(0);
  });
  it("returns a scoped read-only report with original origins, identity, and restrictions", async () => {
    const report = await inspectAccess(adapter(), { principalId: "sara", orgId: "acme" }, { now: () => fixedInspectionInstant });
    expect(report.status).toBe("ok");
    if (report.status !== "ok") throw new Error("expected complete report");
    expect(report.report.roleAssignments).toHaveLength(2);
    expect(report.report.roleAssignments[0]).toMatchObject({ id: "a1", startsAt: "2025-01-01T00:00:00.000Z", expiresAt: "2026-01-01T00:00:00.000Z", actions: [{ action: "invoice:approve", startsAt: "2025-01-01T00:00:00.000Z", expiresAt: "2026-01-01T00:00:00.000Z", restrictions: { resource: "invoice" } }] });
    expect(report.report.roleAssignments[1]).toMatchObject({ id: "a2", expiresAt: "2027-01-01T00:00:00.000Z" });
    expect(report.report.roleAssignments[0]?.actions.some((action) => action.action === "invoice:delete")).toBe(false);
    expect(report.report.directAllows).toHaveLength(1);
    expect(report.report.directAllows[0]).toMatchObject({ id: "d1", scope: { kind: "global" }, startsAt: "2025-02-01T00:00:00Z", restrictions: { resource: "invoice" } });
    expect(report.report.directDenies).toHaveLength(1);
    expect(report.report.directDenies[0]).toMatchObject({ id: "d2", scope: { kind: "organization", id: "acme" }, expiresAt: "2025-12-31T23:59:59Z", schedule: { timezone: "UTC" } });
    expect(Object.isFrozen(report.report.roleAssignments)).toBe(true);
    expect(report.report.directAllows).not.toContainEqual(expect.objectContaining({ id: "d2" }));
  });

  it("returns only assignments active at one captured instant by bounds and recurring schedule", async () => {
    const result = await inspectAt(adapter({ async read() {
      return {
        status: "ok",
        assignments: [
          { id: "permanent", principalId: "sara", roleName: "finance", scope: { kind: "organization", id: "acme" } },
          { id: "start-inclusive", principalId: "sara", roleName: "finance", scope: { kind: "organization", id: "acme" }, startsAt: "2025-06-02T10:00:00.000Z" },
          { id: "future", principalId: "sara", roleName: "finance", scope: { kind: "organization", id: "acme" }, startsAt: "2025-06-02T11:00:00.000Z" },
          { id: "expired", principalId: "sara", roleName: "finance", scope: { kind: "organization", id: "acme" }, expiresAt: "2025-06-02T10:00:00.000Z" },
          { id: "schedule-open", principalId: "sara", roleName: "finance", scope: { kind: "organization", id: "acme" }, schedule: { timezone: "UTC", weeks: [{ day: "monday", times: [{ start: "09:00", end: "17:00" }] }] } },
          { id: "schedule-closed", principalId: "sara", roleName: "finance", scope: { kind: "organization", id: "acme" }, schedule: { timezone: "UTC", weeks: [{ day: "tuesday", times: [{ start: "09:00", end: "17:00" }] }] } },
          { id: "overlap-inactive", principalId: "sara", roleName: "finance", scope: { kind: "organization", id: "acme" }, startsAt: "2025-06-02T11:00:00.000Z", schedule: { timezone: "UTC", weeks: [{ day: "tuesday", times: [{ start: "09:00", end: "17:00" }] }] } },
        ],
        directEntries: [],
        roleDefinitions: definitions,
      };
    } }), { principalId: "sara", orgId: "acme" }, () => fixedInspectionInstant);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") throw new Error("expected complete report");
    expect(result.report.roleAssignments.map(({ id }) => id)).toEqual(["permanent", "start-inclusive", "schedule-open"]);
    expect(result.report.directAllows).toEqual([]);
    expect(result.report.directDenies).toEqual([]);
  });

  it("returns unavailable without a partial report when host grant reads succeed but deny acquisition fails", async () => {
    const acquisitions: string[] = [];
    const hostAdapter = adapter({ async read() {
      const grants = await (async () => {
        acquisitions.push("grants");
        return { status: "ok" as const, entries: [{ id: "grant", permission: "invoice:approve" }] };
      })();
      if (grants.status !== "ok") return { status: "unavailable" as const };
      const denials = await (async () => {
        acquisitions.push("denials");
        return { status: "unavailable" as const };
      })();
      if (denials.status !== "ok") return { status: "unavailable" as const };
      return {
        status: "ok" as const,
        assignments: [],
        directEntries: [],
        roleDefinitions: [],
      };
    } });

    const result = await inspectAccess(hostAdapter, { principalId: "sara", orgId: "beta" });
    expect(acquisitions).toEqual(["grants", "denials"]);
    expect(result).toEqual({ status: "unavailable" });
    expect(result).not.toHaveProperty("report");
  });

  it("returns a successful empty report when assignments exist but none are active", async () => {
    const result = await inspectAt(adapter({ async read() {
      return {
        status: "ok",
        assignments: [{ id: "future", principalId: "sara", roleName: "finance", scope: { kind: "organization", id: "acme" }, startsAt: "2025-06-02T11:00:00.000Z" }],
        directEntries: [],
        roleDefinitions: definitions,
      };
    } }), { principalId: "sara", orgId: "acme" }, () => fixedInspectionInstant);
    expect(result).toEqual({ status: "ok", report: { roleAssignments: [], directAllows: [], directDenies: [] } });
  });

  it("captures the clock once before read and rejects invalid clocks before reading", async () => {
    let clockCalls = 0;
    let reads = 0;
    let clockValue = fixedInspectionInstant;
    const source = adapter({ async read() {
      reads += 1;
      clockValue = Date.parse("2025-06-02T18:00:00.000Z");
      return {
        status: "ok",
        assignments: [{ id: "scheduled", principalId: "sara", roleName: "finance", scope: { kind: "organization", id: "acme" }, schedule: { timezone: "UTC", weeks: [{ day: "monday", times: [{ start: "09:00", end: "17:00" }] }] } }],
        directEntries: [],
        roleDefinitions: definitions,
      };
    } });
    const result = await inspectAt(source, { principalId: "sara", orgId: "acme" }, () => {
      clockCalls += 1;
      return clockValue;
    });
    expect(clockCalls).toBe(1);
    expect(reads).toBe(1);
    expect(result).toMatchObject({ status: "ok", report: { roleAssignments: [{ id: "scheduled" }] } });

    for (const value of [Number.NaN, 1.5, Number.MAX_SAFE_INTEGER]) {
      let invalidClockReads = 0;
      const invalidClockSource = adapter({ async read() {
        invalidClockReads += 1;
        return { status: "ok", assignments: [], directEntries: [], roleDefinitions: [] };
      } });
      await expect(inspectAt(invalidClockSource, { principalId: "sara", orgId: "acme" }, () => value))
        .rejects.toThrow(/clock|instant|timestamp/i);
      expect(invalidClockReads).toBe(0);
    }

    for (const invalidNow of [null, "not a clock"]) {
      let invalidOptionReads = 0;
      const invalidOptionSource = adapter({ async read() {
        invalidOptionReads += 1;
        return { status: "ok", assignments: [], directEntries: [], roleDefinitions: [] };
      } });
      await expect(inspectAccess(invalidOptionSource, { principalId: "sara", orgId: "acme" }, { now: invalidNow } as never))
        .rejects.toThrow(/clock/i);
      expect(invalidOptionReads).toBe(0);
    }

    let getterCalls = 0;
    let getterOptionReads = 0;
    const getterOptionSource = adapter({ async read() {
      getterOptionReads += 1;
      return { status: "ok", assignments: [], directEntries: [], roleDefinitions: [] };
    } });
    const getterOptions = Object.defineProperty({}, "now", { enumerable: true, get() {
      getterCalls += 1;
      return () => fixedInspectionInstant;
    } });
    await expect(inspectAccess(getterOptionSource, { principalId: "sara", orgId: "acme" }, getterOptions as never))
      .rejects.toThrow(/options|data object/i);
    expect(getterOptionReads).toBe(0);
    expect(getterCalls).toBe(0);
  });

  it("uses inclusive schedule starts and exclusive schedule ends for active filtering", async () => {
    const timedSchedule = (at: string) => inspectAt(adapter({ async read() {
      return {
        status: "ok",
        assignments: [{ id: "window", principalId: "sara", roleName: "finance", scope: { kind: "organization", id: "acme" }, schedule: { timezone: "UTC", weeks: [{ day: "monday", times: [{ start: "09:00", end: "17:00" }] }] } }],
        directEntries: [],
        roleDefinitions: definitions,
      };
    } }), { principalId: "sara", orgId: "acme" }, () => Date.parse(at));
    for (const [at, active] of [
      ["2025-06-02T09:00:00.000Z", true],
      ["2025-06-02T16:59:59.999Z", true],
      ["2025-06-02T17:00:00.000Z", false],
    ] as const) {
      const result = await timedSchedule(at);
      expect(result.status).toBe("ok");
      if (result.status !== "ok") throw new Error("expected complete report");
      expect(result.report.roleAssignments.map(({ id }) => id)).toEqual(active ? ["window"] : []);
    }
  });

  it("treats undefined declared optional fields as absent without weakening nested validation", async () => {
    const result = await inspectAccess(adapter({ async read() {
      return {
        status: "ok",
        assignments: [{ id: "a", principalId: "sara", roleName: "finance", scope: { kind: "organization", id: "acme" }, expiresAt: undefined }],
        directEntries: [{ id: "d", principalId: "sara", action: "invoice:read", effect: "grant", scope: { kind: "global" }, restrictions: undefined }],
        roleDefinitions: [{ name: "finance", actions: [{ action: "invoice:approve", scope: undefined, startsAt: undefined, restrictions: undefined, schedule: { timezone: "UTC", weeks: undefined, dates: [{ date: "2025-01-01", times: [] }] } }] }],
      } as never;
    } }), { principalId: "sara", orgId: "acme" });
    expect(result.status).toBe("ok");
    if (result.status !== "ok") throw new Error("expected complete report");
    expect(result.report.roleAssignments[0]).not.toHaveProperty("expiresAt");
    expect(result.report.roleAssignments[0]?.actions[0]).not.toHaveProperty("startsAt");
    expect(result.report.directAllows[0]).not.toHaveProperty("restrictions");
    expect(result.report.roleAssignments[0]?.actions[0]?.schedule).toEqual({ timezone: "UTC", dates: [{ date: "2025-01-01", times: [] }] });

    const codeOwned = await inspectAccess(adapter({
      roleDefinitions: { kind: "code", definitions: [{ name: "finance", actions: [{ action: "invoice:approve", expiresAt: undefined, schedule: { timezone: "UTC", weeks: [{ day: "monday", times: [] }], dates: undefined } }] }] },
      async read() {
        return { status: "ok", assignments: [{ id: "code-a", principalId: "sara", roleName: "finance", scope: { kind: "organization", id: "acme" } }], directEntries: [] };
      },
    }), { principalId: "sara", orgId: "acme" });
    expect(codeOwned).toMatchObject({ status: "ok", report: { roleAssignments: [{ id: "code-a", actions: [{ action: "invoice:approve" }] }] } });
    if (codeOwned.status === "ok") {
      const action = codeOwned.report.roleAssignments[0]?.actions[0];
      expect(action).not.toHaveProperty("expiresAt");
      expect(action?.schedule).toEqual({ timezone: "UTC", weeks: [{ day: "monday", times: [] }] });
      expect(action?.schedule).not.toHaveProperty("dates");
    }

    const invalidRestriction = adapter({ async read() {
      return { status: "ok", assignments: [], directEntries: [{
        id: "d", principalId: "sara", action: "invoice:read", effect: "grant", scope: { kind: "global" }, restrictions: { note: undefined },
      }], roleDefinitions: [] } as never;
    } });
    await expect(inspectAccess(invalidRestriction, { principalId: "sara", orgId: "acme" })).rejects.toThrow(/contract violation/i);
  });

  it("keeps validated request identity fixed while adapter reads are pending", async () => {
    let finishRead!: (value: unknown) => void;
    let receivedQuery: { principalId: string; orgId: string } | undefined;
    const pendingRead = new Promise<unknown>((resolve) => { finishRead = resolve; });
    const source = adapter({ async read(query) {
      receivedQuery = query;
      return await pendingRead as never;
    } });
    const request = { principalId: "sara", orgId: "acme" };
    const pendingInspection = inspectAccess(source, request);
    expect(receivedQuery).toEqual({ principalId: "sara", orgId: "acme" });
    expect(receivedQuery).not.toBe(request);
    expect(Object.isFrozen(receivedQuery)).toBe(true);
    request.principalId = "other";
    request.orgId = "beta";
    expect(receivedQuery).toEqual({ principalId: "sara", orgId: "acme" });
    finishRead({
      status: "ok",
      assignments: [{ id: "a-acme", principalId: "sara", roleName: "finance", scope: { kind: "organization", id: "acme" } }],
      directEntries: [],
      roleDefinitions: definitions,
    });
    const result = await pendingInspection;
    expect(result).toMatchObject({ status: "ok", report: { roleAssignments: [{ id: "a-acme" }] } });
  });

  it("keeps global role actions visible for every requested organization", async () => {
    const inspectFor = (orgId: string) => inspectAccess(adapter({ async read() {
      return { status: "ok", assignments: [{ id: "a", principalId: "sara", roleName: "finance", scope: { kind: "global" } }], directEntries: [], roleDefinitions: [{
        name: "finance",
        actions: [
          { action: "invoice:approve", scope: { kind: "global" } },
          { action: "invoice:read", scope: { kind: "organization", id: "beta" } },
        ],
      }] };
    } }), { principalId: "sara", orgId });

    const acme = await inspectFor("acme");
    const beta = await inspectFor("beta");
    if (acme.status !== "ok" || beta.status !== "ok") throw new Error("expected successful reports");
    expect(acme.report.roleAssignments[0]?.actions.map((action) => action.action)).toEqual(["invoice:approve"]);
    expect(beta.report.roleAssignments[0]?.actions.map((action) => action.action)).toEqual(["invoice:approve", "invoice:read"]);
  });

  it("returns all arrays for role-only, direct-only, and empty views", async () => {
    const roleOnly = await inspectAccess(adapter({ async read() {
      return { status: "ok", assignments: [{ id: "a", principalId: "sara", roleName: "finance", scope: { kind: "organization", id: "acme" } }], directEntries: [], roleDefinitions: definitions };
    } }), { principalId: "sara", orgId: "acme" });
    expect(roleOnly).toMatchObject({ status: "ok", report: { roleAssignments: [{ id: "a" }], directAllows: [], directDenies: [] } });

    const directOnly = await inspectAccess(adapter({ async read() {
      return { status: "ok", assignments: [], directEntries: [{ id: "d", principalId: "sara", action: "invoice:read", effect: "grant", scope: { kind: "organization", id: "acme" } }], roleDefinitions: [] };
    } }), { principalId: "sara", orgId: "acme" });
    expect(directOnly).toMatchObject({ status: "ok", report: { roleAssignments: [], directAllows: [{ id: "d" }], directDenies: [] } });

    const empty = await inspectAccess(adapter({ async read() { return { status: "ok", assignments: [], directEntries: [], roleDefinitions: [] }; } }), { principalId: "sara", orgId: "acme" });
    expect(empty).toEqual({ status: "ok", report: { roleAssignments: [], directAllows: [], directDenies: [] } });
  });

  it("supports code-owned mappings without falling back to removed stored definitions", async () => {
    const code = adapter({ roleDefinitions: { kind: "code", definitions }, async read() {
      return { status: "ok", assignments: [{ id: "a", principalId: "sara", roleName: "finance", scope: { kind: "organization", id: "acme" } }], directEntries: [] };
    } });
    const report = await inspectAccess(code, { principalId: "sara", orgId: "acme" });
    expect(report.status).toBe("ok");
    if (report.status === "ok") expect(report.report.roleAssignments[0]?.actions[0]?.action).toBe("invoice:approve");

    const stored = adapter({ async read() {
      return { status: "ok", assignments: [{ id: "a", principalId: "sara", roleName: "finance", scope: { kind: "organization", id: "acme" } }], directEntries: [], roleDefinitions: [] };
    } });
    await expect(inspectAccess(stored, { principalId: "sara", orgId: "acme" })).rejects.toThrow(/missing role definition/i);

    const missingOutOfScopeRole = adapter({ async read() {
      return { status: "ok", assignments: [{ id: "a-outside", principalId: "sara", roleName: "missing", scope: { kind: "organization", id: "beta" } }], directEntries: [], roleDefinitions: [] };
    } });
    expect(await inspectAccess(missingOutOfScopeRole, { principalId: "sara", orgId: "acme" })).toEqual({ status: "ok", report: { roleAssignments: [], directAllows: [], directDenies: [] } });
  });

  it("checks assignment identity only among applicable organizations", async () => {
    const foreignAndApplicable = adapter({ async read() {
      return { status: "ok", assignments: [
        { id: "shared", principalId: "sara", roleName: "missing-foreign-role", scope: { kind: "organization", id: "beta" } },
        { id: "shared", principalId: "sara", roleName: "finance", scope: { kind: "organization", id: "acme" } },
      ], directEntries: [], roleDefinitions: definitions };
    } });
    const scoped = await inspectAccess(foreignAndApplicable, { principalId: "sara", orgId: "acme" });
    expect(scoped).toMatchObject({ status: "ok", report: { roleAssignments: [{ id: "shared", roleName: "finance" }] } });

    const applicableDuplicates = adapter({ async read() {
      return { status: "ok", assignments: [
        { id: "same", principalId: "sara", roleName: "finance", scope: { kind: "organization", id: "acme" } },
        { id: "same", principalId: "sara", roleName: "finance", scope: { kind: "organization", id: "acme" } },
      ], directEntries: [], roleDefinitions: definitions };
    } });
    await expect(inspectAccess(applicableDuplicates, { principalId: "sara", orgId: "acme" })).rejects.toThrow(/duplicate assignment identity/i);

    const globalAndOrganizationDuplicates = adapter({ async read() {
      return { status: "ok", assignments: [
        { id: "same", principalId: "sara", roleName: "finance", scope: { kind: "global" } },
        { id: "same", principalId: "sara", roleName: "finance", scope: { kind: "organization", id: "acme" } },
      ], directEntries: [], roleDefinitions: definitions };
    } });
    await expect(inspectAccess(globalAndOrganizationDuplicates, { principalId: "sara", orgId: "acme" })).rejects.toThrow(/duplicate assignment identity/i);
  });

  it("rejects malformed foreign rows and rows for another principal", async () => {
    const malformedForeignAssignment = adapter({ async read() {
      return { status: "ok", assignments: [{ id: "a", principalId: "sara", roleName: "finance", scope: { kind: "organization", id: "beta" }, startsAt: "not-a-date" }], directEntries: [], roleDefinitions: definitions } as never;
    } });
    await expect(inspectAccess(malformedForeignAssignment, { principalId: "sara", orgId: "acme" })).rejects.toThrow(/contract violation/i);

    const malformedForeignEntry = adapter({ async read() {
      return { status: "ok", assignments: [], directEntries: [{ id: "d", principalId: "sara", action: "invoice:read", effect: "invalid", scope: { kind: "organization", id: "beta" } }], roleDefinitions: [] } as never;
    } });
    await expect(inspectAccess(malformedForeignEntry, { principalId: "sara", orgId: "acme" })).rejects.toThrow(/contract violation/i);

    const foreignPrincipalAssignment = adapter({ async read() {
      return { status: "ok", assignments: [{ id: "a", principalId: "other", roleName: "finance", scope: { kind: "organization", id: "beta" } }], directEntries: [], roleDefinitions: definitions };
    } });
    await expect(inspectAccess(foreignPrincipalAssignment, { principalId: "sara", orgId: "acme" })).rejects.toThrow(/another principal/i);

    const foreignPrincipalEntry = adapter({ async read() {
      return { status: "ok", assignments: [], directEntries: [{ id: "d", principalId: "other", action: "invoice:read", effect: "grant", scope: { kind: "organization", id: "beta" } }], roleDefinitions: [] };
    } });
    await expect(inspectAccess(foreignPrincipalEntry, { principalId: "sara", orgId: "acme" })).rejects.toThrow(/another principal/i);
  });

  it("copies role-action restrictions and schedules safely under both authorities", async () => {
    for (const authority of ["stored", "code"] as const) {
      const restrictions = { resource: { labels: ["invoice"] } };
      const dates = [{ date: "2025-01-01", times: [{ start: "09:00", end: "17:00" }] }];
      const definition = { name: "finance", actions: [{
        action: "invoice:approve",
        restrictions,
        schedule: { timezone: "UTC", weeks: undefined, dates },
      }] };
      const source = adapter({
        roleDefinitions: authority === "code" ? { kind: "code", definitions: [definition] } : { kind: "stored" },
        async read() {
          return {
            status: "ok",
            assignments: [{ id: "a", principalId: "sara", roleName: "finance", scope: { kind: "organization", id: "acme" } }],
            directEntries: [],
            ...(authority === "stored" ? { roleDefinitions: [definition] } : {}),
          } as never;
        },
      });
      const result = await inspectAccess(source, { principalId: "sara", orgId: "acme" });
      if (result.status !== "ok") throw new Error(`expected ${authority} definitions to succeed`);
      const action = result.report.roleAssignments[0]?.actions[0];
      expect(action?.restrictions).toEqual({ resource: { labels: ["invoice"] } });
      expect(action?.restrictions).not.toBe(restrictions);
      expect(action?.schedule).toEqual({ timezone: "UTC", dates: [{ date: "2025-01-01", times: [{ start: "09:00", end: "17:00" }] }] });
      expect(action?.schedule).not.toBe(definition.actions[0]?.schedule);
      expect(Object.isFrozen(action?.restrictions)).toBe(true);
      expect(Object.isFrozen(action?.restrictions?.resource)).toBe(true);
      expect(Object.isFrozen(action?.schedule)).toBe(true);
      expect(Object.isFrozen(action?.schedule?.dates)).toBe(true);
      restrictions.resource.labels[0] = "changed";
      dates[0]!.date = "2025-01-02";
      expect(action?.restrictions).toEqual({ resource: { labels: ["invoice"] } });
      expect(action?.schedule?.dates?.[0]?.date).toBe("2025-01-01");
    }
  });

  it("rejects unknown role actions and duplicate catalog entries", async () => {
    for (const authority of ["stored", "code"] as const) {
      const definition = { name: "finance", actions: [{ action: "invoice:archive" }] };
      const unknownRoleAction = adapter({
        roleDefinitions: authority === "code" ? { kind: "code", definitions: [definition] } : { kind: "stored" },
        async read() {
          return { status: "ok", assignments: [], directEntries: [], ...(authority === "stored" ? { roleDefinitions: [definition] } : {}) } as never;
        },
      });
      await expect(inspectAccess(unknownRoleAction, { principalId: "sara", orgId: "acme" })).rejects.toThrow(/unknown action invoice:archive/i);
    }

    let duplicateCatalogRead = false;
    const duplicateCatalog = adapter({
      actionCatalog: ["invoice:approve", "invoice:approve"] as never,
      async read() {
        duplicateCatalogRead = true;
        return { status: "ok", assignments: [], directEntries: [], roleDefinitions: [] };
      },
    });
    await expect(inspectAccess(duplicateCatalog, { principalId: "sara", orgId: "acme" })).rejects.toThrow(/action catalog is invalid/i);
    expect(duplicateCatalogRead).toBe(false);
  });

  it("ignores foreign catalog references and IDs when collecting applicable direct records", async () => {
    const source = adapter({ async read() {
      return { status: "ok", assignments: [], roleDefinitions: [], directEntries: [
        { id: "shared", principalId: "sara", action: "other-action", effect: "deny", scope: { kind: "organization", id: "beta" } },
        { id: "shared", principalId: "sara", action: "invoice:read", effect: "grant", scope: { kind: "global" } },
      ] } as never;
    } });
    expect(await inspectAccess(source, { principalId: "sara", orgId: "acme" })).toMatchObject({ status: "ok", report: { directAllows: [{ id: "shared" }], directDenies: [] } });

    const applicableDuplicates = adapter({ async read() {
      return { status: "ok", assignments: [], roleDefinitions: [], directEntries: [
        { id: "same", principalId: "sara", action: "invoice:read", effect: "grant", scope: { kind: "global" } },
        { id: "same", principalId: "sara", action: "invoice:read", effect: "deny", scope: { kind: "organization", id: "acme" } },
      ] };
    } });
    await expect(inspectAccess(applicableDuplicates, { principalId: "sara", orgId: "acme" })).rejects.toThrow(/duplicate direct-entry identity/i);
  });

  it("copies nested restrictions as frozen safe data and rejects invalid shapes without getters", async () => {
    const nested = { resource: { labels: ["invoice", { confidential: true }] } };
    const result = await inspectAccess(adapter({ async read() {
      return { status: "ok", assignments: [], directEntries: [{ id: "d", principalId: "sara", action: "invoice:read", effect: "grant", scope: { kind: "global" }, restrictions: nested }], roleDefinitions: [] };
    } }), { principalId: "sara", orgId: "acme" });
    if (result.status !== "ok") throw new Error("expected complete report");
    const copied = result.report.directAllows[0]?.restrictions;
    expect(copied).toEqual(nested);
    expect(copied).not.toBe(nested);
    expect(Object.isFrozen(copied)).toBe(true);
    expect(Object.isFrozen(copied?.resource)).toBe(true);
    expect(Object.isFrozen((copied?.resource as { labels: unknown[] }).labels)).toBe(true);
    nested.resource.labels[1]!.confidential = false;
    expect((copied?.resource as { labels: unknown[] }).labels[1]).toEqual({ confidential: true });

    let getterCalls = 0;
    const restrictionsWithGetter = { resource: {} };
    Object.defineProperty(restrictionsWithGetter.resource, "secret", { enumerable: true, get() { getterCalls += 1; return true; } });
    const customArray = Object.setPrototypeOf(["invoice"], { custom: true });
    const invalids = [
      Object.assign(Object.create({ inherited: true }), { resource: "invoice" }),
      { [Symbol("private")]: true },
      restrictionsWithGetter,
      (() => { const cyclic: Record<string, unknown> = {}; cyclic.self = cyclic; return cyclic; })(),
      { resource: new Date(0) },
      { resource: customArray },
      { note: "x".repeat(100_001) },
      { ["x".repeat(100_001)]: "" },
    ];
    for (const restrictions of invalids) {
      const malformed = adapter({ async read() {
        return { status: "ok", assignments: [], directEntries: [{ id: "d", principalId: "sara", action: "invoice:read", effect: "grant", scope: { kind: "global" }, restrictions }], roleDefinitions: [] } as never;
      } });
      await expect(inspectAccess(malformed, { principalId: "sara", orgId: "acme" })).rejects.toThrow(/contract violation/i);
    }
    expect(getterCalls).toBe(0);

    const maximumText = { note: "x".repeat(99_996) };
    const atLimit = await inspectAccess(adapter({ async read() {
      return { status: "ok", assignments: [], directEntries: [{ id: "d", principalId: "sara", action: "invoice:read", effect: "grant", scope: { kind: "global" }, restrictions: maximumText }], roleDefinitions: [] };
    } }), { principalId: "sara", orgId: "acme" });
    expect(atLimit.status).toBe("ok");

    const restrictionResult = async (restrictions: Readonly<Record<string, unknown>>) => inspectAccess(adapter({ async read() {
      return { status: "ok", assignments: [], directEntries: [{ id: "d", principalId: "sara", action: "invoice:read", effect: "grant", scope: { kind: "global" }, restrictions }], roleDefinitions: [] };
    } }), { principalId: "sara", orgId: "acme" });
    const nestedToDepth = (depth: number): Readonly<Record<string, unknown>> => {
      let value: unknown = true;
      for (let index = 0; index < depth; index += 1) value = { child: value };
      return value as Readonly<Record<string, unknown>>;
    };
    expect((await restrictionResult(nestedToDepth(32))).status).toBe("ok");
    await expect(restrictionResult(nestedToDepth(33))).rejects.toThrow(/contract violation/i);

    const entries = (count: number, value: () => unknown) => Object.fromEntries(
      Array.from({ length: count }, (_, index) => [`k${index}`, value()]),
    );
    expect((await restrictionResult(entries(10_000, () => true))).status).toBe("ok");
    await expect(restrictionResult(entries(10_001, () => true) as Record<string, unknown>)).rejects.toThrow(/contract violation/i);
    expect((await restrictionResult(entries(9_999, () => ({})))).status).toBe("ok");
    await expect(restrictionResult(entries(10_000, () => ({})) as Record<string, unknown>)).rejects.toThrow(/contract violation/i);
  });

  it("bounds top-level arrays and aggregate nested inspection data", async () => {
    const atCollectionLimit = adapter({
      actionCatalog: Array.from({ length: 10_000 }, (_, index) => `action-${index}`) as never,
      async read() { return { status: "ok", assignments: [], directEntries: [], roleDefinitions: [] }; },
    });
    expect((await inspectAccess(atCollectionLimit, { principalId: "sara", orgId: "acme" })).status).toBe("ok");

    let oversizedCatalogRead = false;
    const oversizedCatalog = adapter({
      actionCatalog: Array.from({ length: 10_001 }, (_, index) => `action-${index}`) as never,
      async read() { oversizedCatalogRead = true; return { status: "ok", assignments: [], directEntries: [], roleDefinitions: [] }; },
    });
    await expect(inspectAccess(oversizedCatalog, { principalId: "sara", orgId: "acme" })).rejects.toThrow(/contract violation/i);
    expect(oversizedCatalogRead).toBe(false);

    const oversizedAssignments = Array.from({ length: 10_001 }, (_, index) => ({
      id: `a${index}`, principalId: "sara", roleName: "role", scope: { kind: "global" as const },
    }));
    await expect(inspectAccess(adapter({ async read() {
      return { status: "ok", assignments: oversizedAssignments, directEntries: [], roleDefinitions: [] };
    } }), { principalId: "sara", orgId: "acme" })).rejects.toThrow(/contract violation/i);

    const oversizedEntries = Array.from({ length: 10_001 }, (_, index) => ({
      id: `d${index}`, principalId: "sara", action: "invoice:read", effect: "grant" as const, scope: { kind: "global" as const },
    }));
    await expect(inspectAccess(adapter({ async read() {
      return { status: "ok", assignments: [], directEntries: oversizedEntries, roleDefinitions: [] };
    } }), { principalId: "sara", orgId: "acme" })).rejects.toThrow(/contract violation/i);

    const oversizedDefinitions = Array.from({ length: 10_001 }, (_, index) => ({ name: `role-${index}`, actions: [] }));
    await expect(inspectAccess(adapter({ async read() {
      return { status: "ok", assignments: [], directEntries: [], roleDefinitions: oversizedDefinitions };
    } }), { principalId: "sara", orgId: "acme" })).rejects.toThrow(/contract violation/i);

    const mixedRestriction = (properties: number) => Object.assign(
      { flags: new Array(5_000).fill(true) },
      Object.fromEntries(Array.from({ length: properties }, (_, index) => [`key-${index}`, true])),
    );
    expect((await inspectAccess(adapter({ async read() {
      return { status: "ok", assignments: [], directEntries: [{ id: "d", principalId: "sara", action: "invoice:read", effect: "grant", scope: { kind: "global" }, restrictions: mixedRestriction(4_999) }], roleDefinitions: [] };
    } }), { principalId: "sara", orgId: "acme" })).status).toBe("ok");
    await expect(inspectAccess(adapter({ async read() {
      return { status: "ok", assignments: [], directEntries: [{ id: "d", principalId: "sara", action: "invoice:read", effect: "grant", scope: { kind: "global" }, restrictions: mixedRestriction(5_000) }], roleDefinitions: [] };
    } }), { principalId: "sara", orgId: "acme" })).rejects.toThrow(/contract violation/i);

    const largeRestriction = () => Object.assign(
      { flags: new Array(4_000).fill(true) },
      Object.fromEntries(Array.from({ length: 5_000 }, (_, index) => [`key-${index}`, true])),
    );
    const repeatedRows = Array.from({ length: 12 }, (_, index) => ({
      id: `d${index}`, principalId: "sara", action: "invoice:read", effect: "grant" as const,
      scope: { kind: "global" as const }, restrictions: largeRestriction(),
    }));
    const aggregateOverflow = adapter({ async read() {
      return { status: "ok", assignments: [], directEntries: repeatedRows, roleDefinitions: [] };
    } });
    await expect(inspectAccess(aggregateOverflow, { principalId: "sara", orgId: "acme" })).rejects.toThrow(/contract violation/i);

    const oversizedSchedule = adapter({ async read() {
      return { status: "ok", assignments: [], directEntries: [{
        id: "d", principalId: "sara", action: "invoice:read", effect: "grant", scope: { kind: "global" },
        schedule: { timezone: "UTC", weeks: Array.from({ length: 10_001 }, () => ({ day: "monday", times: [] })) },
      }], roleDefinitions: [] } as never;
    } });
    await expect(inspectAccess(oversizedSchedule, { principalId: "sara", orgId: "acme" })).rejects.toThrow(/contract violation/i);

    const repeatedActions = Array.from({ length: 100 }, (_, index) => `action-${index}`);
    const repeatedAssignments = Array.from({ length: 1_000 }, (_, index) => ({
      id: `a${index}`, principalId: "sara", roleName: "large", scope: { kind: "global" as const },
    }));
    const expandedReport = adapter({
      actionCatalog: repeatedActions as never,
      roleDefinitions: { kind: "code", definitions: [{ name: "large", actions: repeatedActions.map((action) => ({ action })) }] } as never,
      async read() { return { status: "ok", assignments: repeatedAssignments, directEntries: [] }; },
    });
    await expect(inspectAccess(expandedReport, { principalId: "sara", orgId: "acme" })).rejects.toThrow(/contract violation/i);
  });

  it("rejects inverted validity bounds and year 0000", async () => {
    const invalid = [
      { assignments: [{ id: "a", principalId: "sara", roleName: "finance", scope: { kind: "global" }, startsAt: "2025-01-02T00:00:00Z", expiresAt: "2025-01-01T00:00:00Z" }], directEntries: [], roleDefinitions: definitions },
      { assignments: [], directEntries: [{ id: "d", principalId: "sara", action: "invoice:read", effect: "grant", scope: { kind: "global" }, startsAt: "2025-01-02T00:00:00Z", expiresAt: "2025-01-01T00:00:00Z" }], roleDefinitions: [] },
      { assignments: [], directEntries: [], roleDefinitions: [{ name: "finance", actions: [{ action: "invoice:approve", startsAt: "0000-01-01T00:00:00Z" }] }] },
      { assignments: [], directEntries: [], roleDefinitions: [{ name: "finance", actions: [{ action: "invoice:approve", schedule: { timezone: "UTC", dates: [{ date: "0000-01-01", times: [] }] } }] }] },
    ];
    for (const data of invalid) {
      const malformed = adapter({ async read() { return { status: "ok", ...data } as never; } });
      await expect(inspectAccess(malformed, { principalId: "sara", orgId: "acme" })).rejects.toThrow(/contract violation/i);
    }

    const equalInstant = adapter({ async read() {
      return { status: "ok", assignments: [{ id: "a", principalId: "sara", roleName: "finance", scope: { kind: "global" }, startsAt: "2025-01-01T00:00:00", expiresAt: "2025-01-01T00:00:00Z" }], directEntries: [], roleDefinitions: definitions };
    } });
    expect((await inspectAccess(equalInstant, { principalId: "sara", orgId: "acme" })).status).toBe("ok");
  });

  it("rejects direct-entry identity fields on role actions", async () => {
    for (const field of ["id", "principalId", "effect"] as const) {
      const invalidDefinition = adapter({ async read() {
        return { status: "ok", assignments: [], directEntries: [], roleDefinitions: [{ name: "finance", actions: [{ action: "invoice:approve", [field]: "unexpected" }] }] } as never;
      } });
      await expect(inspectAccess(invalidDefinition, { principalId: "sara", orgId: "acme" })).rejects.toThrow(/contract violation/i);
    }
  });

  it("maps only adapter-reported expected read failures to unavailable", async () => {
    const unavailable = await inspectAccess(adapter({ async read() { return { status: "unavailable" }; } }), { principalId: "sara", orgId: "acme" });
    expect(unavailable).toEqual({ status: "unavailable" });
    const developerError = new TypeError("adapter implementation bug");
    await expect(inspectAccess(adapter({ async read() { throw developerError; } }), { principalId: "sara", orgId: "acme" })).rejects.toBe(developerError);
  });

  it("preserves shared actions across roles and keeps reports separate from decisions", async () => {
    const sameAction = adapter({ async read() {
      return { status: "ok", assignments: [
        { id: "a-reader", principalId: "sara", roleName: "reader", scope: { kind: "organization", id: "acme" } },
        { id: "a-auditor", principalId: "sara", roleName: "auditor", scope: { kind: "organization", id: "acme" } },
      ], directEntries: [], roleDefinitions: [
        { name: "reader", actions: [{ action: "invoice:read" }] },
        { name: "auditor", actions: [{ action: "invoice:read" }] },
      ] };
    } });
    const result = await inspectAccess(sameAction, { principalId: "sara", orgId: "acme" });
    if (result.status !== "ok") throw new Error("expected complete report");
    const consumerRoleView = result.report.roleAssignments.filter((assignment) => assignment.roleName === "auditor");
    expect(consumerRoleView).toHaveLength(1);
    expect(consumerRoleView[0]?.id).toBe("a-auditor");
    expect(result.report.roleAssignments.map((assignment) => assignment.actions[0]?.action)).toEqual(["invoice:read", "invoice:read"]);
    const decision = evaluate({ action: "invoice:read", at: Date.parse("2025-01-01T00:00:00Z"), snapshot: { knownActions: ["invoice:read"], facts: [] } });
    expect(decision.outcome).toBe("deny");
    expect(result.report.roleAssignments).toHaveLength(2);
  });

  it("separates unsupported and unavailable from empty success", async () => {
    for (const status of ["unsupported", "unavailable"] as const) {
      const result = await inspectAccess(adapter({ async read() { return { status }; } }), { principalId: "sara", orgId: "acme" });
      expect(result).toEqual({ status });
      expect(result).not.toHaveProperty("report");
    }
    const unsupportedPayload = adapter({ async read() { return { status: "unsupported", assignments: [] } as never; } });
    const unavailablePayload = adapter({ async read() { return { status: "unavailable", roleDefinitions: [] } as never; } });
    await expect(inspectAccess(unsupportedPayload, { principalId: "sara", orgId: "acme" })).rejects.toThrow(/contract violation/i);
    await expect(inspectAccess(unavailablePayload, { principalId: "sara", orgId: "acme" })).rejects.toThrow(/contract violation/i);
  });

  it("rejects malformed or cross-principal adapter data as a contract fault", async () => {
    const malformed = adapter({ async read() {
      return { status: "ok", assignments: [], directEntries: [{ id: "x", principalId: "other", action: "invoice:approve", effect: "grant", scope: { kind: "global" } }], roleDefinitions: [] };
    } });
    await expect(inspectAccess(malformed, { principalId: "sara", orgId: "acme" })).rejects.toThrow(/contract violation/i);
    const foreignAssignment = adapter({ async read() {
      return { status: "ok", assignments: [{ id: "a", principalId: "other", roleName: "finance", scope: { kind: "organization", id: "acme" } }], directEntries: [], roleDefinitions: definitions };
    } });
    await expect(inspectAccess(foreignAssignment, { principalId: "sara", orgId: "acme" })).rejects.toThrow(/another principal/i);
    const invalidBounds = [
      { assignments: [{ id: "a", principalId: "sara", roleName: "finance", scope: { kind: "organization", id: "acme" }, startsAt: "not-a-date" }], directEntries: [], roleDefinitions: definitions },
      { assignments: [{ id: "a", principalId: "sara", roleName: "finance", scope: { kind: "organization", id: "acme" }, expiresAt: "2024-02-30T00:00:00Z" }], directEntries: [], roleDefinitions: definitions },
      { assignments: [], directEntries: [], roleDefinitions: [{ name: "finance", actions: [{ action: "invoice:approve", expiresAt: "not-a-date" }] }] },
    ];
    for (const data of invalidBounds) {
      const invalidValidity = adapter({ async read() { return { status: "ok", ...data } as never; } });
      await expect(inspectAccess(invalidValidity, { principalId: "sara", orgId: "acme" })).rejects.toThrow(/contract violation/i);
    }
    const invalidSchedule = adapter({ async read() {
      return { status: "ok", assignments: [], directEntries: [{ id: "d", principalId: "sara", action: "invoice:read", effect: "grant", scope: { kind: "global" }, schedule: { timezone: "UTC", dates: [{ date: "2025-02-31", times: [] }] } }], roleDefinitions: [] } as never;
    } });
    await expect(inspectAccess(invalidSchedule, { principalId: "sara", orgId: "acme" })).rejects.toThrow(/contract violation/i);
    const invalidTimezones = ["Not/AZone", "GMT0", "gmt0", "Etc/GMT", "Greenwich"];
    for (const timezone of invalidTimezones) {
      const invalidTimezone = adapter({ async read() {
        return { status: "ok", assignments: [], directEntries: [{ id: "d", principalId: "sara", action: "invoice:read", effect: "grant", scope: { kind: "global" }, schedule: { timezone, weeks: [] } }], roleDefinitions: [] } as never;
      } });
      await expect(inspectAccess(invalidTimezone, { principalId: "sara", orgId: "acme" })).rejects.toThrow(/contract violation/i);
    }

    const customWeeks = Object.setPrototypeOf([{ day: "monday", times: [{ start: "09:00", end: "17:00" }] }], { custom: true });
    const customArraySchedule = adapter({ async read() {
      return { status: "ok", assignments: [], directEntries: [{ id: "d", principalId: "sara", action: "invoice:read", effect: "grant", scope: { kind: "global" }, schedule: { timezone: "UTC", weeks: customWeeks } }], roleDefinitions: [] } as never;
    } });
    await expect(inspectAccess(customArraySchedule, { principalId: "sara", orgId: "acme" })).rejects.toThrow(/contract violation/i);
    const unknownAction = adapter({ async read() {
      return { status: "ok", assignments: [], directEntries: [{ id: "x", principalId: "sara", action: "invoice:archive", effect: "grant", scope: { kind: "global" } }], roleDefinitions: [] } as never;
    } });
    await expect(inspectAccess(unknownAction, { principalId: "sara", orgId: "acme" })).rejects.toThrow(/unknown direct action/i);
  });

  it("rejects a scope-field collision and refuses undeclared adapter metadata", async () => {
    const collision: AccessInspectionAdapter<"invoice:approve", "principalId", typeof testAssignmentStates> = {
      organizationField: "principalId",
      states: testAssignmentStates,
      actionCatalog: ["invoice:approve"],
      roleDefinitions: { kind: "stored" },
      async read() { return { status: "ok", assignments: [], directEntries: [], roleDefinitions: [] }; },
    };
    await expect(inspectAccess(collision, { principalId: "sara" })).rejects.toThrow(/organization field/i);

    const extraAssignment = adapter({ async read() {
      return { status: "ok", assignments: [{ id: "a", principalId: "sara", roleName: "finance", scope: { kind: "organization", id: "acme" }, internalNote: "private" }], directEntries: [], roleDefinitions: definitions } as never;
    } });
    await expect(inspectAccess(extraAssignment, { principalId: "sara", orgId: "acme" })).rejects.toThrow(/contract violation/i);
    const symbolMetadata = adapter({ async read() {
      const row = Object.assign({ id: "a", principalId: "sara", roleName: "finance", scope: { kind: "organization", id: "acme" } }, { [Symbol.for("internal")]: "private" });
      return { status: "ok", assignments: [row], directEntries: [], roleDefinitions: definitions } as never;
    } });
    await expect(inspectAccess(symbolMetadata, { principalId: "sara", orgId: "acme" })).rejects.toThrow(/contract violation/i);

    const extraAction = adapter({ async read() {
      return { status: "ok", assignments: [], directEntries: [], roleDefinitions: [{ name: "finance", actions: [{ action: "invoice:approve", privateGrantSource: "db" }] }] } as never;
    } });
    await expect(inspectAccess(extraAction, { principalId: "sara", orgId: "acme" })).rejects.toThrow(/contract violation/i);

    const extraDefinition = adapter({ async read() {
      return { status: "ok", assignments: [], directEntries: [], roleDefinitions: [{ name: "finance", actions: [], internalId: "db-row" }] } as never;
    } });
    await expect(inspectAccess(extraDefinition, { principalId: "sara", orgId: "acme" })).rejects.toThrow(/contract violation/i);

    const extraEntry = adapter({ async read() {
      return { status: "ok", assignments: [], directEntries: [{ id: "d", principalId: "sara", action: "invoice:approve", effect: "grant", scope: { kind: "global" }, internalNote: "private" }], roleDefinitions: [] } as never;
    } });
    await expect(inspectAccess(extraEntry, { principalId: "sara", orgId: "acme" })).rejects.toThrow(/contract violation/i);
  });

  it("rejects accessors and sparse adapter arrays without evaluating getters", async () => {
    let getterCalls = 0;
    const getterResult = adapter({ async read() {
      const result = { assignments: [], directEntries: [], roleDefinitions: [] };
      Object.defineProperty(result, "status", { enumerable: true, get() { getterCalls += 1; return "ok"; } });
      return result as never;
    } });
    await expect(inspectAccess(getterResult, { principalId: "sara", orgId: "acme" })).rejects.toThrow(/contract violation/i);
    expect(getterCalls).toBe(0);

    const accessorAssignment = adapter({ async read() {
      const assignment = { id: "a", roleName: "finance", scope: { kind: "organization", id: "acme" } };
      Object.defineProperty(assignment, "principalId", { enumerable: true, get() { getterCalls += 1; return "sara"; } });
      return { status: "ok", assignments: [assignment], directEntries: [], roleDefinitions: definitions } as never;
    } });
    await expect(inspectAccess(accessorAssignment, { principalId: "sara", orgId: "acme" })).rejects.toThrow(/contract violation/i);
    expect(getterCalls).toBe(0);

    const hiddenAssignment = adapter({ async read() {
      const assignment = { id: "a", principalId: "sara", roleName: "finance", scope: { kind: "organization", id: "acme" } };
      Object.defineProperty(assignment, "internalNote", { value: "private", enumerable: false });
      return { status: "ok", assignments: [assignment], directEntries: [], roleDefinitions: definitions } as never;
    } });
    await expect(inspectAccess(hiddenAssignment, { principalId: "sara", orgId: "acme" })).rejects.toThrow(/contract violation/i);

    const sparseAssignments = adapter({ async read() {
      return { status: "ok", assignments: new Array(1), directEntries: [], roleDefinitions: [] } as never;
    } });
    await expect(inspectAccess(sparseAssignments, { principalId: "sara", orgId: "acme" })).rejects.toThrow(/contract violation/i);

    const sparseSchedule = adapter({ async read() {
      return { status: "ok", assignments: [], directEntries: [{ id: "d", principalId: "sara", action: "invoice:approve", effect: "grant", scope: { kind: "global" }, schedule: { timezone: "UTC", weeks: new Array(1) } }], roleDefinitions: [] } as never;
    } });
    await expect(inspectAccess(sparseSchedule, { principalId: "sara", orgId: "acme" })).rejects.toThrow(/contract violation/i);
  });

  it("requires separate host permission before broad inspection reads", async () => {
    let reads = 0;
    const broadSource: AccessInspectionAdapter<"invoice:approve", "orgId", typeof testAssignmentStates, true> = {
      supportsAllOrganizations: true,
      organizationField: "orgId",
      actionCatalog: ["invoice:approve"],
      roleDefinitions: { kind: "stored" },
      states: testAssignmentStates,
      async read() {
        reads += 1;
        return {
          status: "ok",
          assignments: [{ id: "private-broad-assignment", principalId: "sara", roleName: "finance", scope: { kind: "organization", id: "acme" } }],
          directEntries: [],
          roleDefinitions: [{ name: "finance", actions: [{ action: "invoice:approve" }] }],
        };
      },
    };
    const request = { adapter: broadSource, session: undefined, targetPrincipalId: "sara", organizationScope: "all-organizations" as const };
    const unauthenticated = await handleInspectionRequest(request);
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.body).not.toContain("private-broad-assignment");
    expect(reads).toBe(0);

    const narrowOnlyPermission = await handleInspectionRequest({ ...request, session: {
      principalId: "operator", permissions: ["access:inspect"], organizationIds: ["acme"],
    } });
    expect(narrowOnlyPermission.status).toBe(403);
    expect(narrowOnlyPermission.body).toBe(JSON.stringify({ error: "forbidden" }));
    expect(narrowOnlyPermission.body).not.toContain("private-broad-assignment");
    expect(reads).toBe(0);

    const authorized = await handleInspectionRequest({ ...request, session: {
      principalId: "operator", permissions: ["access:inspect:all"], organizationIds: [],
    } });
    expect(authorized.status).toBe(200);
    expect(JSON.parse(authorized.body)).toHaveProperty("report.roleAssignments.0.id", "private-broad-assignment");
    expect(reads).toBe(1);
  });

  it("treats an inherited broad selector as a narrow organization request", async () => {
    const queries: unknown[] = [];
    const broadSource: AccessInspectionAdapter<"invoice:approve", "orgId", typeof testAssignmentStates, true> = {
      supportsAllOrganizations: true,
      organizationField: "orgId",
      actionCatalog: ["invoice:approve"],
      roleDefinitions: { kind: "stored" },
      states: testAssignmentStates,
      async read(query) {
        queries.push(query);
        return {
          status: "ok",
          assignments: [{ id: "acme-assignment", principalId: "sara", roleName: "finance", scope: { kind: "organization", id: "acme" } }],
          directEntries: [],
          roleDefinitions: [{ name: "finance", actions: [{ action: "invoice:approve" }] }],
        };
      },
    };
    const inheritedRequest = Object.assign(Object.create({ organizationScope: "all-organizations" }), {
      adapter: broadSource,
      session: { principalId: "operator", permissions: ["access:inspect"], organizationIds: ["acme"] },
      targetPrincipalId: "sara",
      orgId: "acme",
    });

    const result = await handleInspectionRequest(inheritedRequest as never);

    expect(result.status).toBe(200);
    expect(JSON.parse(result.body)).toHaveProperty("report.roleAssignments.0.id", "acme-assignment");
    expect(queries).toEqual([{ principalId: "sara", orgId: "acme" }]);
  });

  it("rejects malformed, inherited, or accessor-backed narrow organization ids before reading", async () => {
    let reads = 0;
    let getterCalls = 0;
    const broadSource: AccessInspectionAdapter<"invoice:approve", "orgId", typeof testAssignmentStates, true> = {
      supportsAllOrganizations: true,
      organizationField: "orgId",
      actionCatalog: ["invoice:approve"],
      roleDefinitions: { kind: "stored" },
      states: testAssignmentStates,
      async read() {
        reads += 1;
        return { status: "ok", assignments: [], directEntries: [], roleDefinitions: [] };
      },
    };
    const base = {
      adapter: broadSource,
      session: { principalId: "operator", permissions: ["access:inspect"], organizationIds: ["acme"] },
      targetPrincipalId: "sara",
    };
    const accessorRequest = Object.defineProperty({ ...base }, "orgId", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return "acme";
      },
    });
    const hiddenRequest = Object.defineProperty({ ...base }, "orgId", { value: "acme", enumerable: false });
    const inheritedRequest = Object.assign(Object.create({ orgId: "acme" }), base);
    const invalidRequests = [
      base,
      { ...base, orgId: "" },
      { ...base, orgId: 42 },
      accessorRequest,
      hiddenRequest,
      inheritedRequest,
    ];

    for (const request of invalidRequests) {
      const result = await handleInspectionRequest(request as never);
      expect(result.status).toBe(400);
      expect(result.body).toBe(JSON.stringify({ error: "invalid request" }));
      expect(reads).toBe(0);
    }
    expect(getterCalls).toBe(0);
  });

  it("rejects malformed or accessor-backed own broad selectors before reading", async () => {
    let reads = 0;
    let getterCalls = 0;
    const broadSource: AccessInspectionAdapter<"invoice:approve", "orgId", typeof testAssignmentStates, true> = {
      supportsAllOrganizations: true,
      organizationField: "orgId",
      actionCatalog: ["invoice:approve"],
      roleDefinitions: { kind: "stored" },
      states: testAssignmentStates,
      async read() {
        reads += 1;
        return { status: "ok", assignments: [], directEntries: [], roleDefinitions: [] };
      },
    };
    const base = {
      adapter: broadSource,
      session: { principalId: "operator", permissions: ["access:inspect:all"], organizationIds: [] },
      targetPrincipalId: "sara",
    };
    const accessorRequest = Object.defineProperty({ ...base }, "organizationScope", {
      enumerable: true,
      get() {
        getterCalls += 1;
        return "all-organizations";
      },
    });
    const malformedRequest = { ...base, organizationScope: "all" };
    const ambiguousRequest = { ...base, organizationScope: "all-organizations", orgId: "acme" };

    for (const request of [accessorRequest, malformedRequest, ambiguousRequest]) {
      const result = await handleInspectionRequest(request as never);
      expect(result.status).toBe(400);
      expect(result.body).toBe(JSON.stringify({ error: "invalid request" }));
      expect(reads).toBe(0);
    }
    expect(getterCalls).toBe(0);
  });

  it("lets a host route authorize before reading and returns the report only after authorization", async () => {
    let reads = 0;
    const source = adapter({ async read() {
      reads += 1;
      return { status: "ok", assignments: [{ id: "private-assignment", principalId: "sara", roleName: "finance", scope: { kind: "organization", id: "acme" } }], directEntries: [], roleDefinitions: definitions };
    } });
    const request = { adapter: source, targetPrincipalId: "sara", orgId: "acme" };
    const unauthenticated = await handleInspectionRequest({ ...request, session: undefined });
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.body).not.toContain("private-assignment");
    expect(reads).toBe(0);

    const forbiddenSession = { principalId: "operator", permissions: [], organizationIds: ["acme"] };
    const denied = await handleInspectionRequest({ ...request, session: forbiddenSession });
    expect(denied.status).toBe(403);
    expect(denied.body).toBe(JSON.stringify({ error: "forbidden" }));
    expect(denied.body).not.toContain("private-assignment");
    expect(reads).toBe(0);

    const wrongOrganization = await handleInspectionRequest({ ...request, session: { principalId: "operator", permissions: ["access:inspect"], organizationIds: ["beta"] } });
    expect(wrongOrganization.status).toBe(403);
    expect(wrongOrganization.body).not.toContain("private-assignment");
    expect(reads).toBe(0);

    const allowed = await handleInspectionRequest({ ...request, session: { principalId: "operator", permissions: ["access:inspect"], organizationIds: ["acme"] } });
    expect(allowed.status).toBe(200);
    expect(JSON.parse(allowed.body)).toHaveProperty("report.roleAssignments.0.id", "private-assignment");
    expect(reads).toBe(1);
  });
});
