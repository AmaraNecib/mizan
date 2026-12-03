import { describe, expect, it } from "bun:test";
import {
  defineStates,
  inspectAccess,
  type AccessInspectionAdapter,
  type AccessInspectionReadContext,
  type AssignmentStatus,
  type SupportedAssignmentStatuses,
} from "../src/access-inspection.js";

const saraStates = defineStates("ACTIVE", "FUTURE", "OUTSIDE_SCHEDULE", "EXPIRED");
const saraAssignment = {
  id: "sara-finance-acme",
  principalId: "sara",
  roleName: "finance",
  scope: { kind: "organization" as const, id: "acme" },
  startsAt: "2026-01-08T00:00:00Z",
  expiresAt: "2026-01-19T09:00:00Z",
  schedule: { timezone: "UTC", weeks: [{ day: "monday" as const, times: [{ start: "09:00", end: "17:00" }] }] },
  restrictions: { resource: "invoice", source: "role-assignment" },
};
const saraDirectGrant = {
  id: "sara-direct-future",
  principalId: "sara",
  action: "invoice:approve",
  effect: "grant" as const,
  scope: { kind: "global" as const },
  startsAt: "2026-02-01T00:00:00Z",
  restrictions: { source: "direct" },
};
const saraAdapter = {
  states: saraStates,
  organizationField: "orgId",
  actionCatalog: ["invoice:approve"],
  roleDefinitions: { kind: "code" as const, definitions: [{ name: "finance", actions: [
    { action: "invoice:approve", scope: { kind: "organization" as const, id: "acme" }, restrictions: { resource: "invoice", source: "role-action" } },
  ] }] },
  async read() {
    return { status: "ok" as const, assignments: [saraAssignment], directEntries: [saraDirectGrant] };
  },
} satisfies AccessInspectionAdapter<"invoice:approve", "orgId", typeof saraStates>;

describe("defineStates", () => {
  it("returns only requested canonical statuses and preserves literal inference", () => {
    const states = defineStates("ACTIVE", "FUTURE");
    const active: "active" = states.ACTIVE;
    const future: "future" = states.FUTURE;
    expect([active, future]).toEqual(["active", "future"]);
    expect(Object.keys(states)).toEqual(["ACTIVE", "FUTURE"]);
    expect(states).toEqual({ ACTIVE: "active", FUTURE: "future" });
    expect(Object.isFrozen(states)).toBe(true);
    // @ts-expect-error an adapter cannot expose an unrequested status
    const expired: "expired" = states.EXPIRED;
    void expired;
  });

  it("rejects duplicate, missing, unknown, and hostile runtime state names safely", () => {
    const unchecked = defineStates as unknown as (...names: unknown[]) => Readonly<Record<string, AssignmentStatus>>;
    expect(() => unchecked()).toThrow(/state/i);
    expect(() => unchecked("ACTIVE", "ACTIVE")).toThrow(/state/i);
    expect(() => unchecked("FUTUER")).toThrow(/state/i);
    const hostile = { toString() { throw new Error("must not stringify"); } };
    expect(() => unchecked(hostile)).toThrow(/state/i);
  });
});

