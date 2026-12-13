---
name: modern-web-guidance
description: Use when implementing or reviewing HTML, CSS, accessibility, responsive layouts or browser APIs. Choose native semantics and fallbacks for the supported browsers. Skip tooling, server code and copy edits.
allowed-tools:
  - filesystem-read
  - filesystem-replace_edit
  - filesystem-write
  - grep-search
  - grep-find
---

# Modern Web Guidance

Turn the user's goal into a platform question. “Warn me before discarding changes” involves a confirmation dialog. “Keep filters open while comparing rows” needs a non-modal surface. Split independent capabilities before selecting a component or dependency.

## Check the support contract

1. Inspect project targets, supported embedded browsers, existing primitives and actual usage. Check current feature support for the specific behavior, including required subfeatures. Baseline describes interoperability across major browsers. An embedded WebView may lag.
2. For overlays, forms, responsive cards and fallback choices, use [the platform decision guide](references/platform-decisions.md). Consult current platform guidance through available documentation tools for unfamiliar or rapidly changing features.
3. Preserve the working path where support is uncertain. A syntax check can detect parsing support without proving keyboard behavior. In a review, trace callers and existing fallbacks before flagging old code.

## Keep the user path intact

- Preserve landmarks, heading order, visible labels, native keyboard behavior and focus. Give icon buttons accessible names and expose the applicable state. Check text contrast against the rendered background (AA 4.5:1 normal, 3:1 large) and relevant control boundaries (3:1).
- Use logical spacing and theme variables. Check the winning rule and cascade layer before increasing specificity. Respect reduced motion and forced colors.
- Reserve space for images and embeds. Defer offscreen images and keep the likely LCP image discoverable early. Batch layout reads before writes. Use observers for visibility and size changes where supported.
- Prefer URL primitives for encoding, abortable fetches for changing inputs and Intl formatters with the product's locale and time zone.

Verify keyboard navigation, focus, zoom, narrow layout and affected themes in a real browser. Name the tested engines, retained fallback and unsupported paths. Keep audit-only work read-only.
