# TanStack Start consumer acceptance contract

Acceptance contract for issue #101. Runtime results belong in revision-bound evidence; this contract alone is not proof that any target passed.

## Scope

The maintained example is one React + TanStack Start application using TanStack Query, Better Auth, Drizzle, and Cloudflare Workers+D1. The same HTTP scenarios run against local Worker+D1 and an owner-authorized deployed Worker+D1 environment. Do not create a second Bun+SQLite baseline.

The application is a host consumer. It owns authentication, D1 schema and storage, authorization fact loading, cache lifecycle, grant/revoke administration, resource writes, and audit persistence. Mizan decides authorization from the canonical host facts. Mizan does not own or require an organization schema.

The parent supplied this candidate baseline. It is not a compatibility claim or permission to add packages. The parent owns final dependency checks and all manifest/lockfile changes.

| Package | Candidate version |
| --- | ---: |
| TanStack Start | `1.170.1` |
| TanStack Router | `1.171.0` |
| TanStack Query | `5.108.6` |
| TanStack React Query SSR | `1.167.3` |
| React and React DOM | `19.1.10` |
| Vite | `8.4.1` |
| Vite React plugin | `6.3.1` |
| Cloudflare Vite plugin | `1.72.1` |
| Wrangler | `4.171.0` |
| Drizzle ORM | `0.45.4` |
| Better Auth and Drizzle adapter | `1.7.29` |

The consumer installs packed Mizan artifacts into an external temporary directory. It must not resolve Mizan through workspace links, source aliases, or repository source imports. Retain the materialized consumer and archive hashes for inspection. Keep the template under `acceptance/tanstack-start/template/` so the repository's current workspace patterns do not discover it.

## Trust and isolation rules

1. Better Auth validates a real session cookie on every private HTTP request. The server derives the principal from that verified session. A browser-supplied principal ID is never identity.
2. Each SSR request gets its own auth context, database access object, and TanStack Query client. Private query keys include the verified principal and host partition. Clear private query state on sign-out and identity changes.
3. Query keys and client cache clearing do not authorize requests. Every private handler checks the session, loads the host's canonical authorization facts, and calls Mizan server-side.
4. The server permits a protected operation only when Mizan returns explicit allow. Missing, incomplete, malformed, or unavailable authorization facts deny.
5. HTTP responses expose no raw session, authorization facts, storage rows, or adapter internals.
6. Local fixture setup uses a local-only CLI or seed command. No unauthenticated seed/admin route may exist in the Worker. Deployed fixture provisioning requires a separately authorized protected process.
7. Use a configured public base URL and explicit trusted origins for each target. Do not trust an origin inferred from arbitrary request headers.

## HTTP response contract

| Condition | Required response | Required state result |
| --- | --- | --- |
| No valid session for a private read or write | `401` | No protected state change |
| Verified session and explicit Mizan allow | `2xx` with bounded public data | Only the authorized resource changes |
| Explicit Mizan denial | `403` | Protected resource remains unchanged |
| Stale authorization revision or stale resource version | `409` | Protected resource remains unchanged; caller must refresh and re-authorize |
| Malformed request | `400` | No protected state change |
| Required authorization data unavailable or invalid | `503` or a documented fail-closed `403` | No protected state change |

The application may choose a stable response body shape, but it must not reveal whether another principal's record exists. Keep status distinctions consistent across local and deployed targets.

## Required HTTP scenarios

Run each applicable scenario against the same application contract. Use synthetic accounts and records only.

| ID | Setup and request | Acceptance |
| --- | --- | --- |
| AUTH-01 | Request a private read without a session. | `401`; no private record data appears. |
| AUTH-02 | Request a private write without a session. | `401`; follow-up authorized read shows the record unchanged. |
| AUTH-03 | Sign in through Better Auth with a fixture account, then request its permitted record. | Real session cookie is issued; private read succeeds and returns only public fields. |
| AUTH-04 | Sign out through Better Auth, then replay the prior session. | Sign-out succeeds; replayed session cannot read or write private data. |
| DEC-01 | Principal has a matching grant and no matching denial. Request an allowed write. | Mizan explicit allow; response succeeds; follow-up read shows the expected update. |
| DEC-02 | Principal has both a matching grant and matching explicit denial. Request the same protected write. | Denial takes precedence; response is `403`; follow-up read proves the row did not change. |
| REV-01 | Load an editable page, revoke the principal's permission through the protected management path, then dispatch a retained stale-UI write. | Server rechecks authorization; response is denied or conflicts; row remains unchanged. Client-side cache state cannot preserve access. |
| MGMT-01 | Administrator grants and revokes a permission for a member in the configured partition. | Each command uses an explicit Mizan allow; fact, revision, and audit change atomically. Audit exposes actor, target, operation, resulting revision, and recorded time only. |
| MGMT-02 | Non-administrator attempts a policy command; administrator also targets a principal outside the configured partition. | Non-administrator receives `403`; outsider receives a non-disclosing failure. Neither changes facts, revision, or audit. |
| ISO-02 | Authenticated principal supplies a different partition in browser-controlled input and names a resource in that partition. | Server ignores the partition override; cross-partition read and write disclose or change nothing. |
| ISO-01 | Sign in as principal A and request principal B's record, including attempts to alter principal or partition parameters. | No record data is disclosed and no mutation occurs. Use the documented non-disclosing response. |
| CON-01 | Change authorization revision after Mizan evaluates but before the resource write. | Conditional write affects zero rows and returns `409`; no stale authorization decision commits a mutation. |
| CON-02 | Change resource version after the request read but before its write. | Conditional write affects zero rows and returns `409`; no lost update occurs. |

