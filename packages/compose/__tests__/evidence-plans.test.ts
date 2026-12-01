import { expect, it } from "bun:test";
import {
  accept,
  all,
  createAuthorizer,
  fallback,
  type EvidencePlan,
  type Source,
  type SourceOutcome,
  type SourceQuery,
} from "@mizan/compose";

const bound = { subjectId: "u", partitionKey: "stored-tenant", scope: { tenant: "stored" } };
const fresh = { consistency: "current", maxAgeMs: 100 } as const;
const old = { consistency: "snapshot", maxAgeMs: 0 } as const;
const query: SourceQuery<unknown> = {
  ...bound, action: "files.read", context: {}, startedAt: 100,
};
function complete(
  current: SourceQuery<unknown>, contribution: string, facts: readonly unknown[],
  domains: readonly string[] = [], dataAsOf = 100, revision = "r1",
): Extract<SourceOutcome, { status: "complete" }> {
  return {
    status: "complete", binding: { ...bound, action: current.action }, contribution,
    recognitionDomains: domains, snapshot: { facts: facts as never, knownActions: [] },
    assurance: { consistency: "current", dataAsOf, revision },
  };
}
function source(
  contribution: string,
  resolve: Source<unknown>["resolve"],
  domains: readonly string[] = [],
): Source<unknown> {
  return { contribution, recognitionDomains: domains, resolve };
}

it("fallback distinguishes a cache miss from accepted complete-empty and stops on empty", async () => {
  const events: string[] = [];
  const cache = accept(source("permissions", () => { events.push("cache"); return { status: "miss" }; }), fresh);
  const primary = accept(source("permissions", current => {
    events.push("primary");
    return complete(current, "permissions", []);
  }), fresh);
  const later = accept(source("permissions", () => { events.push("later"); return { status: "unavailable", code: "offline" }; }), fresh);
  const plan = fallback([cache, primary, later]);
  await expect(plan.resolve(query)).resolves.toMatchObject({ status: "complete", selected: [{ evidence: { snapshot: { facts: [] } } }] });
  expect(events).toEqual(["cache", "primary"]);
});

for (const kind of ["fallback", "all"] as const) {
  it(`does not return complete ${kind} evidence when its final child aborts`, async () => {
    const signal = { aborted: false };
    const final = accept(source("permissions", current => {
      signal.aborted = true;
      return complete(current, "permissions", []);
    }), fresh);
    const plan = kind === "fallback" ? fallback([final]) : all({ final });
    await expect(plan.resolve({ ...query, signal })).resolves.toEqual({ status: "miss" });
  });

  it(`stops ${kind} before a later contributor when an earlier source aborts`, async () => {
    const signal = { aborted: false };
    let laterCalls = 0;
    const first = accept(source("permissions", current => {
      signal.aborted = true;
      return kind === "fallback" ? { status: "miss" } : complete(current, "permissions", []);
    }), fresh);
    const contribution = kind === "fallback" ? "permissions" : "denials";
    const later = accept(source(contribution, current => {
      laterCalls += 1;
      return complete(current, contribution, []);
    }), fresh);
    const plan = kind === "fallback" ? fallback([first, later]) : all({ first, later });
    const authorizer = createAuthorizer({
      policy: { riskLevels: ["low"] }, bindContext: () => bound,
      actions: { "files.read": { source: plan, recognitionRequirements: [] } }, clock: () => 100,
    });
    await expect(authorizer.forContext({}, { signal }).decide("files.read"))
      .resolves.toEqual({ outcome: "indeterminate", code: "cancelled" });
    expect(laterCalls).toBe(0);
  });
}

