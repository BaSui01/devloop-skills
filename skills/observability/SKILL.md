---
name: observability
description: Use to instrument a service, verify telemetry or trace operational symptoms across services, queues and retries. Select signals that distinguish failure modes. Not for local bug reproduction; use diagnosing-bugs.
---

# Observability

Start with a question about user impact. Define the operation, population, time window, revision and normal outcome. Compare with a healthy window under similar traffic. Align time zones and account for sampling, ingestion delay and clock skew.

## Follow one operation across attempts

For an asynchronous export, an HTTP 202 proves acceptance. Track accepted requests, queue age, attempt duration, terminal outcomes and elapsed time to a downloadable result separately. Follow sanitized correlation across enqueue, worker, storage and retrieval.

| Question | Signal | Pitfall |
| --- | --- | --- |
| How many users see failure? | Terminal failures divided by terminal operations, plus backlog age and volume | Pending jobs can disappear from a completion-only ratio |
| Where did time go? | A trace with queue wait, work and downstream spans | Parallel durations overlap. Missing spans can reflect sampling. |
| Why did it retry? | Structured event with attempt number and bounded reason code | A final success can conceal a retry storm |

Choose bounded labels such as route template, outcome and operation class. Keep individual request IDs in controlled logs or traces. Exclude secrets, payloads and personal data. Avoid averaging precomputed percentiles across instances.

## Test the instrumentation

Inject a recoverable failure in a fixture. For a job that fails once and succeeds, expect two attempt results, one logical success, no terminal failure and correlated telemetry. Also exercise a permanent failure and check the alert's underlying query. Distinguish missing telemetry from a measured zero.

For each alert, name the user symptom, threshold and duration derived from a service objective or historical series, first diagnostic query and owner. Report any production observations still unavailable.

Read [the observability checklist](references/checklist.md) when adding logs, metrics, or traces. Route live incident triage to `diagnosing-bugs` and latency bottlenecks to `performance-engineering`.

See [Observability and Instrumentation](https://github.com/addyosmani/agent-skills/blob/main/skills/observability-and-instrumentation/SKILL.md) for signal selection and actionable alerts.
