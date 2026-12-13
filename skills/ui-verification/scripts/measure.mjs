// Pass the function itself to page.evaluate. It runs in the selected document.
export function measureTarget(selector) {
  const matches = document.querySelectorAll(selector);
  if (matches.length !== 1) return { matches: matches.length };

  const el = matches[0];
  const rect = el.getBoundingClientRect();
  const css = getComputedStyle(el);
  const root = document.documentElement;
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  const inView = x >= 0 && x < root.clientWidth && y >= 0 && y < root.clientHeight;
  const hit = inView && rect.width && rect.height ? document.elementFromPoint(x, y) : null;

  return {
    matches: 1,
    rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
    viewport: { width: root.clientWidth, height: root.clientHeight, scale: devicePixelRatio },
    pageOverflowX: Math.max(0, root.scrollWidth - root.clientWidth),
    contentOverflowX: Math.max(0, el.scrollWidth - el.clientWidth),
    centerHit: hit ? el.contains(hit) : null,
    focusWithin: el.contains(document.activeElement),
    styles: {
      display: css.display, visibility: css.visibility, position: css.position,
      overflowX: css.overflowX, pointerEvents: css.pointerEvents, zIndex: css.zIndex,
      gap: css.gap, padding: css.padding, margin: css.margin,
      font: css.font, lineHeight: css.lineHeight, flex: css.flex,
    },
  };
}
