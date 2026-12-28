# TanStack Start consumer template

This template is a host application. Better Auth owns sessions, Drizzle owns D1 access, and Mizan evaluates host authorization facts. The app imports Mizan only from packed public package exports.

## Local setup

1. The parent materializer supplies `package.json` and the lockfile, then installs packed Mizan archives outside the monorepo workspace.
2. Configure local `DB` and set `BETTER_AUTH_SECRET` in an untracked local `.dev.vars`. `PUBLIC_BASE_URL` and `TRUSTED_ORIGIN` must match the local app origin exactly.
3. Run `npm run types:worker`, `npm run build`, then `npm run typecheck`. Wrangler generates the `cloudflare:workers` declarations; the build generates route types and `dist/server/wrangler.json`. The acceptance runner applies `0001-authorization.sql` and `0002-host.sql` using that same generated configuration.
4. `node scripts/accept-local.mjs` applies local migrations, creates three synthetic Better Auth accounts, provisions local fixtures through the CLI, and runs the HTTP assertions. It uses the generated Worker config and never selects remote D1.
5. For manual local setup only, call `node scripts/provision-local.mjs <administrator-id> <member-id> <revocation-target-id> <generated-wrangler-config>`. The CLI hard-codes Wrangler's `--local` flag; do not run it against a remote database.

The first account is an administrator and receives an explicit `projects.manage` grant plus read/write grants. The second receives a write grant and matching denial, plus read. The third starts with read only; management grants write, verifies a successful write, then revokes write and checks rejection. A separate `sample-other` fixture proves the host's fixed `APP_PARTITION_KEY` excludes another partition. These fixture assignments are local-only and never create or impersonate a session.

Public account creation is disabled by default. The local runner explicitly enables it with `MIZAN_LOCAL_SIGNUP=1`; the server also requires matching HTTP loopback base and trusted origins. That flag cannot enable signup on a deployed HTTPS origin. Account creation alone never grants membership. Deployed test identities require a separately authorized fixture process. Run `node scripts/accept-local.mjs --signup-disabled-probe` to verify the default rejection through HTTP.

## Authorization and writes

Every private request resolves a real Better Auth session, uses the configured partition rather than browser input, loads the first-primary D1 snapshot, and calls Mizan. Management additionally requires administrator membership and an explicit canonical Mizan allow for `projects.manage`; membership or a browser role alone cannot grant access.

The protected `/api/policy` route supports administrator-only audit reads and grant, deny, and revoke commands. Each mutation checks the actor's active session, administrator membership, target membership, authorization revision, and decision deadline in one parameterized statement. The migration triggers couple fact mutation, revision advancement, and audit insertion atomically. Revoke removes only a grant. Audit output is limited to actor, target, permission, operation, resulting revision, and timestamp, with a 50-row cap.

Resource writes remain conditional on the observed resource version and authorization revision, active session, trusted principal and partition, and SQLite's statement clock. A zero-row result returns `409`; the host never follows it with an unconditional write.

## Query-state regression tests

Run `npm run test:cache` inside the materialized consumer. These tests use the same private query-state helper as the router and UI with real TanStack Query clients. They cover independent request clients, principal/partition keys, private query and mutation cleanup, and late prior-identity fetch completion. They do not exercise React effects, rendered DOM, full SSR, or browser account switching.

For actual browser and concurrent server-rendered response checks, run the HTTP suite with the repository-owned harness while supplying installed executables:

```bash
BROWSER_EXECUTABLE=/path/to/chromium MIZAN_TEST_BUN=/path/to/bun \
  node scripts/accept-local.mjs --browser-script /absolute/mizan/tests/application-consumers/browser-identity-acceptance.mjs
```

The harness uses separate browser contexts, checks each authenticated SSR response and rendered account view, signs out, and signs in as the other account through the UI. Credentials travel to the harness through stdin, not arguments or logs. This is an explicit local test; it neither deploys nor creates remote resources. Browser tests require the heavy-work queue when run by an agent.

## Local HTTP assertions

The runner checks unauthenticated access, real sign-up/sign-in, principal and partition isolation, permitted writes, deny-overrides-grant, stale versions, non-administrator management denial with unchanged audit count, audited grant/revoke, a stale post-revoke write with unchanged resource state, and sign-out replay. It keeps generated credentials and cookies in memory and does not log them. Local acceptance is not deployment proof.
