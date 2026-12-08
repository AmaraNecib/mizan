import { inspectAccess, type AccessInspectionAdapter, type AccessInspectionQuery, type AssignmentStates } from "../../src/access-inspection.js";

interface HostSession {
  readonly principalId: string;
  readonly permissions: readonly string[];
  readonly organizationIds: readonly string[];
}

type InspectionRequest<Action extends string, States extends AssignmentStates, SupportsAllOrganizations extends boolean = false> = {
  /** Trusted session populated by the host's authentication middleware, or absent for unauthenticated requests. */
  readonly session: HostSession | undefined;
  readonly adapter: AccessInspectionAdapter<Action, "orgId", States, SupportsAllOrganizations>;
  readonly targetPrincipalId: string;
} & (SupportsAllOrganizations extends true
  ? { readonly orgId: string } | { readonly organizationScope: "all-organizations" }
  : { readonly orgId: string });

/** Example host endpoint: authorize report access before reading or serializing target records. */
export async function handleInspectionRequest<
  Action extends string,
  States extends AssignmentStates,
  const SupportsAllOrganizations extends boolean = false,
>(input: InspectionRequest<Action, States, SupportsAllOrganizations>) {
  if (!input.session) return { status: 401 as const, body: JSON.stringify({ error: "unauthenticated" }) };
  const hasOwnBroadSelector = Object.hasOwn(input, "organizationScope");
  if (hasOwnBroadSelector) {
    const selector = Object.getOwnPropertyDescriptor(input, "organizationScope");
    if (!selector || !("value" in selector) || !selector.enumerable ||
      selector.value !== "all-organizations" || Object.hasOwn(input, "orgId")) {
      return { status: 400 as const, body: JSON.stringify({ error: "invalid request" }) };
    }
  }
  const allOrganizations = hasOwnBroadSelector;
  if (allOrganizations) {
    if (!input.session.permissions.includes("access:inspect:all")) {
      return { status: 403 as const, body: JSON.stringify({ error: "forbidden" }) };
    }
  } else if (!input.session.permissions.includes("access:inspect") || !input.session.organizationIds.includes(input.orgId)) {
    return { status: 403 as const, body: JSON.stringify({ error: "forbidden" }) };
  }
  const query = (allOrganizations
    ? { principalId: input.targetPrincipalId, organizationScope: "all-organizations" as const }
    : { principalId: input.targetPrincipalId, orgId: input.orgId }) as AccessInspectionQuery<"orgId", SupportsAllOrganizations>;
  const result = await inspectAccess(input.adapter, query);
  return { status: 200 as const, body: JSON.stringify(result) };
}
