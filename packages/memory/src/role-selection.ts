import type { RoleAssignment, RoleDefinition } from "@mizan/core/normalization";

export function selectAssignedRoleDefinitions(
  definitions: ReadonlyMap<string, RoleDefinition>,
  assignments: readonly Pick<RoleAssignment, "roleName">[],
): RoleDefinition[] {
  const selectedNames = new Set<string>();
  const selected: RoleDefinition[] = [];
  for (const assignment of assignments) {
    if (selectedNames.has(assignment.roleName)) continue;
    selectedNames.add(assignment.roleName);
    const definition = definitions.get(assignment.roleName);
    if (definition !== undefined) selected.push(definition);
  }
  return selected;
}