it("accepts equivalent fallback domain sets in different orders without rewriting receipts", async () => {
  const miss = accept(source("permissions", () => ({ status: "miss" }), ["catalog", "roles"]), fresh);
  const answer = accept(source("permissions", current => complete(current, "permissions", [], ["roles", "catalog"]), ["roles", "catalog"]), fresh);
  const plan = fallback([miss, answer]);
  const resolved = await plan.resolve(query);
  expect(resolved).toMatchObject({ status: "complete", selected: [{ evidence: { recognitionDomains: ["roles", "catalog"] } }] });
  const authorizer = createAuthorizer({
    policy: { riskLevels: ["low"] }, bindContext: () => bound,
    actions: { "files.read": { source: plan, recognitionRequirements: ["roles", "catalog"] } }, clock: () => 100,
  });
  await expect(authorizer.forContext({}).decide("files.read"))
    .resolves.toEqual({ outcome: "deny", code: "no-applicable-grant" });
});

it("fallback continues unavailable only when configured and preserves failure precedence", async () => {
  const unavailable = accept(source("permissions", () => ({ status: "unavailable", code: "offline" })), fresh);
  const miss = accept(source("permissions", () => ({ status: "miss" })), fresh);
  let successCalls = 0;
  const success = accept(source("permissions", current => { successCalls += 1; return complete(current, "permissions", []); }), fresh);
  await expect(fallback([unavailable, success]).resolve(query)).resolves.toEqual({ status: "unavailable", code: "offline" });
  expect(successCalls).toBe(0);
  await expect(fallback([unavailable, success], { onUnavailable: "continue" }).resolve(query)).resolves.toMatchObject({ status: "complete" });
  expect(successCalls).toBe(1);
  await expect(fallback([unavailable, miss]).resolve(query)).resolves.toEqual({ status: "unavailable", code: "offline" });
  await expect(fallback([unavailable, miss], { onUnavailable: "continue" }).resolve(query)).resolves.toEqual({ status: "unavailable", code: "offline" });
  const stale = accept(source("permissions", current => complete(current, "permissions", [], [], 0)), old);
  await expect(fallback([stale, miss]).resolve(query)).resolves.toMatchObject({ status: "unacceptable", code: "assurance-unmet" });
  await expect(fallback([stale, unavailable], { onUnavailable: "continue" }).resolve(query))
    .resolves.toEqual({ status: "unavailable", code: "offline" });
  await expect(fallback([miss, unavailable]).resolve(query)).resolves.toEqual({ status: "unavailable", code: "offline" });
  const throwing = accept(source("permissions", () => { throw new Error("unexpected"); }), fresh);
  await expect(fallback([throwing, miss]).resolve(query)).rejects.toThrow("unexpected");
});

it("all requires every disjoint contributor before returning grant and denial facts", async () => {
  const grant = accept(source("grants", current => complete(current, "grants", [
    { permission: "files.read", effect: "grant" },
  ])), fresh);
  const deny = accept(source("denials", current => complete(current, "denials", [
    { permission: "files.read", effect: "deny" },
  ])), fresh);
  const plan = all({ grants: grant, denials: deny });
  const result = await plan.resolve(query);
  expect(result).toMatchObject({ status: "complete", selected: [
    { evidence: { contribution: "grants" } }, { evidence: { contribution: "denials" } },
  ] });
  const incomplete = all({ grants: grant, denials: accept(source("denials", () => ({ status: "unavailable", code: "down" })), fresh) });
  await expect(incomplete.resolve(query)).resolves.toEqual({ status: "unavailable", code: "down" });
  const overlap = accept(source("grants", current => complete(current, "grants", [])), fresh);
  expect(() => all({ one: grant, duplicateContribution: overlap })).toThrow(/disjoint/u);
  const missing = all({ grants: grant, denials: accept(source("denials", () => ({ status: "miss" })), fresh) });
  await expect(missing.resolve(query)).resolves.toEqual({ status: "miss" });
});

it("resolves repeated fallback positions independently without memoizing", async () => {
  let calls = 0;
  const repeated = accept(source("permissions", current => {
    calls += 1;
    return calls === 1 ? { status: "miss" } : complete(current, "permissions", []);
  }), fresh);
  await expect(fallback([repeated, repeated]).resolve(query)).resolves.toMatchObject({ status: "complete" });
  expect(calls).toBe(2);
});

