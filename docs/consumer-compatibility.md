# Consumer compatibility and release boundaries

Run `bun run verify:packed` from the repository root after `bun install --frozen-lockfile`. The runner builds with the existing tsc scripts, packs each library once with `bun pm pack`, and installs the local archives with npm offline in temporary consumers outside the workspace. It does not publish anything. Node, Bun, npm and tar must already be installed. No dependency or runtime is downloaded.

Use `bun run verify:packed --skip-build` only after a successful build of the same checkout. Use `bun run test:packed-runner` for the archive-manifest regression tests. Builds and the complete packed verification belong in the heavy-work queue when running through the agent workflow.

## Public entry points

| Package | Entry points | Runtime dependency |
| --- | --- | --- |
| `@mizan/core` | Root evaluator and retained legacy API; `@mizan/core/normalization` | None |
| `@mizan/compose` | Root authorizer, plans, guards and resource contracts | Core |
| `@mizan/memory` | Retained `MemoryAdapter` and `useMemoryAdapter` | Core |

The packed export conditions select TypeScript source for `types` and `bun`, and built JavaScript for `import` and `default`. Both src and dist are intentionally included under the current package metadata. The runner records the actual archive listings and manifests rather than assuming `files` describes the archive. Bun rewrites the workspace dependency protocol in the packed compose/memory manifests. This proof covers Bun-produced tarballs, not an arbitrary npm packing/publication route.

The runner checks all export targets exist in each archive, rejects unresolved workspace dependency protocols, and verifies core has no runtime dependencies. It records SHA-256 for each tarball and compares every installed file with the extracted archive. Node and Bun use the same installed bytes; there is no per-runtime rebuild or workspace alias. Core-only consumption has no compose or memory installation.

## Maintained consumer fixtures

`tests/packed-consumers/fixtures/` contains runtime-neutral TypeScript consumers. The runner compiles them with the repository's installed compiler under both NodeNext and bundler resolution, without workspace paths or ambient Node/Bun types. Expected-negative probes are typechecked, not executed.

1. The direct consumer exercises evaluator and normalization imports, recognized grants, explicit denial precedence, unknown-action denial, opaque exact colon keys and non-disclosing public projection.
2. The composed consumer exercises the same decision rules through sources and an authorizer, typed exact-key request middleware and an administrative host wrapper.
3. The legacy consumer installs core and memory, checks retained root exports and preserves the old `decision`/`reason` result contract. It does not claim old and new results are interchangeable.

The request host must authenticate identity, validate its incoming requests, supply complete trusted facts and enforce only explicit allow. A browser principal selector or a supplied user ID is not authentication. The administrative host owns persistence, grant/revoke operations, audit records and the consistency boundary between authorization and mutation. A single-threaded local fixture is not a distributed transaction or a production audit system. Keep an equivalent trusted host audit wrapper until a bounded library trace contract actually meets the application's audit requirements.

## Runtime proof and limitations

The machine-readable `.scratch/evidence/65/packed/report.json` records the exact Git head, dirty state, compiler/runtime versions, archive hashes, retained external consumer directories and outcomes. Override the output directory with `PACKED_EVIDENCE_DIR`. Temporary consumers are retained for inspection and are not copied into the repository.

| Target | What the runner establishes | What it does not establish |
| --- | --- | --- |
| Node.js | Installed ESM consumers and legacy adapter behavior on the recorded local Node version | Every version in the declared engine range |
| Bun | Built fixture execution and source-condition execution from the same installed tarballs | Every Bun version, including a different CI pin |
| Cloudflare Workers | Local workerd execution when already installed, without Node compatibility flags, with Node/Bun globals masked before package import | Deployed Workers behavior, account settings or production traffic |
| Vercel Node.js | A Vercel-shaped handler invoked locally under the recorded Node version | Vercel platform/runtime execution or deployment |
| Vercel Edge | Web Request/Response handler execution in local workerd | Vercel Edge runtime execution or deployment |

Set `WORKERD_PATH` to an existing workerd executable, or put it on PATH. Explicitly configured but unusable workerd fails verification. An auto-detected executable that exits nonzero, times out or cannot execute also fails; only a missing executable can be skipped. Set `REQUIRE_WORKERD=1` to require it even when auto-detection fails. Without it, the report marks Workers and the Edge adapter untested. The generated workerd configuration uses compatibility date `2026-10-12`, no compatibility flags, and embeds the installed dist module bytes without a bundler. Recent workerd versions expose `process` and `Buffer` even without those flags; the fixture masks `process`, `Buffer`, `Bun` and `require` before dynamically importing the package graph. This is local runtime proof, not a deployed claim. No Vercel runtime is installed by this test. Hosted target acceptance remains open until authorized proof exists.

Only compiler versions actually recorded in reports are tested. Existing peer ranges are not proof of compatibility with all those TypeScript versions. Compose's declarations use built-in `NoInfer`, introduced in TypeScript 5.4, and its optional peer range is `>=5.4`. Core and memory retain optional `>=5.0.0` ranges. This session tests the installed compiler only, not each declared minimum. This task does not change those ranges or the release policy.

## Examples without private services

After a frozen install, run these commands from the repository root:

```bash
bun run --filter @mizan/example-direct-evaluation start
bun run examples/composed-evidence/main.ts
bun run --filter=@mizan/interactive-decision-demo dev
```

The gallery serves only loopback at `http://127.0.0.1:3000`. All examples use repository-local generic data and need no credentials, database or private project. Its real browser tests run through `bun run test`; point `BROWSER_EXECUTABLE` to an already installed Chromium browser if it is not detected. See [gallery setup and production boundaries](../examples/interactive-decision-demo/README.md). This document does not authorize a browser download, private service connection or deployment.

## Compatibility decision for this implementation

Retain old exports and adapters unchanged. The baseline inventory found active legacy consumers in `packages/memory/src/index.ts`, its integration tests, core's legacy tests and the root README quick start. Core's old matcher also treats `files.*` differently at the namespace root from the new evaluator. Migration is not an alias replacement. No call-site evidence justifies retirement here, and no owner retirement approval was supplied.

The old result shape remains `decision`/`reason`; the new shape is `outcome`/`code`. New composition uses async decisions and indeterminate outcomes, while direct evaluation is synchronous. Do not cast one contract into the other or remove restrictions while mapping source data. The legacy adapter is a reference, not a required core dependency. No export is removed or newly marked deprecated by this task.

## Owner decisions before release or retirement

1. Select the release version, package set and npm channel. Separate core/compose packages do not silently revoke the documented core/memory fixed-version release policy. Checked-in `0.1.0` values are not publication approval.
2. Approve a public compatibility/migration and eventual retirement policy after all relevant callers migrate. Continued legacy consumers currently block retirement.
3. Choose which compiler/runtime versions receive release acceptance proof, including minimum-version checks. Local Node success is not Vercel certification.
4. Decide whether a colon-domain wildcard codec or explicit new syntax is needed. Exact `employees:read` keys are opaque supported keys; `employees:*` is not supported wildcard syntax. No colon-wildcard adoption claim is made.
5. Confirm the host audit wrapper and authorization/write transaction prerequisites for each adopting administrative application, plus any separately authorized deployed proof. The library and these fixtures do not supply those systems.

Publication, release tags, hosted CI/review acceptance and issue closure are outside this local implementation. No release, push, remote review comment, deployment or merge is performed by the runner.
