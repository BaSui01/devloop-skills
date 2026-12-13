---
name: observability
description: Use when adding telemetry or tracing operational symptoms across services.
---

# Observability

1. Scope the affected operation, deployment revision, time range and population. Compare error rate, latency and volume with a healthy interval and align time zones.

2. Follow a sanitized correlation ID from the entry point through queues, retries and downstream calls. Cross-check missing spans against sampling and clock skew before inferring a dropped operation.

3. For instrumentation, choose bounded metric dimensions. Keep per-request IDs in controlled logs or traces. Avoid recording credentials, full payloads or personal data.

4. Exercise one success and one failure in an isolated environment. Check emitted fields, duplicate counts, retry semantics and correlation across boundaries. State which production observations are unavailable.