it("preserves each selected receipt's own age and consistency requirement", async () => {
  const strict = accept(source("grant", current => complete(current, "grant", [
    { permission: "files.read", effect: "grant" },
  ], [], 100)), { consistency: "current", maxAgeMs: 0 });
  const loose = accept(source("deny", current => complete(current, "deny", [], [], 100)), { consistency: "snapshot", maxAgeMs: 100 });
  const plan = all({ strict, loose });
  const resolution = await plan.resolve(query);
  expect(resolution).toMatchObject({ status: "complete", selected: [
    { requirements: { consistency: "current", maxAgeMs: 0 } },
    { requirements: { consistency: "snapshot", maxAgeMs: 100 } },
  ] });
});

it("unions required facts only after all contributors complete and core keeps denial precedence", async () => {
  const grants = accept(source("grants", current => complete(current, "grants", [
    { permission: "files.read", effect: "grant" },
  ])), fresh);
  const denials = accept(source("denials", current => complete(current, "denials", [
    { permission: "files.read", effect: "deny" },
  ])), fresh);
  const plan = all({ grants, denials });
  const authorizer = createAuthorizer({
    policy: { riskLevels: ["low"] }, bindContext: () => bound,
    actions: { "files.read": { source: plan, recognitionRequirements: [] } }, clock: () => 100,
  });
  await expect(authorizer.forContext({}).decide("files.read"))
    .resolves.toEqual({ outcome: "deny", code: "explicit-deny" });
});

it("rechecks every retained receipt after another contributor finishes loading", async () => {
  let now = 100;
  const grants = accept(source("grants", current => complete(current, "grants", [
    { permission: "files.read", effect: "grant" },
  ])), { consistency: "current", maxAgeMs: 0 });
  const denials = accept(source("denials", async current => {
    now = 101;
    return complete(current, "denials", []);
  }), { consistency: "current", maxAgeMs: 10 });
  const plan = all({ grants, denials });
  const authorizer = createAuthorizer({
    policy: { riskLevels: ["low"] }, bindContext: () => bound,
    actions: { "files.read": { source: plan, recognitionRequirements: [] } }, clock: () => now,
  });
  await expect(authorizer.forContext({}).decide("files.read"))
    .resolves.toEqual({ outcome: "indeterminate", code: "assurance-unmet" });
});

it("rejects structural selected sets that omit or duplicate declared contributions", async () => {
  const grant = accept(source("grant", current => complete(current, "grant", [])), fresh);
  const deny = accept(source("deny", current => complete(current, "deny", [])), fresh);
  const valid = all({ grant, deny });
  const malformed: EvidencePlan<unknown> = {
    ...valid,
    resolve: async current => {
      const result = await valid.resolve(current);
      if (result.status !== "complete") return result;
      return { status: "complete", selected: [result.selected[0]!, result.selected[0]!] };
    },
  };
  const authorizer = createAuthorizer({
    policy: { riskLevels: ["low"] }, bindContext: () => bound,
    actions: { "files.read": { source: malformed, recognitionRequirements: [] } }, clock: () => 100,
  });
  await expect(authorizer.forContext({}).decide("files.read")).rejects.toThrow(/contribution/u);
});

it("does not borrow the unselected fallback's looser final age requirement", async () => {
  let samples = 0;
  let laterCalls = 0;
  const strict = accept(source("permissions", current => complete(current, "permissions", [
    { permission: "files.read", effect: "grant" },
  ])), { consistency: "current", maxAgeMs: 0 });
  const loose = accept(source("permissions", current => {
    laterCalls += 1;
    return complete(current, "permissions", []);
  }), { consistency: "snapshot", maxAgeMs: 100 });
  const authorizer = createAuthorizer({
    policy: { riskLevels: ["low"] }, bindContext: () => bound,
    actions: { "files.read": { source: fallback([strict, loose]), recognitionRequirements: [] } },
    clock: () => ++samples <= 2 ? 100 : 101,
  });
  await expect(authorizer.forContext({}).decide("files.read"))
    .resolves.toEqual({ outcome: "indeterminate", code: "assurance-unmet" });
  expect(laterCalls).toBe(0);
});

