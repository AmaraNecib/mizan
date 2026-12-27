type CoreExports = typeof import("@mizan/core");

// @ts-expect-error The pre-release factory is not part of the new API.
type RemovedFactory = CoreExports["createMizan"];
// @ts-expect-error The old mutable execution handle is not exported.
type RemovedHandle = CoreExports["Mizan"];
// @ts-expect-error Principal-bound execution uses createAuthorizer now.
type RemovedPrincipalEvaluator = CoreExports["PrincipalEvaluator"];
// @ts-expect-error The standalone legacy convenience function is removed.
type RemovedCan = CoreExports["can"];
// @ts-expect-error The standalone legacy decision function is removed.
type RemovedDecide = CoreExports["decide"];
// @ts-expect-error The old matcher is not a supported public export.
type RemovedMatcher = CoreExports["matchesPermission"];

void (0 as unknown as RemovedFactory | RemovedHandle | RemovedPrincipalEvaluator | RemovedCan | RemovedDecide | RemovedMatcher);
