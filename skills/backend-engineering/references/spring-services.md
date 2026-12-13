# Spring Boot service boundaries

## Trace a transaction that appears to be missing

Consider an import controller calling a public service method that loops over rows. The loop calls an annotated helper on the same instance. Under Spring's usual proxy-based interception, the inner call bypasses the proxy. A separate transaction for each row may never start.

1. Identify the deployed transaction manager, proxy or weaving mode, actual bean and external call path. Inspect outer transaction settings before drawing conclusions from a method annotation.
2. Decide the required failure unit. For an atomic import, put the boundary around the whole operation. For independently recoverable rows, invoke a separately managed service or use the project's programmatic transaction facility. Bound batches and consider pool capacity before nesting transactions.
3. Check the actual rollback policy. Common defaults roll back for unchecked exceptions and errors. A checked exception or a swallowed failure can allow a commit. Verify explicit rules and framework configuration. Translate errors at the HTTP boundary using the established advice.
4. Account for deferred constraint failures at flush or commit. An asynchronous listener does not automatically inherit the caller's thread-bound transaction. Persist a dispatch intent when losing an event after commit would violate a requirement.

## Prove the behavior through the proxy

Call the managed service or actual HTTP route. Introduce a controlled failure on the second row. Inspect committed data from a separate transaction after the service returns. A rollback-only test wrapper can mask the defect. Compare all-or-nothing and partial-success expectations explicitly. Test a duplicate request concurrently against the real uniqueness constraint.

Use constructor injection, dedicated request and response types and validated pagination limits. Check query counts across realistic page sizes before changing fetch strategies. Read the affected module's Maven or Gradle wrapper tasks. Report which integration profile ran and whether it reached the target database engine.

See [ECC Spring Boot patterns](https://github.com/affaan-m/ecc/blob/main/skills/springboot-patterns/SKILL.md) and [Spring's transaction annotation guide](https://docs.spring.io/spring-framework/reference/data-access/transaction/declarative/annotations.html).
