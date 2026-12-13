# Business policies and technical debt

> For v1.0.0 independent `PolicyEngine`, `RecoveryKernel`, multi-period budgets, and audit logs see [docs/v1.0.0-manual.en.md](docs/v1.0.0-manual.en.md).

Run `devloop-skills governance graph --json` to inspect scanned symbols, route shapes, states and permissions. A `mentions` edge points from a source file to a clue at a line number. Check the source before turning a clue into policy. The graph labels declared transitions and invariants with their own origin.

## Replay business events

For example, put this machine in `.agents/rules/governance.json`.

```json
{
  "machines": [{
    "id": "order",
    "initial": "draft",
    "states": ["draft", "approved"],
    "transitions": [
      {"from": "draft", "to": "approved", "role": "manager", "action": "approve"}
    ],
    "invariants": [
      {"id": "scope", "field": "ownerTenant", "sameAs": "actorTenant"},
      {"id": "budget", "state": "approved", "field": "balance", "min": 0}
    ]
  }]
}
```

Save synthetic test events or sanitized application observations as a project-relative file such as `events.json`.

```json
[
  {
    "machine": "order",
    "instance": "order-1",
    "from": "draft",
    "to": "approved",
    "role": "manager",
    "action": "approve",
    "facts": {"ownerTenant": "a", "actorTenant": "a", "balance": 10}
  }
]
```

Run `devloop-skills governance check --events events.json`. Replay starts at the initial state for each machine and instance. Each source state, action and role has at most one destination. Failed events leave state unchanged. Copying the example event twice triggers a stale-state failure on event 2. Changing the actor tenant triggers the scope invariant.

Each invariant names one flat fact and one comparator. Use `sameAs` to compare fact fields, `equals` for exact string, numeric or Boolean equality, and `min` or `max` for inclusive numeric bounds. A state limits the check to that destination. Missing fields fail. Use letters, digits, dots, underscores and hyphens for identifiers, up to 96 characters. The result contains event numbers and failure labels and omits fact values. A failed replay exits nonzero. The check covers only supplied observations. Verify actual authorization and persistence in application tests.

## Rank technical debt

Run `devloop-skills governance debt --days 30 --record` to save a deep audit sample. Omit `--record` to inspect without recording. Use `--project DIR` and `--json` with any command. Deep samples share the existing audit history. The per-rule delta compares the current scan to the most recent prior deep sample. Missing history yields a null delta. Audit errors set a nonzero exit code.

The report ranks indexed files with audit findings by error count first. For ties it scores each error at ten points and each warning at one, then adds up to ten points each for distinct direct consumers and non-merge commits touching the current path during the selected window (1–3650 days). Git history may be incomplete in shallow checkouts or across renames. Missing Git data yields a null change count. Check analysis warnings, generated files, bulk changes and actual defect history before prioritizing work. This score measures maintenance signals and makes no estimate of repair cost.
