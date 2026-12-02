import { evaluate, type AuthorizationPolicy } from "@mizan/core";
import { accept, createAuthorizer, type ResourceCondition, type Source } from "@mizan/compose";

type Context = { readonly principalId: string };
type Resource = { readonly recordId: string };

declare const policy: AuthorizationPolicy<"low" | "critical">;
declare const baseInput: {
  readonly action: string;
  readonly at: number;
  readonly snapshot: { readonly knownActions: readonly string[]; readonly facts: readonly [] };
};
evaluate({ ...baseInput, actionPolicy: { risk: "low" } });
evaluate({ ...baseInput, policy, actionPolicy: { risk: "critical" } });
const invalidBehavior: AuthorizationPolicy<"low"> = {
  riskLevels: ["low"],
  // @ts-expect-error policy behavior values are a closed union
  defaults: { unknownPermissions: "allow-if-wildcard-granty" },
};
// @ts-expect-error an inline risk label must be registered by the policy tuple
evaluate({ ...baseInput, policy: { riskLevels: ["low"] }, actionPolicy: { risk: "urgent" } });
void invalidBehavior;

const source: Source<Context> = {
  contribution: "permissions",
  recognitionDomains: [],
  resolve: (query) => ({
    status: "complete",
    binding: {
      subjectId: query.context.principalId,
      partitionKey: "consumer-fixture",
      action: query.action,
      scope: {},
    },
    contribution: "permissions",
    recognitionDomains: [],
    snapshot: { facts: [], knownActions: ["records:read", "records:manage"] },
    assurance: { consistency: "current", dataAsOf: query.startedAt },
  }),
};
const plan = accept(source, { consistency: "current", maxAgeMs: 1_000 });
const resourceCondition: ResourceCondition<Context, Resource> = {
  validate: (value): value is Resource => typeof value === "object" && value !== null && "recordId" in value && typeof value.recordId === "string",
  test: (_context, _resource) => ({ status: "pass" }),
};
const authorizer = createAuthorizer({
  policy: { riskLevels: ["low", "critical"] },
  bindContext: (context: Context) => ({ subjectId: context.principalId, partitionKey: "consumer-fixture", scope: {} }),
  actions: {
    "records:read": { source: plan, recognitionRequirements: [] },
    "records:manage": { source: plan, recognitionRequirements: [], condition: resourceCondition },
  },
});
const request = authorizer.forContext({ principalId: "p-1" });
request.can("records:read");
request.can("records:manage", { recordId: "r-1" });
request.decide("records:manage", { recordId: "r-1" });
// @ts-expect-error exact action keys reject unknown colon keys
request.can("records:archive");
// @ts-expect-error resource-bearing actions require their declared resource
request.can("records:manage");
// @ts-expect-error resource-free actions reject extra resource arguments
request.decide("records:read", { recordId: "r-1" });
// @ts-expect-error exact resource type is retained
request.can("records:manage", { ownerId: "p-1" });
