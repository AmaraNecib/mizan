import { evaluate } from "@mizan/core";
import {
  accept,
  all,
  createAuthorizer,
  fallback,
  type Source,
  type SourceOutcome,
  type SourceQuery,
} from "@mizan/compose";

type Context = { readonly userId: string; readonly tenantId: string };
const requirements = { consistency: "current", maxAgeMs: 500 } as const;
let now = 1_000;
const storedBinding = {
  subjectId: "user-7", partitionKey: "tenant-blue", scope: { tenant: "blue" },
} as const;

function complete(
  query: SourceQuery<Context>, contribution: string,
  facts: readonly { permission: string; effect: "grant" | "deny" }[],
  knownActions: readonly string[] = ["files.read"],
  dataAsOf = now,
  revision = "catalog-r17",
): Extract<SourceOutcome, { status: "complete" }> {
  return {
    status: "complete",
    // Return the stored binding. Do not rewrite cache metadata from the live query.
    binding: { ...storedBinding, action: query.action },
    contribution,
    recognitionDomains: ["catalog"],
    snapshot: { facts, knownActions },
    assurance: { consistency: "current", dataAsOf, revision },
  };
}
function localSource(
  contribution: string,
  resolve: Source<Context>["resolve"],
): Source<Context> {
  return { contribution, recognitionDomains: ["catalog"], resolve };
}

const cached = accept(localSource("permissions", () => {
  console.log("cache: miss (no stored answer)");
  return { status: "miss" };
}), requirements);
const authoritative = accept(localSource("permissions", (query) => {
  console.log("authority: complete grant from", storedBinding.partitionKey);
  return complete(query, "permissions", [{ permission: query.action, effect: "grant" }], [query.action], 1_000, "catalog-r17");
}), requirements);
const readPlan = fallback([cached, authoritative]);
const denySource = accept(localSource("denials", (query) => {
  console.log("denial source: current delete restriction");
  return complete(query, "denials", [{ permission: "files.delete", effect: "deny" }], [], now, "denials-r4");
}), requirements);
const protectedPlan = all({ permissions: authoritative, denials: denySource });

const authorizer = createAuthorizer({
  policy: { riskLevels: ["low", "high"] },
  bindContext: (context: Context) => ({
    subjectId: context.userId,
    partitionKey: context.tenantId,
    scope: { tenant: context.tenantId === "tenant-blue" ? "blue" : "other" },
  }),
  actions: {
    "files.read": { source: readPlan, recognitionRequirements: ["catalog"] },
    "files.delete": { source: protectedPlan, recognitionRequirements: ["catalog"] },
  },
  clock: () => now,
});
const request = authorizer.forContext({ userId: "user-7", tenantId: "tenant-blue" });

console.log("miss falls through:", await request.decide("files.read"));

const emptyCache = accept(localSource("permissions", (query) => {
  console.log("cache: complete-empty at", storedBinding.partitionKey);
  return complete(query, "permissions", [], [], now, "cache-r18");
}), requirements);
const emptyStops = fallback([emptyCache, authoritative]);
const emptyAuthorizer = createAuthorizer({
  policy: { riskLevels: ["low"] },
  bindContext: (context: Context) => ({
    subjectId: context.userId, partitionKey: context.tenantId, scope: { tenant: "blue" },
  }),
  actions: { "files.read": { source: emptyStops, recognitionRequirements: ["catalog"] } },
  clock: () => now,
});
console.log("complete-empty stops fallback:", await emptyAuthorizer.forContext({ userId: "user-7", tenantId: "tenant-blue" }).decide("files.read"));

console.log("required grant + denial contributors:", await request.decide("files.delete"));
const selected = await protectedPlan.resolve({
  ...storedBinding, action: "files.read", context: { userId: "user-7", tenantId: "tenant-blue" }, startedAt: now,
});
if (selected.status === "complete") {
  console.log("retained receipt metadata:", selected.selected.map(({ evidence, requirements: acceptance }) => ({
    contribution: evidence.contribution,
    binding: evidence.binding,
    revision: evidence.assurance.revision,
    consistency: evidence.assurance.consistency,
    dataAsOf: evidence.assurance.dataAsOf,
    maxAgeMs: acceptance.maxAgeMs,
  })));
}

now += 501;
console.log("receipt beyond maxAgeMs:", await request.decide("files.read"));
console.log("core remains the decision engine:", evaluate({
  action: "files.read", at: now,
  snapshot: { knownActions: ["files.read"], facts: [{ permission: "files.read", effect: "grant" }] },
}));
