import { describe, expect, it } from "bun:test";
import { accept, createAuthorizer, type Decision, type Source } from "@mizan/compose";

const binding = { subjectId: "u1", partitionKey: "p1", scope: {} };
const validate = (value: unknown): value is { id: string } =>
  typeof value === "object" && value !== null && "id" in value && typeof value.id === "string";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

const boundaries: readonly { name: string; expected: Decision }[] = [
  { name: "receipt age", expected: { outcome: "indeterminate", code: "assurance-unmet" } },
  { name: "retained guard deadline", expected: { outcome: "indeterminate", code: "guard-expired" } },
  { name: "grant expiry", expected: { outcome: "deny", code: "no-applicable-grant" } },
  { name: "new denial", expected: { outcome: "deny", code: "explicit-deny" } },
  { name: "cancellation", expected: { outcome: "indeterminate", code: "cancelled" } },
];

describe("final condition callback boundaries", () => {
  for (const boundary of boundaries) {
    it(`does not start the final condition after ${boundary.name} changes during the final guard`, async () => {
      let now = 1_000;
      let sourceCalls = 0;
      let guardCalls = 0;
      let conditionCalls = 0;
      const entered = deferred();
      const release = deferred();
      const controller = new AbortController();
      const source: Source<unknown> = {
        contribution: "permissions", recognitionDomains: [], resolve: (query) => {
          sourceCalls += 1;
          return {
            status: "complete", binding: { ...binding, action: query.action },
            contribution: "permissions", recognitionDomains: [],
            snapshot: { knownActions: [query.action], facts: [
              { permission: query.action, effect: "grant",
                ...(boundary.name === "grant expiry" ? { expiresAt: 1_001 } : {}) },
              ...(boundary.name === "new denial" ? [{ permission: "*", effect: "deny" as const, startsAt: 1_001 }] : []),
            ] },
            assurance: { consistency: "current", dataAsOf: 1_000 },
          };
        },
      };
      const auth = createAuthorizer({ policy: { riskLevels: ["low"] }, bindContext: () => binding, clock: () => now, actions: {
        read: {
          source: accept(source, { consistency: "current", maxAgeMs: boundary.name === "receipt age" ? 0 : 100 }),
          recognitionRequirements: [],
          guards: [async () => {
            guardCalls += 1;
            if (guardCalls === 3) { entered.resolve(); await release.promise; }
            return { status: "pass" as const,
              ...(boundary.name === "retained guard deadline" ? { validUntil: 1_001 } : {}) };
          }],
          condition: { validate, test: async () => { conditionCalls += 1; return { status: "pass" as const }; } },
        },
      } });
      const pending = auth.forContext({}, { signal: controller.signal }).decide("read", { id: "r1" });
      await entered.promise;
      expect(conditionCalls).toBe(1);
      now = 1_001;
      if (boundary.name === "cancellation") controller.abort();
      release.resolve();
      await expect(pending).resolves.toEqual(boundary.expected);
      expect(conditionCalls).toBe(1);
      expect(guardCalls).toBe(3);
      expect(sourceCalls).toBe(1);
    });
  }

  for (const mode of ["expired grant", "live rejection"] as const) {
    it(`preserves ${mode} after the final condition await`, async () => {
      let now = 1_000;
      let sourceCalls = 0;
      let conditionCalls = 0;
      let guardCalls = 0;
      const failure = new Error("live final condition failure");
      const entered = deferred();
      const release = deferred();
      const source: Source<unknown> = {
        contribution: "permissions", recognitionDomains: [], resolve: (query) => {
          sourceCalls += 1;
          return {
            status: "complete", binding: { ...binding, action: query.action },
            contribution: "permissions", recognitionDomains: [],
            snapshot: { knownActions: [query.action], facts: [
              { permission: query.action, effect: "grant", expiresAt: 1_001 },
            ] }, assurance: { consistency: "current", dataAsOf: 1_000 },
          };
        },
      };
      const auth = createAuthorizer({ policy: { riskLevels: ["low"] }, bindContext: () => binding, clock: () => now, actions: {
        read: { source: accept(source, { consistency: "current", maxAgeMs: 100 }), recognitionRequirements: [],
          guards: [() => { guardCalls += 1; return { status: "pass" as const }; }],
          condition: { validate, test: async () => {
            conditionCalls += 1;
            if (conditionCalls === 2) {
              entered.resolve();
              await release.promise;
              if (mode === "live rejection") throw failure;
            }
            return { status: "pass" as const };
          } },
        },
      } });
      const pending = auth.forContext({}).decide("read", { id: "r1" });
      await entered.promise;
      now = 1_001;
      release.resolve();
      if (mode === "live rejection") await expect(pending).rejects.toBe(failure);
      else await expect(pending).resolves.toEqual({ outcome: "deny", code: "no-applicable-grant" });
      expect(conditionCalls).toBe(2);
      expect(guardCalls).toBe(3);
      expect(sourceCalls).toBe(1);
    });
  }
});
