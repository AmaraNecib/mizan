---
name: capture-wisdom
description: "Read and write .agents/wisdom/*.md files. Use at start of a task (read wisdom), after solving a bug (write wisdom), at end of a session (write wisdom)."
argument-hint: "What lesson to capture or what task you're starting that might benefit from past wisdom"
---

# Capture Wisdom

Read the active `.agents/wisdom/*.md` files at the start of any task. Check
[the wisdom review process](../../../docs/agents/wisdom-review.md) and its
latest review record for the monthly due date. If due, coordinate assignment
through that process; only the assigned rotation owner performs the review
and edits. Complete the rotation before opening the task's PR.
Do not load `archive/` as current guidance.

Write a lesson only after checking related entries for duplicates and
contradictions. Wisdom records experience, not authority to change policy.
Follow current owner instructions and the engineering workflow; ask the owner
to resolve conflicting policy instead of creating a new mandate.

## When to write

- A CodeRabbit finding surprised you
- A bug took more than 15 minutes to diagnose
- An adversarial review found a real issue
- You notice the same issue across multiple PRs
- You're about to end a session

## File conventions

| File | What goes in it |
|------|----------------|
| `process.md` | Workflow, tooling, CI, CodeRabbit, PR conventions |
| `security.md` | Security patterns, vulnerabilities, contract violations |
| `testing.md` | Test patterns, common mistakes, coverage advice |
| `adversarial-review.md` | Critic/defender findings, CodeRabbit inline comment gotchas |
| `architecture.md` | Design decisions, module boundaries |

## Severity labels

- 🔴 **Critical** — Must-fix, incorrect behavior
- 🟠 **Major** — Should fix, causes confusion
- 🟡 **Minor** — Good to know
- 💡 **Design Principle** — Architectural guidance

## Format

```markdown
## Finding title

Created: YYYY-MM-DD. Date source: capture date. Reviewed: YYYY-MM-DD.

What happened, with enough context for a future agent. Name the applicable API
or policy and link its source so a future reviewer can check it.

**Always**: What to do next time. Be specific.
```

Use the UTC capture date for a new entry. Preserve `Created` during updates.
For an existing undated entry, inspect git history for the first recorded
lesson and cite its commit and recorded date. A file's creation date does not
prove the age of later entries. If the lesson's origin cannot be verified,
write `Created: unknown` and explain what history was checked. Never backdate
a lesson from a PR number or assumed session date.

For keep, update, archive and contradiction decisions, use the linked process.
Record full rotations under `.agents/wisdom/reviews/`, not in the active glob.
