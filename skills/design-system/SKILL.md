---
name: design-system
description: Use before adding or extending a screen to select a maintained reference, map components and tokens, and define interaction states. For measuring a rendered defect use ui-verification.
---

# Design System

Start with the task the screen supports, its audience and real content. Check the supplied reference, active route and imports before treating a screenshot, component story or generated inventory as canonical. Use `.agents/rules/design-system.md` when present. Refresh an outdated inventory with `devloop-skills design` within the project scope.

## Choose the pattern

- **Existing surface** — find the closest active sibling with the same job, density and navigation. Check whether it is being replaced. Prefer the user's explicit direction for intended differences.
- **Conflicting patterns** — trace the imported variant, token alias chain and actual theme overrides. Use [the reference comparison](references/screen-map.md) to separate deliberate variation from accidental drift.
- **New surface** — choose structure from the primary action and realistic data. Reuse primitives and type scales before introducing a variant. When no pattern exists, explain the hierarchy and the one visual choice tied to this product. Keep unresolved product choices visible.

## Specify what carries across

Map each region to component, variant, token source, content constraints and behavior. Cover focus order, keyboard dismissal, waiting, empty, denied, failed and retry paths where applicable. Define what changes on a narrow viewport, in another theme and with longer labels. Preserve the module's pagination and validation semantics.

Share the route, reusable imports, exceptions and measurable checks with the implementer. Use `ui-verification` for the same state at matching viewports. Mark any token or state inferred only from source. A new component library or a global token change needs evidence beyond a single mismatched screen.
