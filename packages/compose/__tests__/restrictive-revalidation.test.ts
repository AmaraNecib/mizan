import { describe, expect, it } from "bun:test";
import { accept, all, AuthorizationFault, createAuthorizer, type Guard, type ResourceCondition, type Source } from "@mizan/compose";

const bindContext = (_context: unknown) => ({ subjectId: "u1", partitionKey: "p1", scope: { tenant: "a" } });
const policy = { riskLevels: ["low"] } as const;
const source: Source<unknown> = {
  contribution: "permissions", recognitionDomains: [],
  resolve: (query) => ({
    status: "complete", binding: { subjectId: query.subjectId, partitionKey: query.partitionKey, scope: query.scope, action: query.action },
    contribution: "permissions", recognitionDomains: [],
    snapshot: { facts: [{ permission: query.action, effect: "grant" }], knownActions: [query.action] },
    assurance: { consistency: "current", dataAsOf: query.startedAt },
  }),
};
const plan = accept(source, { consistency: "current", maxAgeMs: 10_000 });
const condition: ResourceCondition<unknown, { id: string }> = {
  validate: (value): value is { id: string } => typeof value === "object" && value !== null && "id" in value && typeof value.id === "string",
  test: () => ({ status: "pass" }),
};

describe("retained restrictive requirements", () => {
  it("rejects guard arrays with holes, getters, or extra properties at setup", () => {
    let getterReads = 0;
    const accessor: Guard<unknown>[] = [];
    Object.defineProperty(accessor, "0", { get: () => { getterReads += 1; return () => ({ status: "pass" }); } });
    for (const guards of [new Array<Guard<unknown>>(1), accessor, Object.assign([], { hidden: "not a guard" })]) {
      expect(() => createAuthorizer({ bindContext, policy, actions: {
        read: { source: plan, recognitionRequirements: [], guards },
      } })).toThrow(AuthorizationFault);
    }
    expect(getterReads).toBe(0);
  });
  it("checks restrictive namespace ancestors even for one-character exact leaves", () => {
    expect(() => createAuthorizer({ bindContext, policy, actions: {
      "files.x": { source: plan, recognitionRequirements: [] },
    }, routes: { "files.*": { source: plan, recognitionRequirements: [], condition } } }))
      .toThrow(AuthorizationFault);
  });

  it("permits explicit null conditions on narrower definitions without inheriting a resource requirement", async () => {
    const broad = { ...condition, test: () => { throw new Error("broader condition must not run"); } };
    const auth = createAuthorizer({ bindContext, policy, clock: () => 1_000,
      actions: { "files.x": { source: plan, recognitionRequirements: [], condition: null } },
      routes: {
        "files.*": { source: plan, recognitionRequirements: [], condition: broad },
        "files.private.*": { source: plan, recognitionRequirements: [], condition: null },
      },
    });
    const request = auth.forContext({});
    await expect(request.decide("files.x")).resolves.toMatchObject({ outcome: "allow" });
    await expect(request.decideDynamic({ action: "files.private.read" })).resolves.toMatchObject({ outcome: "allow" });
    for (const action of ["files.x", "files.private.read"]) {
      await expect(request.decideDynamic({ action, resource: { id: "f1" } })).rejects.toBeInstanceOf(AuthorizationFault);
    }
  });

  it("requires an explicit guard declaration under every ancestor, including an empty list", () => {
    expect(() => createAuthorizer({ bindContext, policy, actions: {
      "files.read": { source: plan, recognitionRequirements: [] },
    }, routes: { "*": { source: plan, recognitionRequirements: [], guards: [] } } }))
      .toThrow(AuthorizationFault);
  });
  it("preserves malformed fulfilled source and plan faults after cancellation", async () => {
    for (const structural of [false, true]) {
      const controller = new AbortController();
      const resolve = async () => { controller.abort(); return null as never; };
      const selected = structural ? { contributions: ["permissions"], recognitionDomains: [], resolve }
        : accept({ ...source, resolve }, { consistency: "current", maxAgeMs: 100 });
      const auth = createAuthorizer({ bindContext, policy, clock: () => 1_000, actions: {
        read: { source: selected, recognitionRequirements: [] },
      } });
      await expect(auth.forContext({}, { signal: controller.signal }).decide("read"))
        .rejects.toBeInstanceOf(AuthorizationFault);
    }
  });

  it("preserves core snapshot validation faults from fulfilled source data after abort", async () => {
    const controller = new AbortController();
    const invalidSource: Source<unknown> = { ...source, resolve: (query) => {
      controller.abort();
      return {
        status: "complete", binding: { ...bindContext({}), action: query.action }, contribution: "permissions", recognitionDomains: [],
        snapshot: { facts: [{ permission: "*", effect: "broken" }], knownActions: [] },
        assurance: { consistency: "current", dataAsOf: 1_000 },
      } as never;
    } };
    const auth = createAuthorizer({ bindContext, policy, clock: () => 1_000, actions: {
      read: { source: accept(invalidSource, { consistency: "current", maxAgeMs: 100 }), recognitionRequirements: [] },
    } });
    await expect(auth.forContext({}, { signal: controller.signal }).decide("read"))
      .rejects.toBeInstanceOf(AuthorizationFault);
  });

  it("checks retained guard expiry before a composed plan's aged-out evidence", async () => {
    let now = 1_000;
    const slow: Source<unknown> = { ...source, resolve: async (query) => { now = 1_001; return source.resolve(query); } };
    const auth = createAuthorizer({ bindContext, policy, clock: () => now, actions: {
      read: { source: all({ slow: accept(slow, { consistency: "current", maxAgeMs: 0 }) }), recognitionRequirements: [],
        guards: [() => ({ status: "pass" as const, validUntil: 1_001 })],
      },
    } });
    await expect(auth.forContext({}).decide("read")).resolves.toEqual({ outcome: "indeterminate", code: "guard-expired" });
  });

  it("rechecks changed guard outcomes even when evidence is incomplete or unavailable", async () => {
    for (const status of ["miss", "unavailable", "unacceptable"] as const) {
      for (const changed of ["deny", "unavailable"] as const) {
        let revoked = false;
        const incomplete = { contributions: ["permissions"], recognitionDomains: [], resolve: async () => {
          revoked = true;
          return status === "miss" ? { status } : status === "unavailable" ? { status, code: "offline" }
            : { status, code: "assurance-unmet" as const };
        } };
        const auth = createAuthorizer({ bindContext, policy, clock: () => 1_000, actions: {
          read: { source: incomplete, recognitionRequirements: [],
            guards: [() => revoked ? { status: changed, code: "revoked" } : { status: "pass" as const }],
          },
        } });
        await expect(auth.forContext({}).decide("read")).resolves.toEqual({
          outcome: changed === "deny" ? "deny" : "indeterminate", code: changed === "deny" ? "guard-denied" : "guard-unavailable",
        });
      }
    }
  });

  for (const checkpoint of ["source", "condition"] as const) {
    it(`rechecks changed guard outcomes after ${checkpoint} work`, async () => {
      for (const changed of ["deny", "unavailable"] as const) {
        let revoked = false;
        const guardedSource: Source<unknown> = { ...source, resolve: async (query) => {
          if (checkpoint === "source") revoked = true;
          return source.resolve(query);
        } };
        const auth = createAuthorizer({ bindContext, policy, clock: () => 1_000, actions: {
          read: { source: accept(guardedSource, { consistency: "current", maxAgeMs: 100 }), recognitionRequirements: [],
            guards: [() => revoked ? { status: changed, code: "revoked" } : { status: "pass" as const }],
            condition: { ...condition, test: () => { revoked = true; return { status: "pass" as const }; } },
          },
        } });
        await expect(auth.forContext({}).decide("read", { id: "f1" })).resolves.toEqual({
          outcome: changed === "deny" ? "deny" : "indeterminate", code: changed === "deny" ? "guard-denied" : "guard-unavailable",
        });
      }
    });
  }

  it("does not refresh an expired guard pass after the condition waits", async () => {
    let now = 1_000;
    const guard: Guard<unknown> = () => ({ status: "pass", validUntil: now + 1 });
    const auth = createAuthorizer({ bindContext, policy, clock: () => now, actions: {
      "files.read": { source: plan, recognitionRequirements: [], guards: [guard], condition: {
        ...condition, test: () => { now = 1_001; return { status: "pass" as const }; },
      } },
    } });
    await expect(auth.forContext({}).decide("files.read", { id: "f1" }))
      .resolves.toEqual({ outcome: "indeterminate", code: "guard-expired" });
  });
});