it("validates multi-contributor recognition coverage and every original binding", async () => {
  for (const change of ["missing-domain", "extra-domain", "stored-binding"] as const) {
    const plan: EvidencePlan<unknown> = {
      contributions: ["grant", "deny"], recognitionDomains: ["catalog"],
      resolve: current => {
        const grant = complete(current, "grant", [{ permission: "files.read", effect: "grant" }], ["catalog"]);
        const deny = complete(current, "deny", [], change === "extra-domain" ? ["extra"] : []);
        return { status: "complete", selected: [
          { evidence: change === "missing-domain" ? { ...grant, recognitionDomains: [] } : grant, requirements: fresh },
          { evidence: change === "stored-binding" ? { ...deny, binding: { ...deny.binding, partitionKey: "wrong" } } : deny, requirements: fresh },
        ] };
      },
    };
    const authorizer = createAuthorizer({
      policy: { riskLevels: ["low"] }, bindContext: () => bound,
      actions: { "files.read": { source: plan, recognitionRequirements: ["catalog"] } }, clock: () => 100,
    });
    await expect(authorizer.forContext({}).decide("files.read")).rejects.toThrow();
  }
});

it("keeps snapshot budgets across the whole selected receipt set", async () => {
  const many = Array.from({ length: 5_001 }, () => ({ permission: "files.read", effect: "grant" }));
  const first = accept(source("first", current => complete(current, "first", many)), fresh);
  const second = accept(source("second", current => complete(current, "second", many)), fresh);
  const authorizer = createAuthorizer({
    policy: { riskLevels: ["low"] }, bindContext: () => bound,
    actions: { "files.read": { source: all({ first, second }), recognitionRequirements: [] } }, clock: () => 100,
  });
  await expect(authorizer.forContext({}).decide("files.read")).rejects.toThrow(/maximum array length/u);
});

it("rejects fallback array accessors without running them", () => {
  let reads = 0;
  const plans: EvidencePlan<unknown>[] = [];
  Object.defineProperty(plans, "0", { get: () => { reads += 1; return {}; } });
  expect(() => fallback(plans)).toThrow();
  expect(reads).toBe(0);
});

it("does not hide malformed structural evidence behind an expired fallback answer", async () => {
  const malformed: EvidencePlan<unknown> = {
    contributions: ["permissions"], recognitionDomains: [],
    resolve: current => ({ status: "complete", selected: [{
      evidence: complete(current, "permissions", [{ permission: "files.read", effect: "invented" }], [], 0),
      requirements: old,
    }] }),
  };
  const valid = accept(source("permissions", current => complete(current, "permissions", [])), fresh);
  await expect(fallback([malformed, valid]).resolve(query)).rejects.toThrow();
});

it("keeps host-authored plans structural while requiring exact declared receipt coverage", async () => {
  const plan: EvidencePlan<unknown> = {
    contributions: ["grant", "deny"], recognitionDomains: ["catalog"],
    resolve: current => ({ status: "complete", selected: [
      { evidence: complete(current, "grant", [], ["catalog"]), requirements: fresh },
      { evidence: complete(current, "deny", [], ["catalog"]), requirements: old },
    ] }),
  };
  const authorizer = createAuthorizer({
    policy: { riskLevels: ["low"] }, bindContext: () => bound,
    actions: { "files.read": { source: plan, recognitionRequirements: ["catalog"] } }, clock: () => 100,
  });
  await expect(authorizer.forContext({}).decide("files.read"))
    .resolves.toEqual({ outcome: "deny", code: "no-applicable-grant" });
});
