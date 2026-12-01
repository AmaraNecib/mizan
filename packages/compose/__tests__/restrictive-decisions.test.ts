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
