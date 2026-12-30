# TanStack acceptance dependency review

Observed on 2026-12-27 for issue #101. These dependencies belong to the acceptance host, not the Mizan libraries. The application is still being implemented. This document is not build, deployment or runtime acceptance evidence.

## Selected packages

| Package | Version | Purpose |
| --- | --- | --- |
| react, react-dom | 19.1.10 | React UI and rendering |
| @tanstack/react-start | 1.170.1 | Full-stack application and HTTP handlers |
| @tanstack/react-router | 1.171.0 | File routes and request-local router |
| @tanstack/react-query | 5.108.6 | Server-state queries and mutations |
| @tanstack/query-core | 5.108.6 | Explicit peer used by Query SSR integration |
| @tanstack/react-router-ssr-query | 1.167.3 | Query hydration integration |
| @cloudflare/vite-plugin | 1.72.1 | Local Workers runtime and deployment build |
| @vitejs/plugin-react | 6.3.1 | React transformation for Vite 8 |
| vite | 8.4.1 | Application build tooling |
| wrangler | 4.171.0 | Local D1, generated bindings and explicit deployment tooling |
| better-auth | 1.7.29 | Session authentication |
| @better-auth/drizzle-adapter | 1.7.29 | Better Auth's first-party database adapter |
| drizzle-orm | 0.45.4 | Host-owned D1 schema and queries |
| @types/node | 26.6.11 | Tooling types |
| @types/react | 19.3.3 | UI types |
| @types/react-dom | 19.3.0 | Rendering types |
| typescript | 5.9.3 | Existing repository compiler version |

Start requires Node >=22.12 and Vite >=8. Router 1.171.0 satisfies the SSR Query adapter's Router >=1.170.33 peer. The selected Cloudflare plugin accepts Vite 8 and uses Wrangler 4.171.0. These are declared constraints, not proof that the application builds. The genuine Node 26.13.1 installation and Bun 1.4.5 are available for verification.

## Supply-chain findings

The parent checked npm package identity and first-party repository links, registry attestations, publication dates, registry maintainers and weekly downloads. Runtime/tool packages selected here have published provenance attestations and established first-party repositories. Canonical DefinitelyTyped packages lack registry provenance attestations; that limitation is accepted and disclosed rather than presented as attested builds. Better Auth and Wrangler have one registry maintainer each, but established repositories, many releases and substantial usage. Those facts reduce neither the need for a lockfile nor review.

Selected new versions had been published at least 21 days before the survey. Cloudflare Vite plugin 2.2.3 was only five days old and was not needed; the compatible, older 1.72.1 was selected instead. Typescript 5.9.3 reuses the repository's existing compiler version.

Exact-version OSV.dev, deps.dev and GitHub advisory queries returned no known advisories for the selected direct versions. This is not a safety guarantee. Checking direct packages was insufficient: a completed npm dependency-tree audit found a moderate esbuild development-server advisory through drizzle-kit and its deprecated esbuild-kit loader dependencies, GHSA-67mh-4wv8-2f99. Drizzle Kit was removed from the candidate toolchain; Drizzle ORM remains. Use reviewed SQL migrations, not an unvetted generator replacement. The refreshed installed dependency-tree audit then reported zero known vulnerabilities. No automatic audit fix or dependency downgrade was applied.

Install lifecycle scripts were disabled. Interrupted installation attempts left missing package files; a complete clean `npm ci` was required before trusting the toolchain. Do not treat a lockfile or a later incremental install as proof that an interrupted dependency directory is complete.

The first Workers build exposed a missing root Query Core peer. The parent vetted and declared `@tanstack/query-core@5.108.6` directly. It has registry provenance, three maintainers, an established first-party repository, and no advisory returned by the exact-version OSV, deps.dev and GitHub queries. The consumer install also stopped using `--legacy-peer-deps`, which removed required Better Auth peer placements. Normal peer resolution restored them without a library version change. The resulting client and Workers SSR builds passed. This is build evidence, not application HTTP or deployment proof.

## Evidence and install boundary

The source template lives outside the root workspace package patterns. A materializer will install the same packaged Mizan artifacts into a retained consumer directory outside the repository. Mizan imports must not resolve to workspace links or source aliases. `package.template.json` uses explicit archive placeholders, not an npm publication claim.

`toolchain.package.json` and `toolchain.package-lock.json` record the parent-managed baseline. The Mizan archives and materialized application's final dependency identities are separate evidence. Toolchain installation is not application acceptance.

Raw parent survey files are retained in `.scratch/implementation/101-dependency-survey.json`, `101-github-advisories.json`, and `101-toolchain-audit-final.json`. They record dated observations, not permanent security status. Repeat the relevant advisory checks if versions change or materialization resolves a different tree.

## Primary sources

- https://registry.npmjs.org/
- https://api.osv.dev/v1/query
- https://api.deps.dev/v3alpha/
- https://docs.github.com/en/rest/security-advisories/global-advisories
- https://github.com/advisories/GHSA-67mh-4wv8-2f99
- https://developers.cloudflare.com/workers/framework-guides/web-apps/tanstack-start/
- https://tanstack.com/start/latest/docs/framework/react/guide/tanstack-query
- https://www.better-auth.com/docs/adapters/drizzle
- https://orm.drizzle.team/docs/connect-cloudflare-d1
