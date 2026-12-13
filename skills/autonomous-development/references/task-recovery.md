# Recover one tracked goal

Read the current task ID, scope, mode, check attempts and pending observations in the intended worktree. Compare them with the user's latest request. The CLI's task state, the host invocation budget and any external action have separate constraints.

| State or evidence | Next action |
| --- | --- |
| A matching task is awaiting approval | Record an actual decision required by its mode. Respect any prior decision that already covers it. |
| A check failed | Read the failed gate and isolate the first divergent observation. After confirming the cause, the parent records `task retry --reason "confirmed cause"`. Keep the original gate name bound to the same command. |
| A previous result is marked stale | Inspect what changed since the check. Re-run every gate the tracker invalidated against the integrated files. |
| A required artifact changed after checking | Inspect its current contents, refresh its receipt and check whether the final manual decision is still current. |
| No attempts or host calls remain | Preserve the last observation, remaining work and limiting budget. Only extend within existing authorization. |
| A continuous task completed | Inspect which task became current before taking another action. Completion can activate the next one automatically. |

Example — a test passed, a subsequent build failed, and the repair changed shared sources. With one attempt left, a passing build can still leave the test stale. Check remaining gates against the budget. Preserve the unresolved test as pending if there is no authorized attempt left. Do not replace a bound gate with a cheaper command.

After an interruption around publication, inspect the remote result and artifact identity first. A missing local receipt alone cannot establish that publication failed.

Related practice — [Anthropic on long-running agents](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents) on incremental progress, recovery and executable verification.
