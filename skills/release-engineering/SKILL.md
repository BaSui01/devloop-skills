---
name: release-engineering
description: Use when preparing a release, verifying distributable artifacts or rehearsing a rollback.
---

# Release Engineering

1. Identify the release revision and compare it to the last shipped version. Check package metadata, lockfiles, plugins, migrations, changelog and runtime compatibility.

2. Review the repository release commands and their side effects. Run local gates and inspect the actual package file list. Install the built artifact in a clean temporary consumer and exercise its public entry points.

3. Record the artifact digest and previous version. Rehearse upgrade and recovery with representative existing configuration and data. Identify migrations that prevent binary rollback.

4. Keep publication and deployment within explicit release scope. Report which artifact passed, any untested platform and post-release checks with measurable stop conditions.
