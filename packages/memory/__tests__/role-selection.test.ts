import { describe, expect, it } from "bun:test";
import { expandRoles, type RoleAssignment, type RoleDefinition } from "@mizan/core/normalization";
import { selectAssignedRoleDefinitions } from "../src/role-selection.js";

describe("selectAssignedRoleDefinitions", () => {
  it("selects each assigned definition once and preserves duplicate assignments", () => {
    const reader: RoleDefinition = {
      name: "reader",
      permissions: [{ permission: "records:read", effect: "grant" }],
    };
    const unused: RoleDefinition = {
      name: "unused",
      permissions: [{ permission: "records:delete", effect: "grant" }],
    };
    const definitions = new Map([[reader.name, reader], [unused.name, unused]]);
    const assignments: RoleAssignment[] = [{ roleName: "reader" }, { roleName: "reader" }];

    const selected = selectAssignedRoleDefinitions(definitions, assignments);

    expect(selected.map(({ name }) => name)).toEqual(["reader"]);
    expect(expandRoles(selected, assignments).facts).toEqual([
      { permission: "records:read", effect: "grant" },
      { permission: "records:read", effect: "grant" },
    ]);
  });
});
