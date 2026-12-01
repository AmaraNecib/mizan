import { expect, it } from "bun:test";
import { accept, all, AuthorizationFault, createAuthorizer, fallback, type EvidencePlan, type SourceQuery } from "@mizan/compose";
import type { AuthorizationSnapshot } from "@mizan/core";

const binding = { subjectId: "u", partitionKey: "p", scope: {} };
const query: SourceQuery<unknown> = { ...binding, action: "read", context: {}, startedAt: 100 };
const requirements = { consistency: "current", maxAgeMs: 0 } as const;
const grant = { permission: "read", effect: "grant" } as const;
const denial = { permission: "read", effect: "deny" } as const;

function contributor(name: string, snapshot: AuthorizationSnapshot, dataAsOf = 100): EvidencePlan<unknown> {
  return accept({
    contribution: name, recognitionDomains: [],
    resolve: current => ({
      status: "complete", binding: { ...binding, action: current.action }, contribution: name,
      recognitionDomains: [], snapshot, assurance: { consistency: "current", dataAsOf },
    }),
  }, requirements);
}

const cases: readonly { name: string; snapshot: AuthorizationSnapshot }[] = [
  { name: "facts", snapshot: { facts: Array.from({ length: 5_001 }, () => grant), knownActions: [] } },
  { name: "known actions", snapshot: { facts: [], knownActions: Array.from({ length: 5_001 }, () => "read") } },
  { name: "text", snapshot: { facts: [], knownActions: ["x".repeat(500_001)] } },
  {
    name: "entries",
    snapshot: {
      // Each occurrence spends 1 fact slot, 3 fact fields and 997 scope fields.
      facts: Array.from({ length: 50 }, () => ({
        ...grant, scope: Object.fromEntries(Array.from({ length: 997 }, (_, i) => [`d${i}`, "x"])),
      })), knownActions: [],
    },
  },
];

for (const { name, snapshot } of cases) {
  it(`all.resolve rejects the combined ${name} budget across individually valid contributors`, async () => {
    const plan = all({ first: contributor("first", snapshot), second: contributor("second", snapshot) });
    await expect(plan.resolve(query)).rejects.toBeInstanceOf(AuthorizationFault);
  });

  it(`stale required evidence cannot hide the combined ${name} fault behind fallback`, async () => {
    const oversized = all({ first: contributor("first", snapshot, 0), second: contributor("second", snapshot) });
    const empty = { facts: [], knownActions: [] };
    let laterCalls = 0;
    const later = all({ first: contributor("first", empty), second: contributor("second", empty) });
    const counted = { ...later, resolve: (current: SourceQuery<unknown>) => { laterCalls += 1; return later.resolve(current); } };
    const plan = fallback([oversized, counted]);
    const handle = createAuthorizer({
      bindContext: () => binding, policy: { riskLevels: ["low"] }, clock: () => 100,
      actions: { read: { source: plan, recognitionRequirements: [] } },
    }).forContext({});
    await expect(plan.resolve(query)).rejects.toBeInstanceOf(AuthorizationFault);
    await expect(handle.can("read")).rejects.toBeInstanceOf(AuthorizationFault);
    expect(laterCalls).toBe(0);
  });
}

it("keeps every fact at the combined limit, including a final denial", async () => {
  const first = contributor("first", { facts: Array.from({ length: 5_000 }, () => grant), knownActions: [] });
  const second = contributor("second", { facts: [...Array.from({ length: 4_999 }, () => grant), denial], knownActions: [] });
  const plan = all({ first: all({ first }), second });
  const result = await plan.resolve(query);
  expect(result.status).toBe("complete");
  if (result.status !== "complete") throw new Error("Expected complete evidence");
  expect(result.selected.map(receipt => receipt.evidence.snapshot.facts.length)).toEqual([5_000, 5_000]);
  const handle = createAuthorizer({
    bindContext: () => binding, policy: { riskLevels: ["low"] }, clock: () => 100,
    actions: { read: { source: plan, recognitionRequirements: [] } },
  }).forContext({});
  await expect(handle.decide("read")).resolves.toEqual({ outcome: "deny", code: "explicit-deny" });
});

it("does not charge discarded equivalent alternatives against selected required evidence", async () => {
  const snapshot = { facts: Array.from({ length: 5_000 }, () => grant), knownActions: [] };
  const plan = all({
    first: fallback([contributor("first", snapshot, 0), contributor("first", snapshot)]),
    second: contributor("second", snapshot),
  });
  await expect(plan.resolve(query)).resolves.toMatchObject({ status: "complete" });
});

it("validates malformed required facts before stale assurance can trigger fallback", async () => {
  const malformed: EvidencePlan<unknown> = {
    contributions: ["second"], recognitionDomains: [],
    resolve: current => ({ status: "complete", selected: [{
      evidence: {
        status: "complete", binding: { ...binding, action: current.action }, contribution: "second",
        recognitionDomains: [], snapshot: { facts: [{ permission: "read", effect: "invented" }], knownActions: [] },
        assurance: { consistency: "current", dataAsOf: 0 },
      }, requirements,
    }] } as never),
  };
  const empty = { facts: [], knownActions: [] };
  const plan = fallback([
    all({ first: contributor("first", empty, 0), second: malformed }),
    all({ first: contributor("first", empty), second: contributor("second", empty) }),
  ]);
  await expect(plan.resolve(query)).rejects.toBeInstanceOf(AuthorizationFault);
});
