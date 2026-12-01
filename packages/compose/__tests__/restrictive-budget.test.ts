import { expect, it } from "bun:test";
import { accept, all, AuthorizationFault, createAuthorizer, fallback, type Source } from "@mizan/compose";

const binding = { subjectId: "u", partitionKey: "p", scope: {} };
const grant = { permission: "read", effect: "grant" } as const;
const validate = (value: unknown): value is { id: string } =>
  typeof value === "object" && value !== null && "id" in value && typeof value.id === "string";

for (const abort of [false, true]) {
  it(`preserves a combined budget fault through guarded resource acquisition with abort=${abort}`, async () => {
    const controller = new AbortController();
    let conditionCalls = 0;
    let fallbackCalls = 0;
    let guardCalls = 0;
    const contributor = (name: string, dataAsOf: number): Source<unknown> => ({
      contribution: name, recognitionDomains: [], resolve: query => {
        if (abort && name === "second") controller.abort();
        return {
          status: "complete", binding: { ...binding, action: query.action }, contribution: name, recognitionDomains: [],
          snapshot: { facts: Array.from({ length: 5_001 }, () => grant), knownActions: [] },
          assurance: { consistency: "current", dataAsOf },
        };
      },
    });
    const requirements = { consistency: "current", maxAgeMs: 0 } as const;
    const oversized = all({ first: accept(contributor("first", 0), requirements), second: accept(contributor("second", 100), requirements) });
    const later = { ...oversized, resolve: () => { fallbackCalls += 1; throw new Error("budget faults must not fall back"); } };
    const request = createAuthorizer({
      bindContext: () => binding, policy: { riskLevels: ["low"] }, clock: () => 100,
      actions: { read: {
        source: fallback([oversized, later]), recognitionRequirements: [],
        guards: [() => { guardCalls += 1; return { status: "pass" as const }; }],
        condition: { validate, test: () => { conditionCalls += 1; return { status: "pass" as const }; } },
      } },
    }).forContext({}, { signal: controller.signal });
    await expect(request.decide("read", { id: "resource" })).rejects.toBeInstanceOf(AuthorizationFault);
    expect(guardCalls).toBe(1);
    expect(conditionCalls).toBe(0);
    expect(fallbackCalls).toBe(0);
  });
}

it("retains a newly active final denial at the exact combined fact budget after a resource wait", async () => {
  let now = 100;
  let acquisitions = 0;
  let guardCalls = 0;
  const contributor = (name: string, finalDenial: boolean): Source<unknown> => ({
    contribution: name, recognitionDomains: [], resolve: query => {
      acquisitions += 1;
      return {
        status: "complete", binding: { ...binding, action: query.action }, contribution: name, recognitionDomains: [],
        snapshot: { facts: [...Array.from({ length: finalDenial ? 4_999 : 5_000 }, () => grant),
          ...(finalDenial ? [{ permission: "*", effect: "deny" as const, startsAt: 101 }] : [])], knownActions: [] },
        assurance: { consistency: "current", dataAsOf: 100 },
      };
    },
  });
  const requirements = { consistency: "current", maxAgeMs: 1 } as const;
  const plan = all({ grants: accept(contributor("grants", false), requirements), denials: accept(contributor("denials", true), requirements) });
  const request = createAuthorizer({
    bindContext: () => binding, policy: { riskLevels: ["low"] }, clock: () => now,
    actions: { read: { source: plan, recognitionRequirements: [],
      guards: [() => { guardCalls += 1; return { status: "pass" as const, validUntil: 102 }; }],
      condition: { validate, test: async () => { await Promise.resolve(); now = 101; return { status: "pass" as const }; } },
    } },
  }).forContext({});
  await expect(request.decide("read", { id: "resource" })).resolves.toEqual({ outcome: "deny", code: "explicit-deny" });
  expect(acquisitions).toBe(2);
  expect(guardCalls).toBe(3);
});
