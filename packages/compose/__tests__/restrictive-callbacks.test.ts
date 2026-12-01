import { describe, expect, it } from "bun:test";
import { accept, AuthorizationFault, createAuthorizer, type Guard, type ResourceCondition, type Source } from "@mizan/compose";

const binding = { subjectId: "u1", partitionKey: "p1", scope: {} };
const source: Source<unknown> = { contribution: "permissions", recognitionDomains: [], resolve: (query) => ({
  status: "complete", binding: { ...binding, action: query.action }, contribution: "permissions", recognitionDomains: [],
  snapshot: { knownActions: [], facts: [{ permission: query.action, effect: "grant" }] },
  assurance: { consistency: "current", dataAsOf: 1_000 },
}) };
const validate = (value: unknown): value is { id: string } => typeof value === "object" && value !== null && "id" in value && typeof value.id === "string";
function make(options: { guards?: readonly Guard<unknown>[]; test?: ResourceCondition<unknown, { id: string }>["test"]; resolve?: Source<unknown>["resolve"] } = {}) {
  return createAuthorizer({ policy: { riskLevels: ["low"] }, bindContext: () => binding, clock: () => 1_000, actions: {
    read: { source: accept({ ...source, resolve: options.resolve ?? source.resolve }, { consistency: "current", maxAgeMs: 100 }),
      recognitionRequirements: [], guards: options.guards ?? [], condition: { validate, test: options.test ?? (() => ({ status: "pass" })) },
    },
  } });
}

describe("restrictive callback contracts", () => {
  it("rejects missing and invalid resources on static calls when types are bypassed", async () => {
    const request = make().forContext({});
    // @ts-expect-error exercise JavaScript callers that omit a required resource
    await expect(request.can("read")).rejects.toBeInstanceOf(AuthorizationFault);
    // @ts-expect-error decide enforces the same missing-resource runtime contract
    await expect(request.decide("read")).rejects.toBeInstanceOf(AuthorizationFault);
    // @ts-expect-error exercise malformed resources from an untyped caller
    await expect(request.can("read", { id: 42 })).rejects.toBeInstanceOf(AuthorizationFault);
    // @ts-expect-error decide enforces the same invalid-resource runtime contract
    await expect(request.decide("read", { id: 42 })).rejects.toBeInstanceOf(AuthorizationFault);
  });

  it("runs guards in order and stops before acquisition or conditions on refusal", async () => {
    for (const status of ["deny", "unavailable"] as const) {
      const events: string[] = [];
      const auth = make({ guards: [
        () => { events.push("first"); return { status: "pass" }; },
        () => { events.push("second"); return { status, code: "private-host-code" }; },
        () => { events.push("third"); return { status: "pass" }; },
      ], resolve: () => { throw new Error("source must not run"); }, test: () => { throw new Error("condition must not run"); } });
      await expect(auth.forContext({}).decide("read", { id: "f1" })).resolves.toEqual({
        outcome: status === "deny" ? "deny" : "indeterminate", code: status === "deny" ? "guard-denied" : "guard-unavailable",
      });
      expect(events).toEqual(["first", "second"]);
    }
  });

  it("does not invoke a condition without an underlying grant", async () => {
    const auth = make({ resolve: (query) => ({
      status: "complete", binding: { ...binding, action: query.action }, contribution: "permissions", recognitionDomains: [],
      snapshot: { facts: [], knownActions: [] }, assurance: { consistency: "current", dataAsOf: 1_000 },
    }), test: () => { throw new Error("condition cannot manufacture a grant"); } });
    await expect(auth.forContext({}).can("read", { id: "f1" })).resolves.toBe(false);
  });

  it("projects explicit condition denial and expected unavailability to false", async () => {
    for (const status of ["deny", "unavailable"] as const) {
      const request = make({ test: () => status === "deny" ? { status } : { status, code: "private-timeout" } }).forContext({});
      await expect(request.decide("read", { id: "f1" })).resolves.toEqual({
        outcome: status === "deny" ? "deny" : "indeterminate", code: status === "deny" ? "condition-denied" : "condition-unavailable",
      });
      await expect(request.can("read", { id: "f1" })).resolves.toBe(false);
    }
  });

  it("preserves live callback errors but cancels rejected guard, source and condition callbacks after abort", async () => {
    for (const checkpoint of ["guard", "source", "condition"] as const) {
      for (const abort of [false, true]) {
        const controller = new AbortController();
        const error = new Error(`${checkpoint} developer fault`);
        const reject = async (): Promise<never> => { if (abort) controller.abort(); throw error; };
        const request = make({
          ...(checkpoint === "guard" ? { guards: [reject] } : {}),
          ...(checkpoint === "source" ? { resolve: reject } : {}),
          ...(checkpoint === "condition" ? { test: reject } : {}),
        }).forContext({}, { signal: controller.signal });
        const pending = request.decide("read", { id: "f1" });
        if (abort) await expect(pending).resolves.toEqual({ outcome: "indeterminate", code: "cancelled" });
        else await expect(pending).rejects.toBe(error);
      }
    }
  });

  it("rejects fulfilled malformed guard and condition results even after abort", async () => {
    for (const checkpoint of ["guard", "condition"] as const) {
      for (const malformed of [null, { status: "other" }, { status: "pass", extra: true }, { status: "unavailable" }]) {
        const controller = new AbortController();
        const fulfill = async () => { controller.abort(); return malformed as never; };
        const request = make(checkpoint === "guard" ? { guards: [fulfill] } : { test: fulfill })
          .forContext({}, { signal: controller.signal });
        await expect(request.decide("read", { id: "f1" })).rejects.toBeInstanceOf(AuthorizationFault);
      }
    }
  });

  it("honors pre-cancellation before invoking a throwing resource validator", async () => {
    let validations = 0;
    const controller = new AbortController(); controller.abort();
    const auth = createAuthorizer({ policy: { riskLevels: ["low"] }, bindContext: () => binding, clock: () => 1_000, actions: {
      read: { source: accept(source, { consistency: "current", maxAgeMs: 100 }), recognitionRequirements: [],
        condition: { validate: (_value: unknown): _value is { id: string } => {
          validations += 1; throw new Error("pre-cancelled resource callback must not run");
        }, test: () => ({ status: "pass" as const }) },
      },
    } });
    await expect(auth.forContext({}, { signal: controller.signal }).decide("read", { id: "f1" }))
      .resolves.toEqual({ outcome: "indeterminate", code: "cancelled" });
    expect(validations).toBe(0);
  });

  it("honors pre-cancellation without running host callbacks", async () => {
    const controller = new AbortController(); controller.abort();
    const request = make({ guards: [() => { throw new Error("must not run"); }] }).forContext({}, { signal: controller.signal });
    await expect(request.decide("read", { id: "f1" })).resolves.toEqual({ outcome: "indeterminate", code: "cancelled" });
  });
});
