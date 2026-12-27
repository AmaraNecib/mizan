import { accept, createAuthorizer } from "@mizan/compose";
import { MemoryAdapter } from "@mizan/memory";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Packed memory consumer failed: ${message}`);
}

const memory = new MemoryAdapter({
  partitionKey: "packed-fixture",
  roleDefinitions: [{ name: "reader", permissions: [{ permission: "records:read", effect: "grant" }] }],
  roleAssignments: [{ principalId: "alice", roleName: "reader" }],
  directFacts: [{ principalId: "alice", fact: { permission: "records:read", effect: "deny" } }],
});
const authorization = createAuthorizer({
  policy: { riskLevels: ["low", "high"] },
  bindContext: (context: { readonly principalId: string }) => ({
    subjectId: context.principalId,
    partitionKey: "packed-fixture",
    scope: {},
  }),
  actions: {
    "records:read": {
      source: accept(memory.source, { consistency: "current", maxAgeMs: 5_000 }),
      recognitionRequirements: [],
    },
  },
});

export async function run(): Promise<void> {
  const alice = authorization.forContext({ principalId: "alice" });
  const bob = authorization.forContext({ principalId: "bob" });
  assert((await alice.decide("records:read")).code === "explicit-deny", "direct denial overrides role grant");
  assert((await bob.decide("records:read")).code === "no-applicable-grant", "facts do not cross principal boundaries");
  memory.removeFact("alice", "records:read", "deny");
  assert((await alice.can("records:read")) === true, "role assignment grants after denial removal");
  const unknown = await alice.decideDynamic({ action: "records:unknown" });
  assert(unknown.outcome === "deny" && unknown.code === "unrouted-action", "unrouted action is denied");
}
