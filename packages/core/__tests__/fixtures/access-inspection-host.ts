import { inspectAccess, type AccessInspectionAdapter, type AssignmentStates } from "../../src/access-inspection.js";

interface HostSession {
  readonly principalId: string;
  readonly permissions: readonly string[];
  readonly organizationIds: readonly string[];
}

type InspectionRequest<Action extends string, States extends AssignmentStates> = {
  /** Trusted session populated by the host's authentication middleware, or absent for unauthenticated requests. */
  readonly session: HostSession | undefined;
  readonly adapter: AccessInspectionAdapter<Action, "orgId", States>;
  readonly targetPrincipalId: string;
  readonly orgId: string;
};

/** Example host endpoint: authorize report access before reading or serializing target records. */
export async function handleInspectionRequest<Action extends string, States extends AssignmentStates>(input: InspectionRequest<Action, States>) {
  if (!input.session) return { status: 401 as const, body: JSON.stringify({ error: "unauthenticated" }) };
  if (!input.session.permissions.includes("access:inspect") || !input.session.organizationIds.includes(input.orgId)) {
    return { status: 403 as const, body: JSON.stringify({ error: "forbidden" }) };
  }
  const result = await inspectAccess(input.adapter, { principalId: input.targetPrincipalId, orgId: input.orgId });
  return { status: 200 as const, body: JSON.stringify(result) };
}