describe("inspectAccess assignment statuses", () => {
  it("reports approved primary status and independent schedule window with original records", async () => {
    for (const [instant, assignmentStatus, scheduleWindow] of [
      [Date.parse("2026-01-07T12:00:00Z"), "future", "closed"],
      [Date.parse("2026-01-08T00:00:00Z"), "outside-schedule", "closed"],
      [Date.parse("2026-01-09T12:00:00Z"), "outside-schedule", "closed"],
      [Date.parse("2026-01-12T10:00:00Z"), "active", "open"],
      [Date.parse("2026-01-19T09:00:00Z"), "expired", "open"],
      [Date.parse("2026-01-23T12:00:00Z"), "expired", "closed"],
      [Date.parse("2026-01-26T10:00:00Z"), "expired", "open"],
    ] as const) {
      const result = await inspectAccess(saraAdapter, { principalId: "sara", orgId: "acme" }, {
        now: () => instant,
        assignmentStatuses: "all-supported",
      });
      expect(result).toEqual({
        status: "ok",
        report: {
          roleAssignments: [{
            id: "sara-finance-acme",
            principalId: "sara",
            roleName: "finance",
            scope: { kind: "organization", id: "acme" },
            startsAt: "2026-01-08T00:00:00Z",
            expiresAt: "2026-01-19T09:00:00Z",
            schedule: { timezone: "UTC", weeks: [{ day: "monday", times: [{ start: "09:00", end: "17:00" }] }] },
            restrictions: { resource: "invoice", source: "role-assignment" },
            assignmentStatus,
            scheduleWindow,
            actions: [{
              action: "invoice:approve",
              scope: { kind: "organization", id: "acme" },
              restrictions: { resource: "invoice", source: "role-action" },
            }],
          }],
          directAllows: [{
            id: "sara-direct-future",
            principalId: "sara",
            action: "invoice:approve",
            effect: "grant",
            scope: { kind: "global" },
            startsAt: "2026-02-01T00:00:00Z",
            restrictions: { source: "direct" },
          }],
          directDenies: [],
        },
      });
    }

    const unscheduledAdapter = {
      ...saraAdapter,
      async read() {
        return { status: "ok" as const, assignments: [{ ...saraAssignment, schedule: undefined }], directEntries: [] };
      },
    } satisfies AccessInspectionAdapter<"invoice:approve", "orgId", typeof saraStates>;
    const unscheduled = await inspectAccess(unscheduledAdapter, { principalId: "sara", orgId: "acme" }, {
      now: () => Date.parse("2026-01-12T10:00:00Z"), assignmentStatuses: "all-supported",
    });
    expect(unscheduled).toMatchObject({ status: "ok", report: { roleAssignments: [{ assignmentStatus: "active", scheduleWindow: "open" }] } });
  });

  it("defaults to active and accepts singleton or mixed selections in any order", async () => {
    const query = { principalId: "sara", orgId: "acme" };
    const beforeStart = await inspectAccess(saraAdapter, query, { now: () => Date.parse("2026-01-07T12:00:00Z") });
    expect(beforeStart).toMatchObject({ status: "ok", report: { roleAssignments: [], directAllows: [{ id: "sara-direct-future" }], directDenies: [] } });

    const active = await inspectAccess(saraAdapter, query, { now: () => Date.parse("2026-01-12T10:00:00Z") });
    expect(active).toMatchObject({ status: "ok", report: { roleAssignments: [{ id: "sara-finance-acme", assignmentStatus: "active", scheduleWindow: "open" }] } });

    let receivedContext: AccessInspectionReadContext<SupportedAssignmentStatuses<typeof saraStates>> | undefined;
    const alreadyStarted = { ...saraAssignment, id: "sara-finance-already-started", startsAt: "2026-01-01T00:00:00Z" };
    const mixedAdapter = {
      ...saraAdapter,
      async read(query: { readonly principalId: string; readonly orgId: string }, context: AccessInspectionReadContext<SupportedAssignmentStatuses<typeof saraStates>>) {
        receivedContext = context;
        expect(query).toEqual({ principalId: "sara", orgId: "acme" });
        return { status: "ok" as const, assignments: [saraAssignment, alreadyStarted], directEntries: [] };
      },
    } satisfies AccessInspectionAdapter<"invoice:approve", "orgId", typeof saraStates>;

    const mixed = await inspectAccess(mixedAdapter, query, {
      now: () => Date.parse("2026-01-07T12:00:00Z"),
      assignmentStatuses: ["outside-schedule", "future"],
    });
    expect(mixed).toMatchObject({ status: "ok", report: { roleAssignments: [
      { id: "sara-finance-acme", assignmentStatus: "future", scheduleWindow: "closed" },
      { id: "sara-finance-already-started", assignmentStatus: "outside-schedule", scheduleWindow: "closed" },
    ] } });
    expect(receivedContext?.assignmentStatuses).toEqual(["future", "outside-schedule"]);
    expect(Object.isFrozen(receivedContext)).toBe(true);
    expect(Object.isFrozen(receivedContext?.assignmentStatuses)).toBe(true);

    const singleton = await inspectAccess(mixedAdapter, query, {
      now: () => Date.parse("2026-01-07T12:00:00Z"),
      assignmentStatuses: ["outside-schedule"],
    });
    expect(singleton).toMatchObject({ status: "ok", report: { roleAssignments: [{ id: "sara-finance-already-started", assignmentStatus: "outside-schedule" }] } });
  });

  it("passes immutable query and selection context snapshots and classifies at the captured instant", async () => {
    let finishRead!: (value: unknown) => void;
    let receivedQuery: { principalId: string; orgId: string } | undefined;
    let receivedContext: AccessInspectionReadContext<SupportedAssignmentStatuses<typeof saraStates>> | undefined;
    let clockCalls = 0;
    let wallClock = Date.parse("2026-01-12T10:00:00Z");
    const readPending = new Promise<unknown>((resolve) => { finishRead = resolve; });
    const mutableStates = { ACTIVE: "active" as const, FUTURE: "future" as const };
    const source: AccessInspectionAdapter<"invoice:approve", "orgId", typeof mutableStates> = {
      ...saraAdapter,
      states: mutableStates,
      async read(query, context) {
        receivedQuery = query;
        receivedContext = context;
        return await readPending as never;
      },
    };
    const query = { principalId: "sara", orgId: "acme" };
    const selection: ["future", "active"] = ["future", "active"];
    const options = { now: () => { clockCalls += 1; return wallClock; }, assignmentStatuses: selection };
    const pending = inspectAccess(source, query, options);

    query.principalId = "other";
    selection[0] = "active";
    Reflect.set(mutableStates, "FUTURE", "expired");
    wallClock = Date.parse("2026-01-19T09:00:00Z");

    expect(receivedQuery).toEqual({ principalId: "sara", orgId: "acme" });
    expect(receivedQuery).not.toBe(query);
    expect(Object.isFrozen(receivedQuery)).toBe(true);
    expect(receivedContext).not.toBe(receivedQuery);
    expect(receivedContext?.instant).toBe(Date.parse("2026-01-12T10:00:00Z"));
    expect(receivedContext?.assignmentStatuses).toEqual(["active", "future"]);
    expect(Object.isFrozen(receivedContext)).toBe(true);
    expect(Object.isFrozen(receivedContext?.assignmentStatuses)).toBe(true);
    expect(clockCalls).toBe(1);

    finishRead({ status: "ok", assignments: [saraAssignment], directEntries: [] });
    const result = await pending;
    expect(result).toMatchObject({ status: "ok", report: { roleAssignments: [{ assignmentStatus: "active", scheduleWindow: "open" }] } });
  });

  it("returns unsupported before reading when the adapter cannot provide a complete requested status", async () => {
    const futureOnlyStates = defineStates("FUTURE");
    let reads = 0;
    const futureOnlyAdapter = {
      ...saraAdapter,
      states: futureOnlyStates,
      async read() {
        reads += 1;
        return { status: "ok" as const, assignments: [saraAssignment], directEntries: [] };
      },
    } satisfies AccessInspectionAdapter<"invoice:approve", "orgId", typeof futureOnlyStates>;

    expect(await inspectAccess(futureOnlyAdapter, { principalId: "sara", orgId: "acme" }, { now: () => Date.parse("2026-01-07T12:00:00Z") }))
      .toEqual({ status: "unsupported" });
    const uncheckedInspect = inspectAccess as unknown as (adapter: unknown, query: unknown, options: unknown) => Promise<unknown>;
    expect(await uncheckedInspect(futureOnlyAdapter, { principalId: "sara", orgId: "acme" }, {
      now: () => Date.parse("2026-01-07T12:00:00Z"), assignmentStatuses: ["expired"],
    })).toEqual({ status: "unsupported" });
    expect(reads).toBe(0);

    let allSupportedContext: AccessInspectionReadContext<"future"> | undefined;
    const allSupportedAdapter = {
      ...futureOnlyAdapter,
      async read(_query: { readonly principalId: string; readonly orgId: string }, context: AccessInspectionReadContext<"future">) {
        allSupportedContext = context;
        return { status: "ok" as const, assignments: [saraAssignment], directEntries: [] };
      },
    } satisfies AccessInspectionAdapter<"invoice:approve", "orgId", typeof futureOnlyStates>;
    const allSupported = await inspectAccess(allSupportedAdapter, { principalId: "sara", orgId: "acme" }, {
      now: () => Date.parse("2026-01-07T12:00:00Z"), assignmentStatuses: "all-supported",
    });
    expect(allSupported).toMatchObject({ status: "ok", report: { roleAssignments: [{ assignmentStatus: "future" }] } });
    expect(allSupportedContext?.assignmentStatuses).toEqual(["future"]);
  });

  it("rejects malformed state and selection data without invoking getters or adapter reads", async () => {
    let reads = 0;
    const source = { ...saraAdapter, async read() {
      reads += 1;
      return { status: "ok" as const, assignments: [], directEntries: [] };
    } };
    const uncheckedInspect = inspectAccess as unknown as (adapter: unknown, query: unknown, options: unknown) => Promise<unknown>;
    for (const selection of [[], ["active", "active"], ["futuer"], "expired", { toString() { throw new Error("must not stringify"); } }]) {
      await expect(uncheckedInspect(source, { principalId: "sara", orgId: "acme" }, { assignmentStatuses: selection }))
        .rejects.toThrow(/contract violation/i);
    }
    let optionGetterCalls = 0;
    const getterOptions = Object.defineProperty({}, "assignmentStatuses", { enumerable: true, get() {
      optionGetterCalls += 1;
      return ["active"];
    } });
    await expect(uncheckedInspect(source, { principalId: "sara", orgId: "acme" }, getterOptions)).rejects.toThrow(/contract violation/i);
    expect(optionGetterCalls).toBe(0);

    let stateGetterCalls = 0;
    const getterStates = Object.defineProperty({}, "ACTIVE", { enumerable: true, get() {
      stateGetterCalls += 1;
      return "active";
    } });
    const getterStateAdapter = { ...source, states: getterStates };
    await expect(uncheckedInspect(getterStateAdapter, { principalId: "sara", orgId: "acme" }, {})).rejects.toThrow(/contract violation/i);
    expect(stateGetterCalls).toBe(0);
    expect(reads).toBe(0);
  });
});
