import { describe, expect, it } from "bun:test";
import { AuthorizationFault, accept, createAuthorizer, type Source } from "@mizan/compose";

const binding = { subjectId: "u1", partitionKey: "tenant-a", scope: { tenant: "a" } } as const;
const requirements = { consistency: "snapshot", maxAgeMs: 10_000 } as const;
const policy = { riskLevels: ["low"] } as const;

function fixture(options: {
  source?: Source<unknown>["resolve"];
  actions?: Record<string, unknown>;
  routes?: Record<string, unknown>;
  clock?: () => number;
}) {
  const source: Source<unknown> = {
    contribution: "permissions", recognitionDomains: [],
    resolve: options.source ?? ((query) => ({
      status: "complete", binding: { ...binding, action: query.action }, contribution: "permissions",
      recognitionDomains: [], snapshot: { facts: [{ permission: query.action, effect: "grant" }], knownActions: [query.action] },
      assurance: { consistency: "current", dataAsOf: query.startedAt },
    })),
  };
  const plan = accept(source, requirements);
  return createAuthorizer({
    policy, bindContext: () => binding,
    actions: options.actions ?? { "files.read": { source: plan, recognitionRequirements: [] } },
    ...(options.routes ? { routes: options.routes } : {}),
    clock: options.clock ?? (() => 1_000),
  } as never);
}

const resource = {
  validate: (value: unknown): value is { ownerId: string } => typeof value === "object" && value !== null
    && "ownerId" in value && typeof value.ownerId === "string",
  test: async (_context: unknown, value: { ownerId: string }) => value.ownerId === "u1"
    ? { status: "pass" as const } : { status: "deny" as const },
};

