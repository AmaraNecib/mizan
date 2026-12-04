import type { Acceptance, EvidencePlan, SourceQuery } from "@mizan/compose";
import type { AuthorizationSnapshot } from "@mizan/core";

export function structuralEvidencePlan(
  contribution: string,
  recognitionDomains: readonly string[],
  requirements: Acceptance,
  snapshotFor: (query: SourceQuery<unknown>) => AuthorizationSnapshot,
  dataAsOf = 100,
): EvidencePlan<unknown> {
  return {
    contributions: [contribution],
    recognitionDomains: [...recognitionDomains],
    resolve: query => ({
      status: "complete",
      selected: [{
        evidence: {
          status: "complete",
          binding: {
            subjectId: query.subjectId,
            partitionKey: query.partitionKey,
            action: query.action,
            scope: query.scope,
          },
          contribution,
          recognitionDomains: [...recognitionDomains],
          snapshot: snapshotFor(query),
          assurance: { consistency: "current", dataAsOf },
        },
        requirements,
      }],
    }),
  };
}
