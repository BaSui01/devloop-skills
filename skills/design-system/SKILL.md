---
name: design-system
description: Use before building or extending a screen to match an existing design system. Select reference screens, reusable components, themes and interaction states. Use ui-verification to diagnose or measure a rendered defect.
---

# Design System

On a reachable local application, capture an agreed reference with `devloop-skills visual capture --name orders --url http://localhost:3000/orders`. Compare with `visual compare` using the same options, or add `--reference-url` for a same-origin peer. Inspect geometry, theme and pixel reports. Use separate named baselines with --click and --wait for meaningful UI states. Do not refresh a baseline merely to silence a difference.

Read `.agents/rules/design-system.md` if present. Run `devloop-skills design` when a project scan is authorized and the design inventory needs rebuilding. Validate token names and component usage in the active theme and module.

1. Prefer a user-supplied reference, then an active sibling route with a similar task and audience. Check imports, route registration and deprecations. For a new screen without a sibling, compose existing primitives using the project's documented layout and interaction rules.
2. Trace each visible region to its source component and variant. Inspect actual values for theme colors, typography, spacing, radii, shadows, icons, motion and breakpoints. Distinguish semantic tokens from raw computed values. Prefer the token, including its dark theme override.
3. Map the interaction states that apply. Include focus and keyboard order, loading, empty data, error and retry, permission denial, long translations and narrow layouts. Preserve the sibling's pagination, validation and feedback patterns where consistent with the feature.
4. Share a short design brief with the implementer and verifier. Name the reference route, component imports, token sources, states and intended differences. Avoid a new component library or local token set when the project already covers the need.
5. Use `ui-verification` to compare reference and target at matching viewports with equivalent data. Capture screenshots, geometry and console/network evidence. Test a narrow layout and any affected theme. Report missing runtime access separately from source-level observations.

When multiple designs are active, prefer the owning module's current pattern. Ask only when evidence cannot settle a consequential product choice.
