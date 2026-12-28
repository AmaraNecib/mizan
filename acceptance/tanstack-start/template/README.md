# TanStack Start consumer template

This template is a host application. Better Auth owns sessions, Drizzle owns D1 access, and Mizan evaluates host authorization facts. The app imports Mizan only from packed public package exports.

## Local setup

1. The parent materializer supplies `package.json` and the lockfile, then installs packed Mizan archives outside the monorepo workspace.
2. Configure local `DB` and set `BETTER_AUTH_SECRET` in an untracked local `.dev.vars`. `PUBLIC_BASE_URL` and `TRUSTED_ORIGIN` must match the local app origin exactly.
3. Run `npm run types:worker`, `npm run build`, then `npm run typecheck`. Wrangler generates the `cloudflare:workers` declarations; the build generates route types and `dist/server/wrangler.json`. The acceptance runner applies `0001-authorization.sql` and `0002-host.sql` using that same generated configuration.
4. `node scripts/accept-local.mjs` applies local migrations, creates three synthetic Better Auth accounts, provisions local fixtures through the CLI, and runs the HTTP assertions. It uses the generated Worker config and never selects remote D1.
5. For manual local setup only, call `node scripts/provision-local.mjs <administrator-id> <member-id> <revocation-target-id> <generated-wrangler-config>`. The CLI hard-codes Wrangler's `--local` flag; do not run it against a remote database.

The first account is an administrator and receives an explicit `projects.manage` grant plus read/write grants. The second receives a write grant and matching denial, plus read. The third starts with read only; management grants write, verifies a successful write, then revokes write and checks rejection. A separate `sample-other` fixture proves the host's fixed `APP_PARTITION_KEY` excludes another partition. These fixture assignments are local-only and never create or impersonate a session.

## Deployment-target build

Put an untracked dedicated test Worker config in the materialized consumer's root, beside `package.json`. The config must name `mizan-tanstack-acceptance-test`, bind exactly one pre-created D1 database named `mizan-tanstack-acceptance-test` with its real UUID, and set matching HTTPS `mizan-tanstack-acceptance-test.<account-subdomain>.workers.dev` values for `PUBLIC_BASE_URL` and `TRUSTED_ORIGIN`. Keep `APP_PARTITION_KEY` set to `sample-projects`. The build rejects other binding types, remote bindings, extra vars, config hooks, and non-JSON config before Vite starts.

```sh
npm run build:deployment -- /absolute/path/to/test-wrangler.json
```

This command runs Vite only. It does not deploy, call the Cloudflare API, migrate D1, or create resources. It removes Cloudflare credential variables from the Vite process. It can replace this consumer's `dist/` output.

## Live-origin acceptance

Live acceptance uses existing synthetic accounts and records. It does not sign up, provision, seed, migrate, or alter account settings. Create an untracked fixture JSON file with sentinel `MIZAN_TANSTACK_LIVE_FIXTURES_V1`, partition `sample-projects`, and exactly three pre-provisioned accounts named `administrator`, `member`, and `target`. Use resource IDs `mizan-live-administrator-record`, `mizan-live-member-record`, and `mizan-live-target-record`, with baseline values `Live administrator fixture baseline`, `Live member fixture baseline`, and `Live target fixture baseline`. The only write values accepted are `Live administrator acceptance update`, `Live member acceptance update`, and `Live target acceptance update`. Each account needs `email`, `password`, `subjectId`, `resource` (`id`, `value`, `version`), `writeValue`, and `permissions`. Every account needs `read: "projects.read"`. The administrator needs `manage: "projects.manage"` and `write: "allowed"`. The member fixture uses `write: "grant-and-deny"`. Before testing denial precedence, the administrator establishes both effects through the protected management route; a fixture label alone is not proof. The target must attest `write: "denied"` and start without a write grant so the administrator can grant and revoke it. Add `outsider: { subjectId }` for a known synthetic subject that is not a member, plus `otherPartitionResource` with ID `mizan-live-other-partition-record`, baseline `Live other-partition fixture baseline`, its known version, `ownerSubjectId` matching one account, and `partitionId: "sample-other"`. All four subjects and all four resource IDs must be distinct. Every baseline value/version must match the remote fixture before any mutation.

```sh
npm run accept:live -- https://mizan-tanstack-acceptance-test.account-subdomain.workers.dev /absolute/path/to/untracked-live-fixtures.json
```

The runner has a 40-request ceiling, a five-second request timeout, no retries, and manual redirect rejection. It checks anonymous denial, real sign-in, partition override resistance, cross-partition rejection, grant-plus-denial precedence, non-administrator management denial, outsider-target rejection, and administrator grant/revoke with audit rows. It checks exact public audit snapshots and observable allowed/denied operations around rejections, plus resource values and versions. Do not interpret this as direct proof of canonical database facts or revision values. Full live acceptance requires separately authorized read-only before/after checks against the same deployed test D1 database around each rejected operation. Local SQLite or local D1 checks cannot substitute for that deployed readback. The command returns `liveAcceptanceComplete: false` and prints `LIVE_ACCEPTANCE_INCOMPLETE` even when its HTTP scenarios pass; the HTTP API exposes no inspection endpoint. Use only a disposable test Worker and test data. Keep the fixture file outside the repository or untracked; never add it to reports. A successful run is not persisted deployment proof.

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
