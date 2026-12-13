---
name: handoff
description: Use when the session ends with work still open or another agent or later session must continue. Triggers include "handoff", "write it down for the next session", context running out, switching machines. Compacts state, decisions, open questions, changed files, todo status and the next first step into a project memo. Redacts secrets. Not a substitute for finishing work that can be finished now.
---

# Handoff

Write a handoff document that lets a fresh session continue without replaying this conversation.

## When not to use

- The task can be finished now: finish it instead of handing it off.
- You would be copying a diff, spec or issue: reference it by path or URL instead.
- Secrets or personal data are involved and cannot be redacted: do not write the handoff.

## Where to save

- For a tracked goal, inspect `devloop-skills task status`. Reference its scope, mode, remaining budget and pending evidence in a host project memo. Preserve CLI state for `context-management` and `task resume`. Never copy stale commands into an automatic execution queue.
- Otherwise: a file outside the workspace, in the application's data directory. Do not drop handoff files into the repository unless the user asks.

## What to include

1. **Goal**: what the work is meant to achieve, in one paragraph.
2. **Current state**: what is done, what is verified, and what is still unverified.
3. **Decisions**: settled decisions with their rationale and the alternatives that were dropped.
4. **Open questions**: anything still waiting on the user, and what it blocks.
5. **Todo status**: the todo list as it stands, with completed and pending items.
6. **Changed files**: the files touched in this session and why; reference the diff or file-change view instead of duplicating it.
7. **Workspace context**: branch, worktree, or environment the work is bound to.
8. **Memory entries and notes**: ids or titles worth recalling, plus the `.agents/notes/` paths that shaped the work.
9. **Suggested skills**: which skills the next agent should load, by name.
10. **Next first step**: the single action to take first, not a vague "continue".

## Preserve a reproducible restart point

Date the memo, include the checked revision and identify any uncommitted changes that exist only in this checkout. Include where the next agent can actually obtain them. Mark a local artifact inaccessible on another machine as such. Separate observations from hypotheses and record any side effect that might already have succeeded.

For example, “Import rehearsal on the test branch. Batch 18 committed, then saving the checkpoint timed out. The latest receipt covers batch 17. Before replay, compare the checkpoint with the committed rows for batch 18 in the isolated database. Do not advance the cursor until reconciled.” Replace example details with verified project facts.

If there is no approved persistent memo location, return the redacted handoff in the response and state that no file was saved. The receiving session should recheck volatile claims before continuing.

Community practice — [Matt Pocock's Handoff](https://github.com/mattpocock/skills/blob/main/skills/productivity/handoff/SKILL.md) on dating the snapshot, selecting the next focus and referencing existing artifacts.

## Rules

- Reference existing artifacts (specs, plans, ADRs, issues, commits, diffs) by path or URL; do not duplicate them.
- If `.snow/workflow-state.json` exists, record the active diagnosis and evidence. Preserve an unresolved guard. Clear completed debug state through `diagnosing-bugs` only after verification.
- Redact API keys, tokens, passwords and personal data.
- If the user described what the next session will focus on, tailor the document to that focus and mark everything else as background.
- Report the saved location and a one-line summary. Do not claim the work is complete when it is only handed off.
