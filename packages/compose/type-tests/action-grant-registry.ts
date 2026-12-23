import { accept, createAuthorizer, forAction, type ResourceCondition, type Source } from "@mizan/compose";
import type {
  ActionGrantConfirmation,
  ActionGrantConfirmationBinding,
  ActionGrantObservation,
  ActionGrantQuery,
  GrantActionDefinition,
  RouteDefinition,
} from "@mizan/compose";

type Context = { readonly userId: string; readonly tenantId: string };
type File = { readonly id: string; readonly ownerId: string };
type Folder = { readonly id: string; readonly folderKind: "folder" };
type ResourceSupertype = { readonly id: string };
type Validator<Resource> = (value: unknown) => value is Resource;
const isFile: Validator<File> = (value): value is File => typeof value === "object" && value !== null && "ownerId" in value;
const isFolder: Validator<Folder> = (value): value is Folder => typeof value === "object" && value !== null && "folderKind" in value;
const source: Source<Context> = {
  contribution: "permissions", recognitionDomains: [], resolve: () => ({ status: "miss" }),
};
const plan = accept(source, { consistency: "current", maxAgeMs: 0 });
function confirmCurrent<C, A extends string, R>(binding: ActionGrantConfirmationBinding<C, A, R>): ActionGrantConfirmation {
  void binding;
  return { status: "confirmed" };
}
const policies = forAction<Context>();
const editRule = policies.action("files.edit", isFile).observe(({ action, context, resource }) => {
  const exact: "files.edit" = action;
  const subject: string = context.userId;
  const owner: string = resource.ownerId;
  return exact === "files.edit" && subject === owner
    ? { status: "match", confirmCurrent }
    : { status: "no-match", confirmCurrent };
});
const deleteRule = policies.action("folders.delete", isFolder).observe(({ resource }) =>
  resource.folderKind === "folder"
    ? { status: "match", confirmCurrent }
    : { status: "no-match", confirmCurrent },
);
const widerRule = policies.action("files.read", isFile).observe((query: ActionGrantQuery<Context, "files.read", ResourceSupertype>) =>
  query.resource.id.length > 0
    ? { status: "match", confirmCurrent }
    : { status: "no-match", confirmCurrent },
);
const unavailableObservation: ActionGrantObservation = {
  status: "grant-unavailable", code: "owner-read-offline", confirmCurrent,
};
void [widerRule, unavailableObservation];
const standaloneGuard = () => ({ status: "pass" as const });
createAuthorizer({
  policy: { riskLevels: ["low"] },
  bindContext: (context: Context) => ({ subjectId: context.userId, partitionKey: context.tenantId, scope: {} }),
  actions: {
    // @ts-expect-error nonempty guard lists are incompatible with the one-round grant contract
    "files.edit": { source: plan, recognitionRequirements: [], grant: editRule, guards: [standaloneGuard] },
  },
});

const registry = createAuthorizer({
  policy: { riskLevels: ["low"] },
  bindContext: (context: Context) => ({ subjectId: context.userId, partitionKey: context.tenantId, scope: {} }),
  actions: {
    "files.edit": { source: plan, recognitionRequirements: [], grant: editRule },
    "folders.delete": { source: plan, recognitionRequirements: [], grant: deleteRule },
  },
});
const request = registry.forContext({ userId: "u1", tenantId: "t1" });
const annotatedGrant: GrantActionDefinition<Context, "low", "files.edit", File> = {
  source: plan, recognitionRequirements: [], grant: editRule,
};
// @ts-expect-error a grant definition is not a route definition
const annotatedRoute: RouteDefinition<Context, "low"> = annotatedGrant;
void annotatedRoute;
createAuthorizer<Context, readonly ["low"], {}>({
  policy: { riskLevels: ["low"] }, bindContext: (context) => ({ subjectId: context.userId, partitionKey: context.tenantId, scope: {} }),
  actions: {},
  routes: {
    // @ts-expect-error an explicitly typed registry also rejects route grants
    "files.edit": { source: plan, recognitionRequirements: [], grant: editRule },
  },
});
interface ExplicitRoutes {
  readonly "files.*": RouteDefinition<Context, "low">;
}
const explicitRoutes: ExplicitRoutes = {
  "files.*": { source: plan, recognitionRequirements: [] },
};
createAuthorizer<Context, readonly ["low"], {}, ExplicitRoutes>({
  policy: { riskLevels: ["low"] }, bindContext: (context) => ({ subjectId: context.userId, partitionKey: context.tenantId, scope: {} }),
  actions: {},
  routes: explicitRoutes,
});
createAuthorizer({
  policy: { riskLevels: ["low"] }, bindContext: (context: Context) => ({ subjectId: context.userId, partitionKey: context.tenantId, scope: {} }),
  actions: {},
  routes: explicitRoutes,
});
const importedRegistry = createAuthorizer({
  policy: { riskLevels: ["low"] },
  bindContext: (context: Context) => ({ subjectId: context.userId, partitionKey: context.tenantId, scope: {} }),
  actions: { "files.edit": annotatedGrant },
});
void importedRegistry;
request.can("files.edit", { id: "f1", ownerId: "u1" });
request.can("folders.delete", { id: "d1", folderKind: "folder" });
const correlated: ["files.edit", File] | ["folders.delete", Folder] = Math.random() > 0.5
  ? ["files.edit", { id: "f1", ownerId: "u1" }]
  : ["folders.delete", { id: "d1", folderKind: "folder" }];
