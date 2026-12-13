---
name: ui-verification
description: Use when proving or diagnosing a rendered UI, including layout, overflow, focus, hit targets, themes and visual regressions. Compare measurements on the same path. Keep verification-only requests read-only. Skip copy-only edits and backend defects.
allowed-tools:
  - filesystem-read
  - filesystem-replace_edit
  - grep-search
  - grep-find
  - lsp-diagnostics
  - browser-create
  - browser-navigate
  - browser-click
  - browser-type
  - browser-evaluate
  - browser-screenshot
  - browser-wait
  - browser-devtools
  - todo-todo-manage
  - user-interaction-askUserQuestion
---

# UI Verification

For supported loopback pages with a trusted reference and permission to save artifacts, use `devloop-skills visual capture` before editing and `devloop-skills visual compare` after editing. Match viewports, themes and actions. Report diffs and unresolved runtime issues.

Goal: turn "looks wrong" into a measured difference, fix the layer that causes it, and prove the fix on the same viewport and path. For an audit, stop after documenting the finding.

## When not to use

- The defect is backend, storage, IPC or network logic: use `diagnosing-bugs`.
- The change is copy-only or a pure asset swap: edit and verify normally.
- No browser, no running page and no design reference: say what is missing instead of guessing from a screenshot.

## 1. Baseline

For new screens, use `design-system` to identify the active reference and intended differences. Capture the reference in place of a pre-existing target, then compare the implemented screen at matching viewports and states. A read-only verifier reports findings to the owner without applying fixes.

- Record the URL, viewport size, device scale and the exact selector that shows the problem.
- Capture the original state when allowed. Use synthetic data and keep the artifact path.
- Reproduce the state: the same interaction, scroll position and data that exposes the issue. A defect that only appears after an async load needs that load in the path.

## 2. Measure

Wait for the intended state, including fonts or data when relevant. Inspect the rendered page before choosing a unique target. Use a stable role and accessible name for interaction, then scope a CSS selector for geometry.

- With Playwright, import [measureTarget](scripts/measure.mjs) from this skill and pass the function and selector separately, e.g. `await page.evaluate(measureTarget, "#save")`. With a browser evaluation tool use the same function body in the active document.
- If the match count differs from one, refine the selector or reproduce the missing state. Compare page and element overflow separately. A center hit is one sample. Confirm actionability with real interaction when permitted.
- For focus walks, overlays, intentional scroll regions and visual CLI recipes, read [browser probes](references/browser-probes.md).

Compare against the design token, the sibling element, or the stated requirement. State which number is wrong and by how much.

## 3. Runtime evidence

- `browser-devtools` `action=console`: new errors or warnings tied to the element.
- `browser-devtools` `action=network`: failed assets, fonts or late data that change layout.
- `browser-devtools` `action=trace`: only when the symptom is flicker, layout shift or a long task, not for static spacing.

## 4. Locate the layer

Pick the first layer that actually disagrees, not the last one you can edit:

- parent layout constraint (flex/grid, fixed height, missing min-width);
- the element's own box (padding, border, width, max-width, overflow);
- the cascade (specificity, order, inherited property, a global reset);
- content (font loading, line wrapping, localized text length, empty state);
- stacking (z-index, transform, portal, overlay).

Read the real stylesheet or component source before editing; do not add `!important` to mask an unknown cascade.

## 5. Fix when requested

- Change the smallest thing that corrects the measured value, in the owning component or stylesheet.
- Do not restyle unrelated elements, reformat the file, or replace a shared component for one screen.
- If the correct fix crosses a shared contract, stop and report the boundary instead of patching locally.

## 6. Re-verify

- Re-measure the same selector with the same script and compare the numbers.
- Re-screenshot at the same viewport and path; keep both screenshots and name them before/after.
- Confirm console and network have no new error introduced by the change.
- Check a narrow viewport when layout changes. Exercise affected themes and applicable keyboard, loading, empty, error and permission states.

## Stop conditions

- The defect cannot be reproduced: report the missing state or data, do not "fix" by eye.
- Browser tools are unavailable: report the limitation; do not claim visual verification.
- The design reference is absent and the expected value is a product decision: ask, do not invent spacing or color.

## Output

URL, viewport, selector, the wrong number and its expected value, the layer, the changed files, before/after screenshots, console and network result, and any breakpoint still unverified.

For authorized changes only, use visual repair with --css and the same baseline recipe for an isolated CSS deviation. Preview, check the selector and apply only within the authorized scope. Verify the new screenshot. If the comparison fails, check the rollback result.
