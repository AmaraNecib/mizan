import { createFileRoute } from "@tanstack/react-router";
import { localAuthDiagnostic, requestServices } from "../../../server/runtime";

async function handleAuth(request: Request) {
  localAuthDiagnostic("auth_handler_enter");
  try {
    const response = await requestServices().auth.handler(request);
    localAuthDiagnostic("auth_handler_response", undefined, response.status);
    return response;
  } catch (error) {
    localAuthDiagnostic("auth_handler_throw", error);
    throw error;
  }
}

export const Route = createFileRoute("/api/auth/$")({
  server: {
    handlers: {
      GET: ({ request }) => handleAuth(request),
      POST: ({ request }) => handleAuth(request),
    },
  },
});
