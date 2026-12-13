---
name: modern-web-guidance
description: Use when building or reviewing web UI, HTML, CSS, or browser APIs to enforce modern Baseline Web Platform standards, native semantics, responsive layout, accessibility, and zero legacy hacks or unnecessary polyfills.
enable: true
allowed-tools:
  - filesystem-read
  - filesystem-replace_edit
  - filesystem-write
  - grep-search
  - grep-find
---

# Modern Web Guidance

Goal: prefer native, interoperable Baseline Web Platform capabilities over legacy JavaScript workarounds, heavy dependencies, or fragile CSS hacks.

## 1. Semantic HTML & Native Controls First

- Use native interactive elements before custom `div`/`span` handlers: `<button type="button">`, `<a href>`, `<dialog>`, `popover` attribute, `<details>/<summary>`.
- Preserve landmark hierarchy (`<header>`, `<nav>`, `<main>`, `<aside>`, `<footer>`) and one logical heading outline (`h1` -> `h2` -> `h3`).
- Every form control needs an explicit `<label>` or `aria-label` / `aria-labelledby`. Never rely on `placeholder` alone.
- Icon-only buttons and switches must expose `aria-label` (and `aria-checked` / `aria-expanded` / `aria-pressed` for stateful controls).

## 2. Modern CSS & Layout Standards

- Use CSS Grid (`grid-template-columns: repeat(auto-fit, minmax(..., 1fr))`, `subgrid`) for 2D layouts and Flexbox with `gap` for 1D flow; avoid margin-hack spacing.
- Use container queries (`@container`) for reusable components that adapt to their parent slot, and `:has()` for parent-state styling instead of JS class toggling.
- Use logical properties (`margin-inline`, `padding-block`, `inset-inline-start`) and CSS custom properties (`var(--token)`) for theming.
- Respect user motion and contrast preferences: guard non-essential animations with `@media (prefers-reduced-motion: reduce)` and maintain WCAG AA contrast (4.5:1 body text, 3:1 large text/UI).
- Never use `!important` to override an unknown cascade; fix selector specificity or layer order (`@layer`).

## 3. Modern Browser APIs & Performance

- Use `fetch` with `AbortController` (`signal`) for cancellable requests and `URL` / `URLSearchParams` instead of string concatenation.
- Use `IntersectionObserver` and `ResizeObserver` instead of `scroll` / `resize` polling listeners.
- Use `Intl.DateTimeFormat` and `Intl.NumberFormat` instead of hand-rolled date/currency formatters or heavy formatting libraries.
- Avoid layout thrashing: batch DOM reads before DOM writes, and animate `transform` / `opacity` rather than `top` / `left` / `width` / `height`.
- Guard Core Web Vitals: reserve explicit aspect ratios (`aspect-ratio` or `width`/`height`) on images/media to prevent CLS, and lazy-load offscreen media (`loading="lazy"`).

## 4. Verification

- Check rendered DOM, computed styles, and console warnings in a real browser (via `chrome-devtools` MCP, Snow App browser tools, or Playwright).
- Verify keyboard-only navigation (`Tab`, `Shift+Tab`, `Enter`, `Space`, `Escape`) and visible `:focus-visible` rings on all interactive controls.
