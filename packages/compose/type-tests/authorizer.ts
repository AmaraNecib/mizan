import {
  accept,
  all,
  createAuthorizer,
  fallback,
  type Acceptance,
  type ActionDefinition,
  type Guard,
  type ResourceCondition,
  type Source,
} from "@mizan/compose";

import { importedAction, annotatedAction } from "./restrictive-definitions.js";

const riskPolicy = { riskLevels: ["low", "high", "critical"] } as const;
type Context = { readonly userId: string; readonly tenantId: string };
const source: Source<Context> = {
  contribution: "permissions",
  recognitionDomains: ["catalog"],
  resolve: (query) => ({
    status: "complete",
    binding: {
      subjectId: query.context.userId,
      partitionKey: query.context.tenantId,
      action: query.action,
      scope: { tenant: query.context.tenantId },
    },
    contribution: "permissions",
    recognitionDomains: ["catalog"],
    snapshot: { facts: [], knownActions: ["files.read"] },
    assurance: { consistency: "current", dataAsOf: query.startedAt },
  }),
};
const requirements: Acceptance = { consistency: "current", maxAgeMs: 500 };
const plan = accept(source, requirements);
const alternatives = fallback([plan, plan]);
const contributors = all({ permissions: plan, denials: accept({
  contribution: "denials", recognitionDomains: [], resolve: source.resolve,
}, requirements) });
void alternatives;
void contributors;
const sensitive = {
  source: plan,
  recognitionRequirements: ["catalog"],
  policy: { risk: "critical" },
} as const;
const authorizer = createAuthorizer({
  policy: riskPolicy,
  bindContext: (context: Context) => ({
    subjectId: context.userId,
    partitionKey: context.tenantId,
    scope: { tenant: context.tenantId },
  }),
  actions: { "files.read": sensitive, "files.write": { source: plan, recognitionRequirements: [] } },
});
const request = authorizer.forContext({ userId: "u1", tenantId: "t1" });
request.can("files.read");
request.decide("files.write");
request.decideDynamic({ action: "runtime.read" });

