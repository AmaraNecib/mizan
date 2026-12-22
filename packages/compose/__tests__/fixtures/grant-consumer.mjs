import assert from "node:assert/strict";
import { accept, createAuthorizer, forAction } from "@mizan/compose";

const context = { userId: "owner-a", tenantId: "tenant-a" };
const validate = (value) => typeof value === "object" && value !== null && typeof value.id === "string";
let owner = "owner-a";
let frozen = false;
let observations = 0;
const source = {
  contribution: "permissions",
  recognitionDomains: ["catalog"],
  resolve: (query) => ({
    status: "complete",
    binding: { subjectId: query.context.userId, partitionKey: query.context.tenantId, action: query.action, scope: { tenant: query.context.tenantId } },
    contribution: "permissions",
    recognitionDomains: ["catalog"],
    snapshot: { knownActions: ["files.edit"], facts: [] },
    assurance: { consistency: "current", dataAsOf: 1_000 },
  }),
};
const rule = forAction().action("files.edit", validate).observe(({ confirmation, context: requestContext, resource }) => {
  observations += 1;
  if (frozen) return { status: "deny" };
  const status = owner === requestContext.userId && resource.id === "file-1" ? "match" : "no-match";
  return {
    status,
    confirmCurrent: (binding) => binding === confirmation
      ? { status: "confirmed" }
      : { status: "shared-unavailable", code: "request-binding-mismatch" },
  };
});
const authorizer = createAuthorizer({
  policy: { riskLevels: ["low"] },
  bindContext: (requestContext) => ({ subjectId: requestContext.userId, partitionKey: requestContext.tenantId, scope: { tenant: requestContext.tenantId } }),
  actions: { "files.edit": { source: accept(source, { consistency: "current", maxAgeMs: 1_000 }), recognitionRequirements: ["catalog"], grant: rule } },
  clock: () => 1_000,
});
const request = authorizer.forContext(context);
assert.equal((await request.decide("files.edit", { id: "file-1" })).outcome, "allow");
assert.equal(observations, 1, "one joint host observation runs per decision");
owner = "owner-b";
assert.deepEqual(await request.decide("files.edit", { id: "file-1" }), { outcome: "deny", code: "no-applicable-grant" });
frozen = true;
assert.deepEqual(await request.decide("files.edit", { id: "file-1" }), { outcome: "deny", code: "condition-denied" });
console.log("workspace grant fixture passed (not part of installed packed-consumer runtime coverage): one joint observation, current ownership, shared freeze");