describe("restrictive authorizer decisions", () => {
  it("requires a valid resource and never turns condition pass into a grant", async () => {
    const authorizer = fixture({ actions: { "files.read": { source: accept({
      contribution: "permissions", recognitionDomains: [], resolve: (query) => ({
        status: "complete", binding: { ...binding, action: query.action }, contribution: "permissions",
        recognitionDomains: [], snapshot: { facts: [], knownActions: [query.action] },
        assurance: { consistency: "current", dataAsOf: query.startedAt },
      }),
    }, requirements), recognitionRequirements: [], condition: resource } } });
    const handle = authorizer.forContext({});
    await expect(handle.decideDynamic({ action: "files.read" })).rejects.toBeInstanceOf(AuthorizationFault);
    await expect(handle.decideDynamic({ action: "files.read", resource: { ownerId: "u1" } }))
      .resolves.toMatchObject({ outcome: "deny", code: "no-applicable-grant" });
  });

  it("re-evaluates the complete snapshot after an async passing condition", async () => {
    let now = 1_000;
    const auth = fixture({
      clock: () => now,
      source: async (query) => ({
        status: "complete", binding: { ...binding, action: query.action }, contribution: "permissions",
        recognitionDomains: [], snapshot: { knownActions: [query.action], facts: [
          { permission: query.action, effect: "grant" },
          { permission: "files.read", effect: "deny", startsAt: 1_001 },
        ] }, assurance: { consistency: "current", dataAsOf: query.startedAt },
      }),
      actions: { "files.read": { source: accept({ contribution: "permissions", recognitionDomains: [], resolve: async (query) => ({
        status: "complete", binding: { ...binding, action: query.action }, contribution: "permissions", recognitionDomains: [],
        snapshot: { knownActions: [query.action], facts: [
          { permission: query.action, effect: "grant" }, { permission: "files.read", effect: "deny", startsAt: 1_001 },
        ] }, assurance: { consistency: "current", dataAsOf: query.startedAt },
      }) }, requirements), recognitionRequirements: [], condition: {
        validate: (value: unknown): value is { id: string } => typeof value === "object" && value !== null && "id" in value,
        test: async () => { now = 1_001; return { status: "pass" as const }; },
      } } },
    });
    await expect(auth.forContext({}).decideDynamic({ action: "files.read", resource: { id: "r1" } }))
      .resolves.toEqual({ outcome: "deny", code: "explicit-deny" });
  });

  it("rechecks a passing resource condition after the final guard", async () => {
    let currentOwner = "u1";
    let conditionCalls = 0;
    const conditionResources: { id: string }[] = [];
    let guardCalls = 0;
    let finishFinalGuard!: () => void;
    let finalGuardEntered!: () => void;
    const entered = new Promise<void>((resolve) => { finalGuardEntered = resolve; });
    const finalGuard = new Promise<void>((resolve) => { finishFinalGuard = resolve; });
    const auth = fixture({ actions: { "files.read": {
      source: accept({ contribution: "permissions", recognitionDomains: [], resolve: (query) => ({
        status: "complete", binding: { ...binding, action: query.action }, contribution: "permissions", recognitionDomains: [],
        snapshot: { facts: [{ permission: query.action, effect: "grant" }], knownActions: [query.action] },
        assurance: { consistency: "current", dataAsOf: query.startedAt },
      }) }, requirements), recognitionRequirements: [], guards: [async () => {
        guardCalls += 1;
        if (guardCalls === 3) {
          finalGuardEntered();
          await finalGuard;
        }
        return { status: "pass" as const };
      }], condition: {
        validate: (value: unknown): value is { id: string } => typeof value === "object" && value !== null && "id" in value,
        test: async (_context: unknown, passedResource: { id: string }) => {
          conditionCalls += 1;
          conditionResources.push(passedResource);
          return currentOwner === "u1" ? { status: "pass" as const } : { status: "deny" as const };
        },
      },
    } } });
    const resource = { id: "r1" };
    const pending = auth.forContext({}).decideDynamic({ action: "files.read", resource });
    await entered;
    expect(conditionCalls).toBe(1);
    currentOwner = "u2";
    finishFinalGuard();
    await expect(pending).resolves.toEqual({ outcome: "deny", code: "condition-denied" });
    expect(conditionCalls).toBe(2);
    expect(conditionResources).toEqual([resource, resource]);
    expect(conditionResources[0]).toBe(resource);
    expect(conditionResources[1]).toBe(resource);
    expect(guardCalls).toBe(3);
  });

  it("short-circuits final guard failures and only rechecks conditions after final guards", async () => {
    for (const outcome of [
      { status: "deny" as const, expected: { outcome: "deny", code: "guard-denied" } },
      { status: "unavailable" as const, expected: { outcome: "indeterminate", code: "guard-unavailable" } },
    ]) {
      let guardCalls = 0;
      let conditionCalls = 0;
      const auth = fixture({ actions: { "files.read": {
        source: accept({ contribution: "permissions", recognitionDomains: [], resolve: (query) => ({
          status: "complete", binding: { ...binding, action: query.action }, contribution: "permissions", recognitionDomains: [],
          snapshot: { facts: [{ permission: query.action, effect: "grant" }], knownActions: [query.action] },
          assurance: { consistency: "current", dataAsOf: query.startedAt },
        }) }, requirements), recognitionRequirements: [], guards: [() => {
          guardCalls += 1;
          return guardCalls === 3 ? { status: outcome.status, code: "final-guard" } : { status: "pass" };
        }], condition: {
          validate: (value: unknown): value is { id: string } => typeof value === "object" && value !== null && "id" in value,
          test: async () => { conditionCalls += 1; return { status: "pass" as const }; },
        },
      } } });
      await expect(auth.forContext({}).decideDynamic({ action: "files.read", resource: { id: "r1" } }))
        .resolves.toEqual(outcome.expected);
      expect(guardCalls).toBe(3);
      expect(conditionCalls).toBe(1);
    }

    let conditionCalls = 0;
    const noGuardAuth = fixture({ actions: { "files.read": {
      source: accept({ contribution: "permissions", recognitionDomains: [], resolve: (query) => ({
        status: "complete", binding: { ...binding, action: query.action }, contribution: "permissions", recognitionDomains: [],
        snapshot: { facts: [{ permission: query.action, effect: "grant" }], knownActions: [query.action] },
        assurance: { consistency: "current", dataAsOf: query.startedAt },
      }) }, requirements), recognitionRequirements: [], condition: {
        validate: (value: unknown): value is { id: string } => typeof value === "object" && value !== null && "id" in value,
        test: async () => { conditionCalls += 1; return { status: "pass" as const }; },
      },
    } } });
    await expect(noGuardAuth.forContext({}).decideDynamic({ action: "files.read", resource: { id: "r1" } }))
      .resolves.toMatchObject({ outcome: "allow" });
    expect(conditionCalls).toBe(1);
  });

  it("uses the final condition result and rechecks receipt and evaluator state afterward", async () => {
    let now = 1_000;
    let conditionCalls = 0;
    const auth = fixture({
      clock: () => now,
      actions: { "files.read": {
        source: accept({ contribution: "permissions", recognitionDomains: [], resolve: (query) => ({
          status: "complete", binding: { ...binding, action: query.action }, contribution: "permissions", recognitionDomains: [],
          snapshot: { facts: [
            { permission: query.action, effect: "grant" }, { permission: query.action, effect: "deny", startsAt: 1_002 },
          ], knownActions: [query.action] },
          assurance: { consistency: "current", dataAsOf: query.startedAt },
        }) }, { consistency: "current", maxAgeMs: 10 }), recognitionRequirements: [], guards: [() => ({ status: "pass" })], condition: {
          validate: (value: unknown): value is { id: string } => typeof value === "object" && value !== null && "id" in value,
          test: async () => {
            conditionCalls += 1;
            if (conditionCalls === 2) now = 1_002;
            return { status: "pass" as const };
          },
        },
      } },
    });
    await expect(auth.forContext({}).decideDynamic({ action: "files.read", resource: { id: "r1" } }))
      .resolves.toEqual({ outcome: "deny", code: "explicit-deny" });
    expect(conditionCalls).toBe(2);

    now = 1_000;
    conditionCalls = 0;
    const expiring = fixture({
      clock: () => now,
      actions: { "files.read": {
        source: accept({ contribution: "permissions", recognitionDomains: [], resolve: (query) => ({
          status: "complete", binding: { ...binding, action: query.action }, contribution: "permissions", recognitionDomains: [],
          snapshot: { facts: [{ permission: query.action, effect: "grant" }], knownActions: [query.action] },
          assurance: { consistency: "current", dataAsOf: query.startedAt },
        }) }, { consistency: "current", maxAgeMs: 0 }), recognitionRequirements: [], guards: [() => ({ status: "pass" })], condition: {
          validate: (value: unknown): value is { id: string } => typeof value === "object" && value !== null && "id" in value,
          test: async () => {
            conditionCalls += 1;
            if (conditionCalls === 2) now = 1_001;
            return { status: "pass" as const };
          },
        },
      } },
    });
    await expect(expiring.forContext({}).decideDynamic({ action: "files.read", resource: { id: "r1" } }))
      .resolves.toEqual({ outcome: "indeterminate", code: "assurance-unmet" });
    expect(conditionCalls).toBe(2);

    now = 1_000;
    conditionCalls = 0;
    const deadlineAuth = fixture({
      clock: () => now,
      actions: { "files.read": {
        source: accept({ contribution: "permissions", recognitionDomains: [], resolve: (query) => ({
          status: "complete", binding: { ...binding, action: query.action }, contribution: "permissions", recognitionDomains: [],
          snapshot: { facts: [{ permission: query.action, effect: "grant" }], knownActions: [query.action] },
          assurance: { consistency: "current", dataAsOf: query.startedAt },
        }) }, requirements), recognitionRequirements: [], guards: [() => ({ status: "pass", validUntil: 1_001 })], condition: {
          validate: (value: unknown): value is { id: string } => typeof value === "object" && value !== null && "id" in value,
          test: async () => {
            conditionCalls += 1;
            if (conditionCalls === 2) now = 1_001;
            return { status: "pass" as const };
          },
        },
      } },
    });
    await expect(deadlineAuth.forContext({}).decideDynamic({ action: "files.read", resource: { id: "r1" } }))
      .resolves.toEqual({ outcome: "indeterminate", code: "guard-expired" });
    expect(conditionCalls).toBe(2);
  });

  it("preserves final condition unavailability, cancellation, and malformed-result faults", async () => {
    let calls = 0;
    const unavailable = fixture({ actions: { "files.read": {
      source: accept({ contribution: "permissions", recognitionDomains: [], resolve: (query) => ({
        status: "complete", binding: { ...binding, action: query.action }, contribution: "permissions", recognitionDomains: [],
        snapshot: { facts: [{ permission: query.action, effect: "grant" }], knownActions: [query.action] },
        assurance: { consistency: "current", dataAsOf: query.startedAt },
      }) }, requirements), recognitionRequirements: [], guards: [() => ({ status: "pass" })], condition: {
        validate: (value: unknown): value is { id: string } => typeof value === "object" && value !== null && "id" in value,
        test: async () => { calls += 1; return calls === 1 ? { status: "pass" as const } : { status: "unavailable" as const, code: "offline" }; },
      },
    } } });
    await expect(unavailable.forContext({}).decideDynamic({ action: "files.read", resource: { id: "r1" } }))
      .resolves.toEqual({ outcome: "indeterminate", code: "condition-unavailable" });

    calls = 0;
    let fulfillMalformed!: (value: unknown) => void;
    let malformedEntered!: () => void;
    const malformedWait = new Promise<void>((resolve) => { malformedEntered = resolve; });
    const malformedAuth = fixture({ actions: { "files.read": {
      source: accept({ contribution: "permissions", recognitionDomains: [], resolve: (query) => ({
        status: "complete", binding: { ...binding, action: query.action }, contribution: "permissions", recognitionDomains: [],
        snapshot: { facts: [{ permission: query.action, effect: "grant" }], knownActions: [query.action] },
        assurance: { consistency: "current", dataAsOf: query.startedAt },
      }) }, requirements), recognitionRequirements: [], guards: [() => ({ status: "pass" })], condition: {
        validate: (value: unknown): value is { id: string } => typeof value === "object" && value !== null && "id" in value,
        test: async () => {
          calls += 1;
          if (calls === 1) return { status: "pass" as const };
          return new Promise<unknown>((resolve) => { fulfillMalformed = resolve; malformedEntered(); });
        },
      },
    } } });
    const controller = new AbortController();
    const pending = malformedAuth.forContext({}, { signal: controller.signal })
      .decideDynamic({ action: "files.read", resource: { id: "r1" } });
    await malformedWait;
    controller.abort();
    fulfillMalformed({ status: "broken" });
    await expect(pending).rejects.toBeInstanceOf(AuthorizationFault);

    calls = 0;
    let rejectFinal!: (error: Error) => void;
    let finalEntered!: () => void;
    const entered = new Promise<void>((resolve) => { finalEntered = resolve; });
    const failure = new Error("final condition failure");
    const rejecting = fixture({ actions: { "files.read": {
      source: accept({ contribution: "permissions", recognitionDomains: [], resolve: (query) => ({
        status: "complete", binding: { ...binding, action: query.action }, contribution: "permissions", recognitionDomains: [],
        snapshot: { facts: [{ permission: query.action, effect: "grant" }], knownActions: [query.action] },
        assurance: { consistency: "current", dataAsOf: query.startedAt },
      }) }, requirements), recognitionRequirements: [], guards: [() => ({ status: "pass" })], condition: {
        validate: (value: unknown): value is { id: string } => typeof value === "object" && value !== null && "id" in value,
        test: () => ++calls === 1 ? Promise.resolve({ status: "pass" as const })
          : new Promise<never>((_resolve, reject) => { rejectFinal = reject; finalEntered(); }),
      },
    } } });
    const cancelController = new AbortController();
    const cancelPending = rejecting.forContext({}, { signal: cancelController.signal })
      .decideDynamic({ action: "files.read", resource: { id: "r1" } });
    await entered;
    cancelController.abort();
    rejectFinal(failure);
    await expect(cancelPending).resolves.toEqual({ outcome: "indeterminate", code: "cancelled" });
  });

  it("rejects receipts that expire while a resource condition is pending", async () => {
    let now = 1_000;
    const auth = fixture({
      clock: () => now,
      actions: { "files.read": { source: accept({ contribution: "permissions", recognitionDomains: [], resolve: (query) => ({
        status: "complete", binding: { ...binding, action: query.action }, contribution: "permissions", recognitionDomains: [],
        snapshot: { facts: [{ permission: query.action, effect: "grant" }], knownActions: [query.action] },
        assurance: { consistency: "current", dataAsOf: query.startedAt },
      }) }, { consistency: "current", maxAgeMs: 0 }), recognitionRequirements: [], condition: {
        validate: (value: unknown): value is { id: string } => typeof value === "object" && value !== null && "id" in value,
        test: async () => { now = 1_001; return { status: "pass" as const }; },
      } } },
    });
    await expect(auth.forContext({}).decideDynamic({ action: "files.read", resource: { id: "r1" } }))
      .resolves.toEqual({ outcome: "indeterminate", code: "assurance-unmet" });
  });

  it("treats a guard receipt expiring during a passing condition as indeterminate", async () => {
    let now = 1_000;
    const auth = fixture({
      clock: () => now,
      actions: { "files.read": { source: accept({ contribution: "permissions", recognitionDomains: [], resolve: (query) => ({
        status: "complete", binding: { ...binding, action: query.action }, contribution: "permissions", recognitionDomains: [],
        snapshot: { facts: [{ permission: query.action, effect: "grant" }], knownActions: [query.action] },
        assurance: { consistency: "current", dataAsOf: query.startedAt },
      }) }, requirements), recognitionRequirements: [], guards: [() => ({ status: "pass", validUntil: 1_001 })], condition: {
        validate: (value: unknown): value is { id: string } => typeof value === "object" && value !== null && "id" in value,
        test: async () => { now = 1_001; return { status: "pass" as const }; },
      } } },
    });
    await expect(auth.forContext({}).decideDynamic({ action: "files.read", resource: { id: "r1" } }))
      .resolves.toEqual({ outcome: "indeterminate", code: "guard-expired" });
  });

  it("applies the selected namespace resource contract to dynamic calls", async () => {
    const source: Source<unknown> = { contribution: "permissions", recognitionDomains: [], resolve: (query) => ({
      status: "complete", binding: { ...binding, action: query.action }, contribution: "permissions", recognitionDomains: [],
      snapshot: { facts: [{ permission: query.action, effect: "grant" }], knownActions: [query.action] },
      assurance: { consistency: "current", dataAsOf: query.startedAt },
    }) };
    const auth = fixture({ actions: {}, routes: { "files.*": {
      source: accept(source, requirements), recognitionRequirements: [], condition: resource,
    } } });
    const handle = auth.forContext({});
    await expect(handle.decideDynamic({ action: "files.write" })).rejects.toBeInstanceOf(AuthorizationFault);
    await expect(handle.decideDynamic({ action: "files.write", resource: { ownerId: 42 } }))
      .rejects.toBeInstanceOf(AuthorizationFault);
    await expect(handle.decideDynamic({ action: "files.write", resource: { ownerId: "u1" } }))
      .resolves.toMatchObject({ outcome: "allow" });
  });

  it("distinguishes guard denial, expected unavailability, malformed output, and callback faults", async () => {
    const source: Source<unknown>["resolve"] = (query) => ({
      status: "complete", binding: { ...binding, action: query.action }, contribution: "permissions", recognitionDomains: [],
      snapshot: { facts: [{ permission: query.action, effect: "grant" }], knownActions: [query.action] },
      assurance: { consistency: "current", dataAsOf: query.startedAt },
    });
    const make = (guard: unknown) => fixture({ actions: { "files.read": {
      source: accept({ contribution: "permissions", recognitionDomains: [], resolve: source }, requirements),
      recognitionRequirements: [], guards: [guard],
    } } });
    await expect(make(() => ({ status: "deny", code: "suspended" })).forContext({}).decideDynamic({ action: "files.read" }))
      .resolves.toEqual({ outcome: "deny", code: "guard-denied" });
    await expect(make(() => ({ status: "unavailable", code: "timeout" })).forContext({}).decideDynamic({ action: "files.read" }))
      .resolves.toEqual({ outcome: "indeterminate", code: "guard-unavailable" });
    await expect(make(() => ({ status: "pass", validUntil: "later" })).forContext({}).decideDynamic({ action: "files.read" }))
      .rejects.toBeInstanceOf(AuthorizationFault);
    const failure = new Error("guard bug");
    await expect(make(() => { throw failure; }).forContext({}).decideDynamic({ action: "files.read" })).rejects.toBe(failure);
  });

  it("returns cancellation for an aborted condition rejection but preserves live developer faults", async () => {
    const failure = new Error("condition bug");
    const auth = fixture({ actions: { "files.read": { source: accept({
      contribution: "permissions", recognitionDomains: [], resolve: (query) => ({
        status: "complete", binding: { ...binding, action: query.action }, contribution: "permissions", recognitionDomains: [],
        snapshot: { facts: [{ permission: query.action, effect: "grant" }], knownActions: [query.action] },
        assurance: { consistency: "current", dataAsOf: query.startedAt },
      }),
    }, requirements), recognitionRequirements: [], condition: {
      validate: (value: unknown): value is { id: string } => typeof value === "object" && value !== null && "id" in value,
      test: async () => { throw failure; },
    } } } });
    const handle = auth.forContext({});
    await expect(handle.decideDynamic({ action: "files.read", resource: { id: "r1" } })).rejects.toBe(failure);
    let rejectCondition!: (error: Error) => void;
    let conditionEntered!: () => void;
    const entered = new Promise<void>((resolve) => { conditionEntered = resolve; });
    const pendingAuth = fixture({ actions: { "files.read": { source: accept({
      contribution: "permissions", recognitionDomains: [], resolve: (query) => ({
        status: "complete", binding: { ...binding, action: query.action }, contribution: "permissions", recognitionDomains: [],
        snapshot: { facts: [{ permission: query.action, effect: "grant" }], knownActions: [query.action] },
        assurance: { consistency: "current", dataAsOf: query.startedAt },
      }),
    }, requirements), recognitionRequirements: [], condition: {
      validate: (value: unknown): value is { id: string } => typeof value === "object" && value !== null && "id" in value,
      test: () => new Promise<never>((_resolve, reject) => { rejectCondition = reject; conditionEntered(); }),
    } } } });
    const controller = new AbortController();
    const pending = pendingAuth.forContext({}, { signal: controller.signal })
      .decideDynamic({ action: "files.read", resource: { id: "r1" } });
    await entered;
    controller.abort();
    rejectCondition(failure);
    await expect(pending).resolves.toEqual({ outcome: "indeterminate", code: "cancelled" });
  });

  it("does not let a narrower route drop a broader guard", () => {
    const source: Source<unknown> = { contribution: "permissions", recognitionDomains: [], resolve: () => ({ status: "miss" }) };
    const plan = accept(source, requirements);
    expect(() => fixture({ actions: {}, routes: {
      "files.*": { source: plan, recognitionRequirements: [], guards: [() => ({ status: "pass" })] },
      "files.private.*": { source: plan, recognitionRequirements: [] },
    } })).toThrow(AuthorizationFault);
  });
});
