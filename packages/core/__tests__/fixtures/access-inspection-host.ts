import { inspectAccess, type AccessInspectionAdapter } from "../../src/access-inspection.js";

type HostInspection<Action extends string> = {
  readonly mayInspect: boolean;
  readonly adapter: AccessInspectionAdapter<Action, "orgId">;
  readonly principalId: string;
  readonly orgId: string;
};

/** Example application boundary: report access is authorized independently of target access. */
export async function inspectAsHostAdmin<Action extends string>(input: HostInspection<Action>) {
  if (!input.mayInspect) return { status: 403 as const };
  return {
    status: 200 as const,
    body: await inspectAccess(input.adapter, { principalId: input.principalId, orgId: input.orgId }),
  };
}
