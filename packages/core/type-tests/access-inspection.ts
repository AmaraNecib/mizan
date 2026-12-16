import { defineStates, inspectAccess } from "../src/access-inspection.js";
import type { AccessInspectionAdapter, AccessInspectionResult } from "../src/access-inspection.js";

type Equal<Left, Right> = (<T>() => T extends Left ? 1 : 2) extends (<T>() => T extends Right ? 1 : 2) ? true : false;
type Assert<Value extends true> = Value;
type Row<Result> = Result extends Promise<infer Outcome>
  ? Outcome extends { readonly status: "ok"; readonly report: infer Report }
    ? Report extends { readonly roleAssignments: readonly (infer Assignment)[] } ? Assignment : never
    : never
  : never;
type RowRoleName<Result> = Row<Result> extends { readonly roleName: infer Name } ? Name : never;

const states = defineStates("ACTIVE");
const codeAdapter = {
  organizationField: "organizationId",
  actionCatalog: ["read", "write"],
  roleDefinitions: { kind: "code", definitions: [{ name: "reader", actions: [{ action: "read" }] }, { name: "writer", actions: [{ action: "write", scope: { kind: "global" } }] }] },
  states,
  read: async () => ({ status: "ok" as const, assignments: [], directEntries: [] }),
} as const satisfies AccessInspectionAdapter<"read" | "write", "organizationId", typeof states>;

const codeResult = inspectAccess(codeAdapter, { principalId: "p", organizationId: "o" });
type CodeNames = Assert<Equal<RowRoleName<typeof codeResult>, "reader" | "writer">>;
type CodeActions = Assert<Equal<Row<typeof codeResult>["actions"][number]["action"], "read" | "write">>;
type CodeStatus = Assert<Equal<Row<typeof codeResult>["assignmentStatus"], "active">>;
const validRole: Row<typeof codeResult>["roleName"] = "reader";
// @ts-expect-error typo is not a defined code-owned role
const invalidRole: Row<typeof codeResult>["roleName"] = "readre";

const storedAdapter = { ...codeAdapter, roleDefinitions: { kind: "stored" as const } };
const storedResult = inspectAccess(storedAdapter, { principalId: "p", organizationId: "o" });
type StoredNames = Assert<Equal<RowRoleName<typeof storedResult>, string>>;

const emptyAdapter = { ...codeAdapter, roleDefinitions: { kind: "code" as const, definitions: [] as const } };
const emptyResult = inspectAccess(emptyAdapter, { principalId: "p", organizationId: "o" });
type EmptyNames = Assert<Equal<RowRoleName<typeof emptyResult>, never>>;

const widenedAuthority: AccessInspectionAdapter<string, "organizationId", typeof states>["roleDefinitions"] = codeAdapter.roleDefinitions;
const widenedAdapter = { ...codeAdapter, actionCatalog: ["read", "write"] as string[], roleDefinitions: widenedAuthority };
const widenedResult = inspectAccess(widenedAdapter, { principalId: "p", organizationId: "o" });
type WidenedNames = Assert<Equal<RowRoleName<typeof widenedResult>, string>>;

function inspectMixed(roleDefinitions: typeof codeAdapter.roleDefinitions | { readonly kind: "stored" }) {
  return inspectAccess({ ...codeAdapter, roleDefinitions }, { principalId: "p", organizationId: "o" });
}
type MixedNames = Assert<Equal<RowRoleName<ReturnType<typeof inspectMixed>>, string>>;

type LegacyReport = AccessInspectionResult<"read">;
type LegacyNames = Assert<Equal<Extract<LegacyReport, { status: "ok" }> extends { report: infer Report } ? Report extends { roleAssignments: readonly (infer Assignment)[] } ? Assignment extends { roleName: infer Name } ? Name : never : never : never, string>>;
type TypeChecks = [CodeNames, CodeActions, CodeStatus, StoredNames, EmptyNames, WidenedNames, MixedNames, LegacyNames];
const typeChecks: TypeChecks = [true, true, true, true, true, true, true, true];
void [validRole, invalidRole, typeChecks];
