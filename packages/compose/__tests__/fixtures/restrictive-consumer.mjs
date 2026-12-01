import assert from "node:assert/strict";
import { accept, all, AuthorizationFault, createAuthorizer, fallback } from "@mizan/compose";

const binding = { subjectId: "u1", partitionKey: "p1", scope: { tenant: "a" } };
const validate = (value) => typeof value === "object" && value !== null && typeof value.ownerId === "string";
for (const mode of ["allow", "new-denial", "stale", "guard-expired", "grant-expired"]) {
  let now = 1_000;
  let calls = 0;
  let conditionCalls = 0;
  const conditionResources = [];
  const resource = { ownerId: "u1" };
  const source = (contribution) => ({
    contribution, recognitionDomains: [], resolve: async (query) => {
      calls += 1;
      return {
        status: "complete", contribution, recognitionDomains: [], binding: { ...binding, action: query.action },
        snapshot: { knownActions: [query.action], facts: contribution === "grants" ? [
          { permission: query.action, effect: "grant", ...(mode === "grant-expired" ? { expiresAt: 1_001 } : {}) },
        ] : mode === "new-denial" ? [{ permission: "*", effect: "deny", startsAt: 1_001 }] : [] },
        assurance: { consistency: "current", dataAsOf: 1_000 },
      };
    },
  });
  const grants = source("grants");
  const plan = all({
    grants: fallback([
      accept({ ...grants, resolve: () => ({ status: "miss" }) }, { consistency: "snapshot", maxAgeMs: 10_000 }),
      accept(grants, { consistency: "current", maxAgeMs: 100 }),
    ]),
    denials: accept(source("denials"), { consistency: "current", maxAgeMs: mode === "stale" ? 0 : 100 }),
  });
  const auth = createAuthorizer({ policy: { riskLevels: ["low"] }, bindContext: () => binding, clock: () => now,
    actions: { "files.read": { source: plan, recognitionRequirements: [],
      guards: [() => ({ status: "pass", ...(mode === "guard-expired" ? { validUntil: 1_001 } : {}) })],
      condition: { validate, test: async (_context, value) => {
        conditionCalls += 1;
        conditionResources.push(value);
        await Promise.resolve();
        now = 1_001;
        return { status: "pass" };
      } },
    } },
  });
  const request = auth.forContext({});
  await assert.rejects(request.decideDynamic({ action: "files.read" }), AuthorizationFault);
  await assert.rejects(request.can("files.read"), AuthorizationFault);
  await assert.rejects(request.decide("files.read"), AuthorizationFault);
  await assert.rejects(request.can("files.read", { ownerId: 42 }), AuthorizationFault);
  await assert.rejects(request.decide("files.read", { ownerId: 42 }), AuthorizationFault);
  const result = await request.decideDynamic({ action: "files.read", resource });
  assert.equal(result.code, {
    allow: "granted", "new-denial": "explicit-deny", stale: "assurance-unmet", "guard-expired": "guard-expired", "grant-expired": "no-applicable-grant",
  }[mode]);
  assert.equal(calls, 2, "final revalidation must not reacquire selected evidence");
  assert.equal(conditionCalls, mode === "allow" ? 2 : 1, "final guard permits at most one condition recheck");
  if (conditionCalls === 2) {
    assert.equal(conditionResources[0], resource);
    assert.equal(conditionResources[1], resource);
  }
}
console.log("restrictive consumer passed: typed resources, retained multi-source receipts, new denial, stale evidence, guard/grant expiry");
