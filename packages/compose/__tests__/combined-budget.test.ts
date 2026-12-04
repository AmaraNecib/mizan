import { expect, it } from "bun:test";
import { all, AuthorizationFault, createAuthorizer, fallback, type EvidencePlan, type SourceQuery } from "@mizan/compose";
import type { AuthorizationSnapshot } from "@mizan/core";
import { structuralEvidencePlan } from "./fixtures/structural-evidence-plan.js";

const binding = { subjectId: "u", partitionKey: "p", scope: {} };
const query: SourceQuery<unknown> = { ...binding, action: "read", context: {}, startedAt: 100 };
const requirements = { consistency: "current", maxAgeMs: 0 } as const;
const grant = { permission: "read", effect: "grant" } as const;
const denial = { permission: "read", effect: "deny" } as const;
const repeatedScope = Object.freeze(Object.fromEntries(Array.from({ length: 997 }, (_, i) => [`d${i}`, "x"])));

function contributor(name: string, snapshot: AuthorizationSnapshot, dataAsOf = 100): EvidencePlan<unknown> {
  return structuralEvidencePlan(name, [], requirements, () => snapshot, dataAsOf);
}

const cases: readonly { name: string; snapshot: AuthorizationSnapshot }[] = [
  { name: "facts", snapshot: { facts: Array.from({ length: 5_001 }, () => grant), knownActions: [] } },
  { name: "known actions", snapshot: { facts: [], knownActions: Array.from({ length: 5_001 }, () => "read") } },
  { name: "text", snapshot: { facts: [], knownActions: ["x".repeat(500_001)] } },
  {
    name: "entries",
    snapshot: {
      // Each occurrence spends 1 fact slot, 3 fact fields and 997 scope fields.
      // Reusing this input object cuts setup work; validation still clones each occurrence.
      facts: Array.from({ length: 50 }, () => ({ ...grant, scope: repeatedScope })),
      knownActions: [],
    },
  },
];

it("keeps the entries workload at 100,100 occurrences across two contributors", () => {
  const snapshot = cases.find(({ name }) => name === "entries")!.snapshot;
  expect(snapshot.facts.length).toBe(50);
  expect(snapshot.facts.every(fact =>
    Object.keys(fact).length === 3 && Object.keys(fact.scope ?? {}).length === 997,
  )).toBe(true);
  const entriesPerContributor = snapshot.facts.reduce((total, fact) =>
    total + 1 + Object.keys(fact).length + Object.keys(fact.scope ?? {}).length, 0,
  );
  expect(entriesPerContributor).toBe(50_050);
  expect(entriesPerContributor * 2).toBe(100_100);
});

for (const { name, snapshot } of cases) {
  it(`all.resolve rejects the combined ${name} budget across individually valid contributors`, async () => {
    const plan = all({ first: contributor("first", snapshot), second: contributor("second", snapshot) });
    await expect(plan.resolve(query)).rejects.toBeInstanceOf(AuthorizationFault);
  });

  it(`stale required evidence cannot hide the combined ${name} fault in direct fallback resolution`, async () => {
    const oversized = all({ first: contributor("first", snapshot, 0), second: contributor("second", snapshot) });
    const empty = { facts: [], knownActions: [] };
    let laterCalls = 0;
    const later = all({ first: contributor("first", empty), second: contributor("second", empty) });
    const counted = { ...later, resolve: (current: SourceQuery<unknown>) => { laterCalls += 1; return later.resolve(current); } };
    const plan = fallback([oversized, counted]);
    await expect(plan.resolve(query)).rejects.toBeInstanceOf(AuthorizationFault);
    expect(laterCalls).toBe(0);
  });

  it(`stale required evidence cannot hide the combined ${name} fault in authorizer fallback`, async () => {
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
    await expect(handle.can("read")).rejects.toBeInstanceOf(AuthorizationFault);
    expect(laterCalls).toBe(0);
  });
}

function exactLimitSetup(): { plan: EvidencePlan<unknown>; firstFacts: readonly typeof grant[]; secondFacts: readonly (typeof grant | typeof denial)[] } {
  const firstFacts = Array.from({ length: 5_000 }, () => grant);
  const secondFacts = [...Array.from({ length: 4_999 }, () => grant), denial];
  const first = contributor("first", { facts: firstFacts, knownActions: [] });
  const second = contributor("second", { facts: secondFacts, knownActions: [] });
  return { plan: all({ first: all({ first }), second }), firstFacts, secondFacts };
}

it("resolves every fact at the combined limit, including a final denial", async () => {
  const { plan } = exactLimitSetup();
  const result = await plan.resolve(query);
  expect(result.status).toBe("complete");
  if (result.status !== "complete") throw new Error("Expected complete evidence");
  expect(result.selected.map(receipt => receipt.evidence.snapshot.facts.length)).toEqual([5_000, 5_000]);
  expect(result.selected[1]!.evidence.snapshot.facts[4_999]).toEqual(denial);
});

it("authorizer denies when the final fact at the combined limit is a denial", async () => {
  const { plan, firstFacts, secondFacts } = exactLimitSetup();
  expect(firstFacts.length).toBe(5_000);
  expect(secondFacts.length).toBe(5_000);
  expect(secondFacts[4_999]).toEqual(denial);
  expect(firstFacts.length + secondFacts.length).toBe(10_000);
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
