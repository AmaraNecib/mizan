import assert from "node:assert/strict";
import { accept, all, createAuthorizer, fallback } from "@mizan/compose";
import { evaluate } from "@mizan/core";

const binding = { subjectId: "u", partitionKey: "stored", scope: { tenant: "blue" } };
const requirements = { consistency: "current", maxAgeMs: 10 };
let now = 100;
const complete = (query, contribution, facts) => ({
  status: "complete", binding: { ...binding, action: query.action }, contribution,
  recognitionDomains: ["catalog"], snapshot: { facts, knownActions: ["runtime.read"] },
  assurance: { consistency: "current", dataAsOf: 100, revision: "r17" },
});
const source = (contribution, resolve) => accept({ contribution, recognitionDomains: ["catalog"], resolve }, requirements);
let cacheCalls = 0;
let authorityCalls = 0;
const cache = source("permissions", query => {
  cacheCalls += 1;
  return cacheCalls === 1 ? { status: "miss" } : complete(query, "permissions", []);
});
const authority = source("permissions", query => {
  authorityCalls += 1;
  return complete(query, "permissions", [{ permission: "runtime.read", effect: "grant" }]);
});
const deny = source("denials", query => complete(query, "denials", [{ permission: "runtime.read", effect: "deny" }]));
const offline = source("denials", () => ({ status: "unavailable", code: "offline" }));
const definition = plan => ({ source: plan, recognitionRequirements: ["catalog"] });
const handle = plan => createAuthorizer({
  bindContext: () => binding, policy: { riskLevels: ["low"] }, actions: {},
  routes: { "runtime.*": definition(plan) }, clock: () => now,
}).forContext({});
const request = handle(fallback([cache, authority]));
assert.equal((await request.decideDynamic({ action: "runtime.read" })).outcome, "allow");
assert.deepEqual(await request.decideDynamic({ action: "runtime.read" }), { outcome: "deny", code: "no-applicable-grant" });
assert.equal(authorityCalls, 1);
assert.deepEqual(await handle(all({ authority, deny })).decideDynamic({ action: "runtime.read" }), { outcome: "deny", code: "explicit-deny" });
assert.deepEqual(await handle(all({ authority, offline })).decideDynamic({ action: "runtime.read" }), { outcome: "indeterminate", code: "evidence-unavailable" });
const receipts = await all({ authority, deny }).resolve({ ...binding, action: "runtime.read", context: {}, startedAt: now });
assert.equal(receipts.status, "complete");
assert.equal(receipts.selected[0].evidence.assurance.revision, "r17");
assert.deepEqual({ ...receipts.selected[0].evidence.binding.scope }, binding.scope);
assert.deepEqual(receipts.selected[0].requirements, requirements);
now = 111;
assert.deepEqual(await handle(authority).decideDynamic({ action: "runtime.read" }), { outcome: "indeterminate", code: "assurance-unmet" });
assert.equal(evaluate({ action: "runtime.read", at: now, snapshot: { knownActions: ["runtime.read"], facts: [{ permission: "runtime.read", effect: "grant" }] } }).outcome, "allow");
now = 100;
const reordered = fallback([
  accept({ contribution: "permissions", recognitionDomains: ["catalog", "roles"], resolve: () => ({ status: "miss" }) }, requirements),
  accept({ contribution: "permissions", recognitionDomains: ["roles", "catalog"], resolve: query => ({
    ...complete(query, "permissions", []), recognitionDomains: ["roles", "catalog"],
  }) }, requirements),
]);
assert.deepEqual(await handle(reordered).decideDynamic({ action: "runtime.read" }), { outcome: "deny", code: "no-applicable-grant" });
console.log("evidence consumer: miss, complete-empty, required denial, unavailable, retained metadata, age, reordered domains and core exports passed");
