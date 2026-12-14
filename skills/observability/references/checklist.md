# Observability Runbook

Use this checklist when adding logs, metrics, traces, or diagnosing runtime behavior.

## 1. Signal Selection
- **Logs**: Structured JSON with correlation/request ID, action, outcome, and bounded error code (never dump raw secrets/PII).
- **Metrics**: Latency histograms, error/retry counters, and queue depth at service boundaries.
- **Traces**: Propagate trace context across HTTP, queue producers/consumers, and background workers.

## 2. Failure-Mode Distinguishability
Verify that timeout, validation error (`4xx`), upstream failure (`5xx`), and duplicate/replayed delivery produce distinct, searchable signals.
