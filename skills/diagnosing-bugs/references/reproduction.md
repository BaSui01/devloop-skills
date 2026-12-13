# From an intermittent symptom to a discriminating test

Record one signature, such as “the second import after restart reports 0 rows despite a nonempty fixture”. Record the build, input hash, seed, request order, storage reset and whether the process was warm. Keep fixture data synthetic.

1. Run a bounded set of identical trials and report failures over total attempts. Preserve the first failure separately. Check that the same assertion fails each time.
2. Change one condition. Hold the file and database fixed while varying restart versus reuse. Compare one run with an empty cache and another with a warm cache. Reduce input only while the same signature survives.
3. Name competing explanations and choose a probe that separates them.

| Hypothesis | Predict before observing | Evidence that rejects it |
| --- | --- | --- |
| Parser reads the wrong file | Row count is already zero at parse completion | Parsed rows are present before enqueue |
| A worker is not ready | Submission precedes subscription and no worker receipt exists | The same operation ID reaches the worker |
| A prior job suppresses the next run | Two independent inputs share a deduplication key | Distinct keys are persisted for both attempts |

For an ordering failure, coordinate the two events with an explicit test barrier. Increasing an arbitrary delay can mask the actual schedule. Keep instrumentation narrow and compare once without it. Check a neighboring successful case to catch overcorrection.

After the fix, repeat the original workload, including restart and interruption, under the same limits. Report counts and remaining uncertainty. A short streak with no failures cannot rule out rare recurrence.

See [Matt Pocock's Diagnosing Bugs](https://github.com/mattpocock/skills/blob/main/skills/engineering/diagnosing-bugs/SKILL.md) for minimizing a failing loop and comparing hypotheses.
