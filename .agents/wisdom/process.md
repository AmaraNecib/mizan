# Process Wisdom

## Review evidence is more than a status check

Created: 2026-12-01. Date source: capture date. Reviewed: 2026-12-01.

Earlier CodeRabbit sessions showed SUCCESS without a usable current-head review.
The useful lesson is evidence verification, not a permanent provider mandate.
For an enabled review route, inspect the full findings and inline comments,
check their revision and resolve actionable findings. A status alone does not
prove that review occurred. Report unavailable evidence without claiming a pass.

Use current owner instructions and `docs/engineering-workflow.md` for which
reviews are required. CodeRabbit was paused by the owner at this rotation;
this entry does not authorize a trigger, retry or change to merge policy.
Historical provider-specific instructions and cooldown claims are in
[the archive](archive/2026-12-01-review-provider.md).

## Reverting a merge on a protected branch

Created: 2026-07-19. Date source: first recorded on develop at `e15bb6c`. Reviewed: 2026-12-01.

- `develop` is protected — direct pushes are rejected.
- To undo a merge: create a revert branch, push, open a PR, merge that PR.
- Faster: just create a new PR with the fix rather than reverting and re-applying.

## Bun workspace dependencies and bun build

Created: 2026-07-20. Date source: first recorded on develop at `2845eaf`. Reviewed: 2026-12-01.

- `bun build` (the bundler) does not resolve `workspace:*` protocol deps when run
  from a workspace member's directory. The bundled entry points import from
  package names that aren't resolved.
- **Fix**: either (a) run `bun build` from the repo root with relative entry
  paths, or (b) use the `--cwd` trick: `cd <relative-to-root> && bun build ...`
  from the workspace member's build script. The latter keeps the build script
  self-documenting in the member's `package.json`.
- Also ensure `bun.lock` uses `workspace:*` (not `file:`) references for
  workspace members — `file:` creates nested lockfile entries that break
  frozen-lockfile CI.

## Commit message format

Created: 2026-07-19. Date source: first recorded on develop at `e15bb6c`. Reviewed: 2026-12-01.

```text
<issue-id>: <short description> (Refs #<issue>)
```

For a feature PR into `develop`, use `Refs #<issue>`. The old #24 closing
example was a historical commit, not the current branch policy. Reserve
closing keywords for a release PR into the default branch, or close the issue
manually after verified integration. See the branch and release model in
`docs/engineering-workflow.md`.