request.decide(...correlated);

// @ts-expect-error grant callback cannot require a Folder-only resource property
policies.action("files.edit", isFile).observe((query: ActionGrantQuery<Context, "files.edit", Folder>) => ({ status: "match", confirmCurrent }));
// @ts-expect-error grant callback cannot require fields absent from the bound context
policies.action("files.edit", isFile).observe((query: ActionGrantQuery<{ readonly accountId: string }, "files.edit", File>) => ({ status: "match", confirmCurrent }));
// @ts-expect-error grant callback must use the action bound by the exact-action builder
policies.action("files.edit", isFile).observe((query: ActionGrantQuery<Context, "files.delete", File>) => ({ status: "match", confirmCurrent }));
const broadAction: string = "files.edit";
// @ts-expect-error broad keys are not exact actions
policies.action(broadAction, isFile);
// @ts-expect-error wildcard routes cannot be used as exact actions
policies.action("files.*", isFile);
// @ts-expect-error embedded wildcard patterns are not exact actions
policies.action("files.admin*", isFile);
// @ts-expect-error malformed dotted actions are not exact actions
policies.action("files..edit", isFile);
const actionUnion: "files.edit" | "files.read" = Math.random() > 0.5 ? "files.edit" : "files.read";
// @ts-expect-error one builder cannot bind multiple action keys
policies.action(actionUnion, isFile);
createAuthorizer({
  policy: { riskLevels: ["low"] }, bindContext: (context: Context) => ({ subjectId: context.userId, partitionKey: context.tenantId, scope: {} }),
  actions: {
    // @ts-expect-error builder key must equal the public registry key
    "files.delete": { source: plan, recognitionRequirements: [], grant: editRule },
  },
});
// @ts-expect-error exact action calls reject namespace patterns
request.can("files.*", { id: "f1", ownerId: "u1" });
createAuthorizer({
  policy: { riskLevels: ["low"] }, bindContext: (context: Context) => ({ subjectId: context.userId, partitionKey: context.tenantId, scope: {} }),
  actions: {},
  routes: {
    // @ts-expect-error wildcard registry key cannot match the exact grant action
    "files.*": { source: plan, recognitionRequirements: [], grant: editRule },
  },
});
createAuthorizer({
  policy: { riskLevels: ["low"] }, bindContext: (context: Context) => ({ subjectId: context.userId, partitionKey: context.tenantId, scope: {} }),
  actions: {},
  routes: {
    // @ts-expect-error a matching grant key belongs in actions, not routes
    "files.edit": { source: plan, recognitionRequirements: [], grant: editRule },
  },
});
// @ts-expect-error key/resource call tuples stay correlated
request.can("files.edit", { id: "d1", folderKind: "folder" });
// @ts-expect-error call-site action cannot widen to a union key
request.can(Math.random() > 0.5 ? "files.edit" : "folders.delete", { id: "f1", ownerId: "u1" });

const restriction: ResourceCondition<Context, File> = {
  validate: isFile,
  test: (context, resource) => context.userId === resource.ownerId ? { status: "pass" } : { status: "deny" },
};
createAuthorizer({
  policy: { riskLevels: ["low"] }, bindContext: (context: Context) => ({ subjectId: context.userId, partitionKey: context.tenantId, scope: {} }),
  actions: {
    // @ts-expect-error a grant rule carries the shared restriction in its single observation
    "files.edit": { source: plan, recognitionRequirements: [], grant: editRule, condition: restriction },
  },
});
void [request, restriction];
