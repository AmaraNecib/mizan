import { createFileRoute } from "@tanstack/react-router";
import { HttpFault, listPolicyAudit, mutatePolicy } from "../../../server/records";

function failure(error: unknown) {
  const status = error instanceof HttpFault ? error.status : 503;
  const message = error instanceof HttpFault ? error.message : "Project service unavailable.";
  return Response.json({ error: message }, { status, headers: { "Cache-Control": "private, no-store" } });
}

export const Route = createFileRoute("/api/policy/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          return Response.json(await listPolicyAudit(request), { headers: { "Cache-Control": "private, no-store" } });
        } catch (error) {
          return failure(error);
        }
      },
      POST: async ({ request }) => {
        try {
          const body: unknown = await request.json().catch((error: unknown) => {
            if (error instanceof SyntaxError) throw new HttpFault(400, "Invalid policy command.");
            throw error;
          });
          if (typeof body !== "object" || body === null || Array.isArray(body)) throw new HttpFault(400, "Invalid policy command.");
          const input = body as { subjectId?: unknown; permission?: unknown; operation?: unknown };
          if (typeof input.subjectId !== "string" || typeof input.permission !== "string" || typeof input.operation !== "string") throw new HttpFault(400, "Invalid policy command.");
          const result = await mutatePolicy(request, { subjectId: input.subjectId, permission: input.permission, operation: input.operation as "grant" | "deny" | "revoke" });
          return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
        } catch (error) {
          return failure(error);
        }
      },
    },
  },
});
