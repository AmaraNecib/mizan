import { evaluate, toPublic } from "@mizan/core";
import { expandRoles } from "@mizan/core/normalization";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Packed core consumer failed: ${message}`);
}

export async function run(): Promise<void> {
  const normalized = expandRoles(
    [{ name: "reader", permissions: [{ permission: "records:read", effect: "grant" }] }],
    [{ roleName: "reader" }],
  );
  assert(normalized.facts.length === 1, "normalization subpath emits the assigned permission");
  assert(normalized.facts[0]?.permission === "records:read", "colon key remains exact through normalization");

  const base = {
    action: "records:read",
    at: 1_000,
    snapshot: { knownActions: ["records:read"], facts: normalized.facts },
  } as const;
  const allowed = evaluate(base);
  assert(allowed.outcome === "allow", "known direct grant allows");
  assert(allowed.code === "granted", "known grant reports its decision code");

  const denied = evaluate({
    ...base,
    snapshot: {
      ...base.snapshot,
      facts: [...base.snapshot.facts, { permission: "records:read", effect: "deny" as const }],
    },
  });
  assert(denied.outcome === "deny" && denied.code === "explicit-deny", "matching denial overrides a grant");

  const unknown = evaluate({
    ...base,
    action: "records:archive",
    snapshot: { knownActions: [], facts: [{ permission: "*", effect: "grant" }] },
  });
  assert(unknown.outcome === "deny" && unknown.code === "unknown-action", "unknown wildcard-covered key denies by default");

  const publicDecision = toPublic(allowed);
  assert(publicDecision.allowed, "public projection exposes the allowed boolean");
  assert(Object.keys(publicDecision).length === 1, "public projection exposes no internal decision fields");
}