The HTTP suite must include one allowed write and at least one denied write. A consumer that denies every operation does not pass.

`bun run test:application` runs focused SQL, configuration, materializer, and isolated handler tests. The deterministic interleaving fixture calls the actual PATCH handler and real Mizan evaluator with test-owned SQLite storage. It injects a policy revision or competing resource update at the guarded-write call, requires `409`, and checks the competing state survives; a positive control requires `200`. Its authentication and router registration are stubbed in an isolated subprocess. This proves handler interleaving behavior, not Better Auth, workerd, or deployed D1 concurrency. The external-consumer HTTP runner separately exercises real Better Auth and local workerd.

## Authorization-to-write consistency

Do not describe a separate Mizan check and a later unconditional D1 write as atomic. D1 does not provide an interactive transaction across that application flow.

Use optimistic revision checks:

- Keep a monotonic authorization revision per host-defined partition.
- Every mutation to authorization facts relevant to that partition increments the revision in the same atomic D1 batch as the fact change.
- Load the expected revision and canonical facts, then ask Mizan for the decision. Do not duplicate Mizan grant/denial precedence in SQL.
- Perform the protected resource write as one conditional SQL statement that requires the expected authorization revision and observed resource version. Include the trusted principal and partition predicates required by the host schema.
- Treat zero affected rows as a conflict. Do not replay the write using the old decision.

This guard orders the write against authorization and resource changes. It is not a multi-statement transaction. It depends on every relevant authorization writer advancing the revision. If the selected D1/runtime behavior cannot support the condition, fail closed and state the limitation instead of weakening the contract.

Grant/revoke must update the canonical authorization fact and revision in the same atomic batch. The protected management operation also writes its audit row in that batch. No audit record means no reported success. This sample does not prove a cross-store or production-grade audit system.

## Local and deployed proof

Keep these evidence groups separate:

| Proof | What must run | What the result may claim |
| --- | --- | --- |
| Packed-consumer proof | Materialize the template outside the workspace and install the current packed Mizan artifacts. Record hashes and installed bytes. | The consumer used those exact packed artifacts rather than workspace source. |
| Local runtime proof | Build and run the Worker against local D1, then run the HTTP scenarios. | The recorded local runtime and configuration passed those scenarios. |
| Deployment build proof | Build for the explicitly configured Cloudflare target. Do not deploy as a side effect. | The selected application build completed. This is not runtime proof. |
| Live-origin runtime proof | Against an owner-authorized deployed test origin, run the HTTP scenarios using synthetic deployed fixtures. | The recorded deployed origin and configuration passed those scenarios. |

A missing deployed origin or authorization is an external blocker, not a pass. Do not silently substitute local success for live proof. Do not include cookies, credentials, tokens, or secret values in reports.

## Commands and safety

The eventual consumer should expose distinct commands for local setup, local HTTP acceptance, deployment-target build, and live-origin acceptance. Commands must not create Cloudflare resources, deploy, change account settings, bill an account, or switch to a live target implicitly. Live commands require explicit target configuration and must fail before making requests when that configuration is missing.

The template exposes `build:deployment` and `accept:live` for the two remote-target checks. Both require explicit arguments and perform no deployment or resource creation. `build:deployment` only runs Vite with the validated Wrangler target config. `accept:live` needs an HTTPS `*.workers.dev` origin and an absolute path to an untracked synthetic-fixture file. A successful script run does not replace persisted live-origin evidence, and missing remote access remains `NOT RUN`.

## Source references

- Issue #101: https://github.com/AmaraNecib/mizan/issues/101
- Consumer compatibility and packed proof: [`../consumer-compatibility.md`](../consumer-compatibility.md)
- Cloudflare TanStack Start guide: https://developers.cloudflare.com/workers/framework-guides/web-apps/tanstack-start/
- Better Auth Drizzle adapter: https://www.better-auth.com/docs/adapters/drizzle
- Better Auth TanStack integration: https://www.better-auth.com/docs/integrations/tanstack
- Drizzle D1 guide: https://orm.drizzle.team/docs/connect-cloudflare-d1
- TanStack Query SSR guide: https://tanstack.com/start/latest/docs/framework/react/guide/tanstack-query
