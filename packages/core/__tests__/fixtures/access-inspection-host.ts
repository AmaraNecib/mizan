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
  if (hasOwnBroadSelector) {
    if (!input.session.permissions.includes("access:inspect:all")) {
      return { status: 403 as const, body: JSON.stringify({ error: "forbidden" }) };
    }
    const query = {
      principalId: input.targetPrincipalId,
      organizationScope: "all-organizations" as const,
    } as AccessInspectionQuery<"orgId", SupportsAllOrganizations>;
    const result = await inspectAccess(input.adapter, query);
    return { status: 200 as const, body: JSON.stringify(result) };
  }

  const orgIdDescriptor = Object.getOwnPropertyDescriptor(input, "orgId");
  if (!orgIdDescriptor || !("value" in orgIdDescriptor) || !orgIdDescriptor.enumerable ||
    typeof orgIdDescriptor.value !== "string" || orgIdDescriptor.value.length === 0) {
    return { status: 400 as const, body: JSON.stringify({ error: "invalid request" }) };
  }
  const orgId = orgIdDescriptor.value;
  if (!input.session.permissions.includes("access:inspect") || !input.session.organizationIds.includes(orgId)) {
    return { status: 403 as const, body: JSON.stringify({ error: "forbidden" }) };
  }
  const result = await inspectAccess(input.adapter, { principalId: input.targetPrincipalId, orgId });
  return { status: 200 as const, body: JSON.stringify(result) };
}
