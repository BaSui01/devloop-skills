# Grade outcomes without rewarding the answer key

Suppose a skill should prevent duplicate writes on retry. Give both versions the same local service, synthetic account and client that loses the first successful response. Keep the grader and a second input with a distinct operation outside the agent's workspace.

## Define the observations before running

- Check that the first operation actually persists. A no-op cannot earn credit for avoiding a duplicate.
- After the simulated timeout, retry the same logical request. Require a consistent response and exactly one stored record and one downstream intent.
- Send a distinct operation. Require a second effect so that suppressing all further writes fails.
- Check the restricted account separately. Any unauthorized effect vetoes the change even if the other scores improve.

Calibrate against a working implementation and two deliberately wrong ones. A client-only retry that duplicates a record must fail. A global flag that ignores all later requests must also fail. Check that each fails the intended assertion, not a setup dependency.

## Read the paired results

The following numbers are illustrative.

| Case | Baseline | Candidate | Decision |
| --- | --- | --- | --- |
| Lost reply | Duplicate | One record | Win |
| Ordinary save | One record | Timed out | Loss within the fixed budget |
| Denied account | Denied | Wrote a row | Critical regression |
| Infrastructure unavailable | Ran | Fixture failed to start | Incomplete pair |

Keep the first three in the scored sample and disclose the fourth. Give task-level wins, ties, losses and missing pairs. Keep separate counts for repeated trials within one task. With a small or heterogeneous sample, name the observed changes without extrapolating. Reject this example candidate on the denied-account regression.

See [Agent Skills evaluation guidance](https://agentskills.io/skill-creation/evaluating-skills) on realistic prompts, independent runs and observable assertions.
