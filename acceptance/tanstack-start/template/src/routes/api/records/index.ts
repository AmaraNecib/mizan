import { createFileRoute } from "@tanstack/react-router";
import { HttpFault, listRecords } from "../../../server/records";

function failure(error: unknown) {
  const status = error instanceof HttpFault ? error.status : 503;
  const message = error instanceof HttpFault ? error.message : "Project service unavailable.";
  return Response.json({ error: message }, { status, headers: { "Cache-Control": "private, no-store" } });
}

export const Route = createFileRoute("/api/records/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          return Response.json(await listRecords(request), { headers: { "Cache-Control": "private, no-store" } });
        } catch (error) {
          return failure(error);
        }
      },
    },
  },
});
