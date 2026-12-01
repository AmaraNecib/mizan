# Authorization Decision Ledger

Run the existing browser gallery with public `@mizan/core` evaluation and
`@mizan/core/normalization` role expansion. No credentials or external services
are required.

## Run locally

From the repository root:

```bash
bun install --frozen-lockfile
bun run --filter=@mizan/interactive-decision-demo dev
```

Open http://127.0.0.1:3000. The included loopback-only Bun server needs no
additional package. Set `PORT` to use a different port. The bundle uses the
workspace's public source exports, so a fresh checkout does not need prebuilt
package artifacts. Opening `index.html` through `file://` is unsupported.

## Preserved scenarios

| Permission | Super Admin | Admin | Support |
|---|---|---|---|
| `cars.read` | Allow | Allow | Allow |
| `cars.create` | Allow | Allow | Allow |
| `cars.update` | Allow | Allow | Deny until directly granted |
| `cars.delete` | Allow | Allow inside configured schedule | Explicit denial until removed |
| `manage-policy` | Allow | Deny | Deny |

1. Switch principals to compare evaluated permissions and table actions. Switching closes editors and clears the previous actor's banner and trace.
2. As Super Admin, grant Support update or remove its delete denial. Switch to Support to try the resulting actions.
3. Change Admin's UTC weekday delete window or advance the demo clock. Start is inclusive, end is exclusive. Overnight windows belong to the starting weekday; equal start and end means an empty window. Disable the schedule to make Admin delete unrestricted.
4. Choose disabled or hidden denied table actions. This changes presentation, not permission.
5. Reload to restore car data, policy settings, clock, principal and presentation from localStorage on the same origin. Reset demo restores defaults. Invalid saved state falls back to defaults. Unsaved editor drafts survive display refreshes, but not principal changes or reloads.

## Contracts used

`expandRoles()` preserves the optional `schedules` restriction on Admin's
`scheduled-delete` role assignment. The result combines role grants and the
demo's direct Support grants/denials. `evaluate()` receives that complete
snapshot, an explicit `knownActions` catalog and integer epoch milliseconds
from the demo clock. Every protected mutation re-evaluates immediately before
changing local state, including an editor's Save.

The displayed codes are the public evaluator's `explicit-deny`,
`no-applicable-grant` and `granted`. An inactive schedule removes a grant; the
gallery does not invent an `outside-schedule` result code. `contract-error` is
a local display fallback for a developer fault, not an engine denial code.
The trace is demo-owned display history, not a library evidence receipt.

## Browser interaction tests

Use an already installed Chromium browser. The driver auto-detects
`google-chrome`, `chromium` or `chromium-browser` on PATH, or accepts an exact
executable through `BROWSER_EXECUTABLE`. Missing Chromium fails the test setup;
the suite is not silently skipped. No browser package is downloaded.

```bash
# Bash example. PowerShell: $env:BROWSER_EXECUTABLE = 'C:/path/to/chrome.exe'
export BROWSER_EXECUTABLE=/path/to/chromium
bun run --filter=@mizan/interactive-decision-demo test
```

The same tests run through root `bun run test`. Each case opens an isolated
browser context and uses the real built gallery and evaluator. Pointer clicks
use DevTools input events. Hidden/disabled-control and detached-Save cases
explicitly dispatch adversarial DOM events to prove the decision is rechecked.
All current principals can create; there is no fabricated denied-create policy.
Tests cover create, update, delete, denial rollback, time boundaries, refresh,
local persistence, reset and error-free page execution.

Set `GALLERY_EVIDENCE_DIR` to a directory to capture element-cropped PNGs for
changed displays. `GALLERY_ROOT` can serve a separately built historical gallery
for reproducible before evidence. These are test-runner settings, not application
configuration. Run browser tests, builds and full suites through the heavy-work
queue when using the repository agent workflow.

## Production boundary

The principal selector is not authentication. Policy, car data and the clock
are controlled by the browser user. LocalStorage is demo convenience, not trusted
authorization evidence. These checks demonstrate the contracts but cannot secure
production data.

A production host must authenticate the principal, obtain complete trusted facts,
use trusted time and repeat evaluation at its server or API boundary, coordinated
with the write. This example does not implement a server enforcement endpoint,
a database transaction, distributed revocation or authorization/write atomicity.
