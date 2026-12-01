import { accept, type ActionDefinition, type ResourceCondition, type Source } from "@mizan/compose";

export type VerifiedContext = { readonly userId: string; readonly tenantId: string };
export type FileResource = { readonly ownerId: string };
const source: Source<VerifiedContext> = { contribution: "permissions", recognitionDomains: [], resolve: () => ({ status: "miss" }) };
export const importedCondition: ResourceCondition<VerifiedContext, FileResource> = {
  validate: (value): value is FileResource => typeof value === "object" && value !== null && "ownerId" in value && typeof value.ownerId === "string",
  test: (context, resource) => resource.ownerId === context.userId ? { status: "pass" } : { status: "deny" },
};
export const importedAction = {
  source: accept(source, { consistency: "current", maxAgeMs: 0 }), recognitionRequirements: [], condition: importedCondition,
} satisfies ActionDefinition<VerifiedContext, "low", FileResource>;
export const annotatedAction: ActionDefinition<VerifiedContext, "low", FileResource> = importedAction;
