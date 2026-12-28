import { createFileRoute } from "@tanstack/react-router";
import { HttpFault, updateRecord } from "../../../server/records";

export const Route = createFileRoute("/api/records/$recordId")({
  server: {
    handlers: {
      PATCH: async ({ request, params }) => {
        try {
          const body: unknown = await request.json().catch((error: unknown) => {
            if (error instanceof SyntaxError) throw new HttpFault(400, "Invalid project update.");
            throw error;
          });
          if (typeof body !== "object" || body === null || Array.isArray(body)) {
            throw new HttpFault(400, "Invalid project update.");
          }
          const input = body as { value?: unknown; version?: unknown };
          if (typeof input.value !== "string" || typeof input.version !== "number") {
            throw new HttpFault(400, "Invalid project update.");
          }
          const result = await updateRecord(request, {
            id: params.recordId,
            value: input.value,
            version: input.version,
          });
          return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
        } catch (error) {
          const status = error instanceof HttpFault ? error.status : 503;
          const message = error instanceof HttpFault ? error.message : "Project service unavailable.";
          return Response.json({ error: message }, { status, headers: { "Cache-Control": "private, no-store" } });
        }
      },
    },
  },
});
