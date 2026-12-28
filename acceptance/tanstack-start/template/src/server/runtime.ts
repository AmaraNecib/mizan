import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { schema } from "./schema";
import { permitsLocalSignup } from "./local-signup";

const diagnosticEvents = new Set([
  "auth_handler_enter",
  "auth_handler_response",
  "auth_handler_throw",
  "auth_api_error",
]);
const diagnosticNames = new Set(["Error", "TypeError", "RangeError", "APIError", "BetterAuthError", "DrizzleQueryError"]);
const diagnosticCodes = new Set([
  "INTERNAL_SERVER_ERROR",
  "BAD_REQUEST",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "NOT_FOUND",
  "INVALID_ORIGIN",
  "MISSING_OR_NULL_ORIGIN",
  "INVALID_EMAIL",
  "INVALID_PASSWORD",
  "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL",
  "FAILED_TO_CREATE_USER",
  "FAILED_TO_CREATE_SESSION",
]);

export function localAuthDiagnostic(event: string, error?: unknown, status?: number) {
  if (Reflect.get(env, "MIZAN_LOCAL_DIAGNOSTICS") !== "1" || !diagnosticEvents.has(event)) return;

  const name = error instanceof Error && diagnosticNames.has(error.name) ? error.name : "other";
  let rawCode: unknown;
  if (typeof error === "object" && error !== null) {
    rawCode = Object.getOwnPropertyDescriptor(error, "code")?.value;
    const body = Object.getOwnPropertyDescriptor(error, "body")?.value;
    if (rawCode === undefined && typeof body === "object" && body !== null) {
      rawCode = Object.getOwnPropertyDescriptor(body, "code")?.value;
    }
  }
  const code = typeof rawCode === "string" && diagnosticCodes.has(rawCode) ? rawCode : "none";
  const safeStatus = typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599 ? status : "none";
  console.error("[MIZAN_LOCAL_DIAG]", event, name, code, safeStatus);
}

export function requestServices() {
  const baseURL = env.PUBLIC_BASE_URL;
  const trustedOrigin = env.TRUSTED_ORIGIN;
  const secretValue: unknown = Reflect.get(env, "BETTER_AUTH_SECRET");
  const secret = typeof secretValue === "string" ? secretValue : undefined;
  if (!baseURL || !trustedOrigin || !env.APP_PARTITION_KEY || !secret) {
    throw new Error("Set PUBLIC_BASE_URL, TRUSTED_ORIGIN, and BETTER_AUTH_SECRET for this Worker.");
  }

  const database = drizzle(env.DB, { schema });
  const auth = betterAuth({
    appName: "Mizan Projects",
    baseURL,
    secret,
    trustedOrigins: [trustedOrigin],
    database: drizzleAdapter(database, { provider: "sqlite", schema }),
    emailAndPassword: {
      enabled: true,
      disableSignUp: !permitsLocalSignup(baseURL, trustedOrigin, Reflect.get(env, "MIZAN_LOCAL_SIGNUP")),
    },
    advanced: { useSecureCookies: new URL(baseURL).protocol === "https:" },
    onAPIError: {
      onError: (error) => localAuthDiagnostic("auth_api_error", error),
    },
  });
  return { database, auth, trustedOrigin, partitionId: env.APP_PARTITION_KEY };
}

export function hasTrustedOrigin(request: Request) {
  return request.headers.get("Origin") === env.TRUSTED_ORIGIN;
}

export function requestD1Session() {
  return env.DB.withSession("first-primary");
}
