import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { dirname, resolve } from 'node:path';

const execFileAsync = promisify(execFile);
const workflowPath = 'docs/engineering-workflow.md';
const paths = [
  workflowPath,
  'docs/agents/issue-tracker.md',
  'AGENTS.md',
  '.agents/skills/feature-implement/SKILL.md',
  '.agents/skills/implement/SKILL.md',
  '.agents/skills/code-review/SKILL.md',
  '.agents/skills/debate/SKILL.md',
  '.agents/skills/test-audit/SKILL.md',
  '.agents/skills/guard/SKILL.md',
];
const source = Object.fromEntries(await Promise.all(
  paths.map(async (path) => [path, await readFile(path, 'utf8')]),
));
const fixture = JSON.parse(await readFile('scripts/review-policy-scenarios.json', 'utf8'));

const legacyRules = [
  ['premature-merge-readiness', workflowPath, /After all review feedback is addressed and CI is green again, the PR is ready to merge/],
  ['tracker-static-protection-claim', 'docs/agents/issue-tracker.md', /branch protection currently has no required checks configured/i],
  ['guard-tier-skips-required-lenses', '.agents/skills/guard/SKILL.md', /Lightweight[\s\S]{0,240}Skip debate, test-audit, and code-review/i],
  ['guard-waives-mandatory-gate', '.agents/skills/guard/SKILL.md', /explicitly says ["']skip it["'][\s\S]{0,100}waiver and continue/i],
  ['debate-high-assurance-only', '.agents/skills/debate/SKILL.md', /Only for High-assurance changes/i],
  ['audit-high-assurance-only', '.agents/skills/test-audit/SKILL.md', /High-assurance tier only/i],
  ['spec-lens-skipped', '.agents/skills/code-review/SKILL.md', /If the spec is missing, skip the Spec|Spec sub-agent will skip/i],
  ['cost-only-deferral', '.agents/skills/debate/SKILL.md', /Deferred \(expensive or out of scope\)/i],
  ['worker-commit-authority-conflict', '.agents/skills/implement/SKILL.md', /^description:.*TDD, tests, and commits/m],
  ['missing-model-registry', workflowPath, /Uses the `\.diwan\/` model registry/],
  ['auditor-commit-authority-conflict', '.agents/skills/test-audit/SKILL.md', /Commit test fixes\./],
  ['harness-specific-native-reviewer', '.agents/skills/code-review/SKILL.md', /two `Agent` tool calls|general-purpose` subagent/],
  ['audit-conflicting-severity-scale', '.agents/skills/test-audit/SKILL.md', /Rate risk:.*would break/],
  ['premature-debate-commit', '.agents/skills/debate/SKILL.md', /After fixes are committed and deferred items are documented, proceed/],
  ['blanket-style-fix', '.agents/skills/test-audit/SKILL.md', /Poor test names or structure\s*\|\s*Fix it/],
];
const specialLegacyIds = ['architecture-assessment-missing'];
const knownLegacyIds = new Set([...legacyRules.map(([id]) => id), ...specialLegacyIds]);

function legacyFindings(files) {
  const findings = legacyRules.filter(([, path, pattern]) => pattern.test(files[path] ?? '')).map(([id]) => id);
  const workflow = files[workflowPath] ?? '';
  const lifecycle = files['.agents/skills/feature-implement/SKILL.md'] ?? '';
  if (!/improve-codebase-architecture/.test(lifecycle)
    || !/PR-scoped architecture assessment/.test(workflow)
    || /### 4\. Quality check \(Step 4\.5\)/.test(lifecycle)) {
    findings.push('architecture-assessment-missing');
  }
  return findings;
}

function section(text, heading) {
  const marker = `### ${heading}`;
  const start = text.indexOf(marker);
  if (start === -1 || (start > 0 && text[start - 1] !== '\n')) return '';
  const endOfHeading = text.indexOf('\n', start + marker.length);
  if (endOfHeading === -1 || text.slice(start + marker.length, endOfHeading).trim() !== '') return '';
  const remainder = text.slice(endOfHeading + 1);
  const nextHeading = remainder.search(/^#{1,3} /m);
  return nextHeading === -1 ? remainder : remainder.slice(0, nextHeading);
}

// These checks protect named policy obligations, not arbitrary prose semantics.
const obligations = [
  { id: 'all-three-lenses', heading: 'Complete-diff responsibility', pattern: /Debate, test-audit and code-review are all required independent local lenses for every change/ },
  { id: 'full-local-verification', heading: 'Evidence and verification', pattern: /complete local typecheck, lint, test and build gates/ },
  { id: 'normal-hooks', heading: 'Evidence and verification', pattern: /actual NORMAL pre-commit and pre-push hooks/ },
  { id: 'applicable-integration-proof', heading: 'Evidence and verification', pattern: /applicable browser, integration and packed-consumer proof/ },
  { id: 'no-bypass-or-green-retries', heading: 'Evidence and verification', pattern: /Do not use bypasses or retry-until-green behavior/ },
  { id: 'current-head-verify', heading: 'Merge gates and authority', pattern: /Current-head hosted Verify/ },
  { id: 'greptile-clean-verdict', heading: 'Merge gates and authority', pattern: /Greptile 5\/5 with no findings/ },
  { id: 'separate-security', heading: 'Merge gates and authority', pattern: /plus the separate Security review/ },
  { id: 'required-ci', heading: 'Merge gates and authority', pattern: /All required CI checks/ },
  { id: 'complete-hosted-comments', heading: 'Merge gates and authority', pattern: /full comment and thread inspection/ },
  { id: 'resolved-findings', heading: 'Merge gates and authority', pattern: /resolution of actionable findings/ },
  { id: 'live-protection', heading: 'Merge gates and authority', pattern: /Effective branch protection verified live for this PR/ },
  { id: 'reviewer-independence', heading: 'Merge gates and authority', pattern: /reviewer independence \(including the owner-approved same-family separate-session exception\)/ },
  { id: 'owner-merge-authority', heading: 'Merge gates and authority', pattern: /explicit owner authorization to merge/ },
  { id: 'settings-authority', heading: 'Merge gates and authority', pattern: /Verifying protection does not authorize changing branch settings or bypassing them/ },
  { id: 'production-release-proof', heading: 'Merge gates and authority', pattern: /Applicable production and release proof/ },
  { id: 'credit-blocker', heading: 'Merge gates and authority', pattern: /If its credit is unavailable, stop that PR; do not retry or substitute a provider/ },
  { id: 'mandatory-gates-not-waivable', heading: 'Bounded review cycles', pattern: /No owner decision can waive mandatory checks/ },
  { id: 'worker-no-commit', path: '.agents/skills/implement/SKILL.md', pattern: /Do NOT commit, report ready or merge/ },
  { id: 'lifecycle-owner-orchestration', path: '.agents/skills/feature-implement/SKILL.md', pattern: /The lifecycle owner retains architecture assessment, review and commit orchestration/ },
];

function obligationText(files, obligation) {
  return obligation.path ? files[obligation.path] ?? '' : section(files[workflowPath] ?? '', obligation.heading);
}
function missingObligations(files) {
  return obligations.filter((item) => !item.pattern.test(obligationText(files, item))).map(({ id }) => id);
}

function validateFixture(value) {
  assert.ok(value !== null && typeof value === 'object' && !Array.isArray(value), 'fixture must be an object');
  assert.ok(Array.isArray(value.scenarios), 'scenarios must be an array');
  assert.ok(Array.isArray(value.negative_controls), 'negative_controls must be an array');
  assert.ok(value.scenarios.length > 0 && value.negative_controls.length > 0, 'fixture groups cannot be empty');
  const scenarioIds = new Set();
  for (const item of value.scenarios) {
    assert.ok(item !== null && typeof item === 'object' && !Array.isArray(item), 'invalid scenario');
    assert.equal(typeof item.id, 'string');
    assert.ok(item.id.trim().length > 0 && !scenarioIds.has(item.id), 'empty or duplicate scenario id');
    scenarioIds.add(item.id);
    assert.equal(typeof item.prompt, 'string');
    assert.ok(item.prompt.length > 20, 'scenario prompt too short');
    assert.equal(typeof item.expected_rationale, 'string');
    assert.ok(item.expected_rationale.length > 30, 'scenario rationale too short');
  }
  const controlIds = new Set();
  for (const item of value.negative_controls) {
    assert.ok(item !== null && typeof item === 'object' && !Array.isArray(item), 'invalid negative control');
    assert.equal(typeof item.id, 'string');
    assert.ok(item.id.trim().length > 0 && !controlIds.has(item.id), 'empty or duplicate control id');
    controlIds.add(item.id);
    assert.equal(typeof item.path, 'string');
    assert.ok(paths.includes(item.path), 'control path is not checked');
    assert.equal(typeof item.text, 'string');
    assert.ok(item.text.length > 15, 'control text too short');
    assert.equal(typeof item.expected, 'string');
    assert.ok(knownLegacyIds.has(item.expected), 'unknown static finding id');
  }
}

const policy = source[workflowPath];
assert.match(policy, /^## Canonical engineering review policy$/m);
assert.match(policy, /Issue #104 records the owner's approval[\s\S]*?Repository adoption remains pending independent review, governance approval and merge/);
assert.match(policy, /Run `improve-codebase-architecture` against the proposed PR scope and affected paths before independent review/);
assert.match(policy, /\*\*P0:\*\* critical[\s\S]*?Fix before merge/);
assert.match(policy, /\*\*P1:\*\* serious blocker[\s\S]*?Fix before merge/);
assert.match(policy, /\*\*P2:\*\* significant defect\. Fix if in scope\. Defer only when outside PR scope/);
assert.match(policy, /At the cap, unresolved blockers stop merge/);
assert.match(policy, /A material scope change requires real re-scoping[\s\S]*?not a silent reset/);
assert.match(policy, /Greptile is requested once per head/);
assert.match(policy, /Use this minimum record for each finding/);
assert.match(policy, /shared ledger in the evidence for the bounded change/);

for (const [path, content] of Object.entries(source)) {
  if (path !== workflowPath) assert.match(content, /engineering review policy/i, `${path}: policy pointer missing`);
  if (!path.startsWith('.agents/skills/')) continue;
  const link = content.match(/\]\((\.\.\/\.\.\/\.\.\/docs\/engineering-workflow\.md#canonical-engineering-review-policy)\)/);
  assert.ok(link, `${path}: canonical policy link missing`);
  await access(resolve(dirname(path), link[1].split('#')[0]));
}
const tracker = source['docs/agents/issue-tracker.md'];
const trackerLink = tracker.match(/\]\((\.\.\/engineering-workflow\.md#canonical-engineering-review-policy)\)/);
assert.ok(trackerLink, 'issue tracker: canonical policy link missing');
await access(resolve(dirname('docs/agents/issue-tracker.md'), trackerLink[1].split('#')[0]));
assert.match(tracker, /inspect live effective branch protection and compare its required status contexts/);
assert.match(tracker, /does not claim whether the context is currently required/);
assert.deepEqual(legacyFindings(source), [], 'current policy files contain legacy contradictions');
assert.deepEqual(missingObligations(source), [], 'current policy is missing mandatory obligations');
validateFixture(fixture);

for (const control of fixture.negative_controls) {
  const mutated = { ...source, [control.path]: `${source[control.path]}\n${control.text}\n` };
  assert.ok(legacyFindings(mutated).includes(control.expected), `${control.id}: injected contradiction escaped detection`);
}

for (const obligation of obligations) {
  const path = obligation.path ?? workflowPath;
  const original = source[path];
  const content = obligationText(source, obligation);
  const removed = content.replace(obligation.pattern, '[removed policy obligation]');
  assert.notEqual(removed, content, `${obligation.id}: removal mutation did not change source`);
  const mutated = { ...source, [path]: original.replace(content, removed) };
  assert.ok(missingObligations(mutated).includes(obligation.id), `${obligation.id}: removed obligation escaped detection`);
}

function cloneFixture() { return JSON.parse(JSON.stringify(fixture)); }
const invalidControls = [
  (value) => { value.negative_controls[0].id = ''; },
  (value) => { value.negative_controls[0].id = '   '; },
  (value) => { value.negative_controls.push({ ...value.negative_controls[0] }); },
  (value) => { value.negative_controls[0].id = 7; },
  (value) => { value.negative_controls[0].text = null; },
  (value) => { value.negative_controls[0].text = { length: 99 }; },
  (value) => { value.negative_controls[0].path = 'unchecked.md'; },
  (value) => { value.negative_controls[0].expected = ''; },
  (value) => { value.negative_controls[0].expected = 'unknown-finding'; },
  (value) => { value.negative_controls[0].expected = 1; },
];
for (const mutate of invalidControls) {
  const invalid = cloneFixture();
  mutate(invalid);
  assert.throws(() => validateFixture(invalid), 'malformed negative control was accepted');
}
const oldArchitecture = {
  ...source,
  '.agents/skills/feature-implement/SKILL.md': fixture.negative_controls.find(({ id }) => id === 'architecture-omitted').text,
};
assert.ok(legacyFindings(oldArchitecture).includes('architecture-assessment-missing'));

const baselineFlag = process.argv.indexOf('--baseline');
if (baselineFlag !== -1) {
  const ref = process.argv[baselineFlag + 1];
  assert.ok(ref, '--baseline requires a Git ref');
  const baseline = Object.fromEntries(await Promise.all(paths.map(async (path) => {
    const { stdout } = await execFileAsync('git', ['show', `${ref}:${path}`], { maxBuffer: 1024 * 1024 });
    return [path, stdout];
  })));
  const detected = legacyFindings(baseline);
  for (const { expected } of fixture.negative_controls) {
    assert.ok(detected.includes(expected), `${ref}: missing legacy counterexample ${expected}`);
  }
  console.log(`baseline ${ref}: rejected ${fixture.negative_controls.length} legacy rules`);
}
console.log(`current files: static consistency passed; ${fixture.scenarios.length} prompt schemas validated; ${fixture.negative_controls.length} injected contradictions, ${obligations.length} obligation removals and ${invalidControls.length} malformed controls rejected; no scenario behavior was executed`);