// @ts-expect-error an unregistered risk cannot be inferred from an action override
createAuthorizer({ policy: riskPolicy, bindContext: (context: Context) => ({ subjectId: context.userId, partitionKey: context.tenantId, scope: {} }), actions: { "files.read": { source: plan, recognitionRequirements: [], policy: { risk: "urgent" } } } });
// @ts-expect-error static action keys remain literal
request.can("files.delete");
// @ts-expect-error the public call surface cannot accept policy or assurance overrides
request.decide("files.read", { maxAgeMs: 0 });
const narrowSource: Source<{ userId: string; tenantId: string; admin: true }> = source as Source<{ userId: string; tenantId: string; admin: true }>;
// @ts-expect-error source context cannot be narrower than the context bound by the authorizer
createAuthorizer({ policy: riskPolicy, bindContext: (context: Context) => ({ subjectId: context.userId, partitionKey: context.tenantId, scope: {} }), actions: { "files.read": { source: accept(narrowSource, requirements), recognitionRequirements: [] } } });
const resourceAuthorizer = createAuthorizer({
  policy: riskPolicy,
  bindContext: (context: Context) => ({ subjectId: context.userId, partitionKey: context.tenantId, scope: {} }),
  actions: { "files.read": {
    source: plan, recognitionRequirements: [],
    condition: {
      validate: (value: unknown): value is { readonly ownerId: string } => typeof value === "object" && value !== null && "ownerId" in value,
      test: async (_context: Context, resource: { readonly ownerId: string }) => resource.ownerId === "u1" ? { status: "pass" as const } : { status: "deny" as const },
    },
  } },
});
const resourceRequest = resourceAuthorizer.forContext({ userId: "u1", tenantId: "t1" });
resourceRequest.can("files.read", { ownerId: "u1" });
resourceRequest.decide("files.read", { ownerId: "u1" });
// @ts-expect-error a resource-required action cannot omit its resource
resourceRequest.can("files.read");
// @ts-expect-error a global action rejects excess resource arguments
request.decide("files.write", { ownerId: "u1" });
// @ts-expect-error decide also requires the typed resource
resourceRequest.decide("files.read");
const explicitClear: ActionDefinition<Context, "low"> = {
  source: plan, recognitionRequirements: [], condition: null,
};
const importedCondition: ResourceCondition<Context, { id: string }> = {
  validate: (value): value is { id: string } => typeof value === "object" && value !== null && "id" in value,
  test: (_context, _resource) => ({ status: "pass" }),
};
// Resource-bearing public declarations cannot clear their condition.
// @ts-expect-error resource-bearing declarations require a condition
const resourceWithoutCondition: ActionDefinition<Context, "low", { id: string }> = { source: plan, recognitionRequirements: [] };
// @ts-expect-error resource-bearing declarations cannot use null as an escape hatch
const clearedResource: ActionDefinition<Context, "low", { id: string }> = { source: plan, recognitionRequirements: [], condition: null };
const optionalResourceCondition: ResourceCondition<Context, { id: string }> | null = Math.random() ? importedCondition : null;
// @ts-expect-error a condition that may be cleared cannot define a statically resource-bearing action
const conditionalResourceAction: ActionDefinition<Context, "low", { id: string }> = { source: plan, recognitionRequirements: [], condition: optionalResourceCondition };
const mismatchedCondition = {
  validate: importedCondition.validate,
  test: (_context: Context, _resource: { owner: string }) => ({ status: "pass" as const }),
};
// @ts-expect-error the resource callback must accept every shape the predicate validates
createAuthorizer({ policy: riskPolicy, bindContext: (context: Context) => ({ subjectId: context.userId, partitionKey: context.tenantId, scope: {} }), actions: { read: { source: plan, recognitionRequirements: [], condition: mismatchedCondition } } });
const narrowGuard: Guard<Context & { admin: true }> = () => ({ status: "pass" });
// @ts-expect-error guards cannot require a narrower verified context
createAuthorizer({ policy: riskPolicy, bindContext: (context: Context) => ({ subjectId: context.userId, partitionKey: context.tenantId, scope: {} }), actions: { read: { source: plan, recognitionRequirements: [], guards: [narrowGuard] } } });
const narrowCondition: ResourceCondition<Context & { admin: true }, { id: string }> = {
  validate: importedCondition.validate, test: () => ({ status: "pass" }),
};
// @ts-expect-error conditions cannot require a narrower verified context
createAuthorizer({ policy: riskPolicy, bindContext: (context: Context) => ({ subjectId: context.userId, partitionKey: context.tenantId, scope: {} }), actions: { read: { source: plan, recognitionRequirements: [], condition: narrowCondition } } });
const mixed = createAuthorizer({ policy: riskPolicy, bindContext: (context: Context) => ({ subjectId: context.userId, partitionKey: context.tenantId, scope: {} }), actions: {
  read: { source: plan, recognitionRequirements: [], condition: importedCondition }, global: explicitClear,
} }).forContext({ userId: "u1", tenantId: "t1" });
mixed.can("read", { id: "r1" });
mixed.decide("global");
const mixedKey = "" as "read" | "global";
// @ts-expect-error a union key cannot borrow the resource-free tuple
mixed.can(mixedKey);
// @ts-expect-error an uncorrelated union key and resource is not a safe tuple
mixed.decide(mixedKey, { id: "r1" });
const correlated: ["read", { id: string }] | ["global"] = Math.random() > 0.5 ? ["read", { id: "r1" }] : ["global"];
mixed.decide(...correlated);
const externalDefinitions = createAuthorizer({ policy: riskPolicy, bindContext: (context: Context) => ({ subjectId: context.userId, partitionKey: context.tenantId, scope: {} }), actions: {
  imported: importedAction, annotated: annotatedAction,
} }).forContext({ userId: "u1", tenantId: "t1" });
externalDefinitions.can("imported", { ownerId: "u1" });
externalDefinitions.decide("annotated", { ownerId: "u1" });
// @ts-expect-error imported definitions still require their validated resource
externalDefinitions.can("imported");
// @ts-expect-error annotated definitions must not erase a possible resource requirement
externalDefinitions.decide("annotated");
void authorizer;
