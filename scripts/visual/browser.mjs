import { existsSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";

export function findChrome() {
  const options = [
    process.env.DEVLOOP_CHROME,
    chromium.executablePath(),
    "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
  ];
  for (const folder of [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA]) {
    if (folder) options.push(join(folder, "Google", "Chrome", "Application", "chrome.exe"));
  }
  return options.find((file) => file && existsSync(file));
}

export async function launchChrome() {
  const executablePath = findChrome();
  if (!executablePath) throw new Error("Chrome or Chromium not found. Set DEVLOOP_CHROME to the executable path.");
  return chromium.launch({ executablePath, headless: true });
}

// This function is serialized and runs in the browser. Store measurements, never DOM content.
function measure(el) {
  const rect = el.getBoundingClientRect();
  const css = getComputedStyle(el);
  const properties = [
    "display", "position", "flexDirection", "alignItems", "justifyContent", "gap", "padding", "margin",
    "backgroundColor", "color", "border", "borderRadius", "boxShadow", "opacity", "fontFamily", "fontSize",
    "fontWeight", "lineHeight", "letterSpacing", "transitionDuration", "animationDuration",
  ];
  return {
    rect: Object.fromEntries(["x", "y", "width", "height"].map((key) => [key, +rect[key].toFixed(2)])),
    styles: Object.fromEntries(properties.map((key) => [key, css[key]])),
    overflowX: el.scrollWidth > el.clientWidth,
    overflowY: el.scrollHeight > el.clientHeight,
  };
}

// Report design primitives from visible content only. Bound collection and avoid text or forms.
function inventory() {
  const controls = {
    buttons: 'button, [role="button"]', inputs: "input, textarea, select", tables: 'table, [role="table"]',
    dialogs: 'dialog, [role="dialog"]', forms: "form", links: "a[href]", navigation: "nav",
    loading: '[aria-busy="true"], [role="progressbar"]', disabled: ':disabled, [aria-disabled="true"]',
    errors: '[aria-invalid="true"], [role="alert"]',
  };
  const properties = ["fontFamily", "fontWeight", "fontSize", "lineHeight", "color", "backgroundColor",
    "gap", "padding", "margin", "borderRadius", "boxShadow", "display"];
  const counts = Object.fromEntries(Object.keys(controls).map((key) => [key, 0]));
  const usage = new Map(properties.map((key) => [key, new Map()]));
  const elements = document.querySelectorAll("body, body *");
  let visible = 0;
  const limit = 3000;
  for (let n = 0; n < Math.min(limit, elements.length); n++) {
    const el = elements[n];
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height || rect.bottom < 0 || rect.top >= innerHeight ||
        rect.right < 0 || rect.left >= innerWidth) continue;
    const style = getComputedStyle(el);
    if (style.visibility !== "visible" || style.opacity === "0") continue;
    visible++;
    for (const [name, selector] of Object.entries(controls)) {
      if (el.matches(selector)) counts[name]++;
    }
    for (const [key, frequencies] of usage) {
      const value = style[key].slice(0, 160);
      frequencies.set(value, (frequencies.get(value) ?? 0) + 1);
    }
  }
  const top = Object.fromEntries([...usage].map(([key, frequencies]) => [
    key, [...frequencies].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([value, count]) => ({ value, count })),
  ]));
  return { visible, truncated: elements.length > limit, controls: counts, styles: top };
}

async function limitNetwork(context, page, origin, issues) {
  // Intercept every hop, including redirects, before the browser sends it.
  const session = await context.newCDPSession(page);
  session.on("Fetch.requestPaused", ({ request, requestId }) => {
    const target = new URL(request.url);
    const allowed = target.origin === origin && !target.username && !target.password;
    if (!allowed) issues.push("Cross-origin resource blocked");
    const action = allowed ? session.send("Fetch.continueRequest", { requestId })
      : session.send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" });
    action.catch(() => {}); // Closing a context cancels pending requests.
  });
  await session.send("Fetch.enable", { patterns: [{ urlPattern: "http*://*" }] });
  await context.routeWebSocket("**/*", (route) => {
    if (new URL(route.url()).origin.replace(/^ws/, "http") === origin) route.connectToServer();
    else {
      issues.push("Cross-origin WebSocket blocked");
      return route.close();
    }
  });
}

export async function sample(browser, { url, viewport, theme, selectors, actions, timeout }) {
  const context = await browser.newContext({
    colorScheme: theme, viewport, deviceScaleFactor: 1, serviceWorkers: "block", reducedMotion: "reduce",
    acceptDownloads: false,
  });
  try {
    const page = await context.newPage();
    const issues = [];
    const warnings = [];
    page.setDefaultTimeout(timeout);
    await limitNetwork(context, page, url.origin, issues);
    page.on("console", (msg) => {
      // Console arguments and URLs may contain credentials and user content.
      if (msg.type() === "error") issues.push("Console error at line " + (msg.location().lineNumber + 1));
      if (msg.type() === "warning") warnings.push("Console warning at line " + (msg.location().lineNumber + 1));
    });
    page.on("pageerror", () => issues.push("Uncaught page error"));
    page.on("response", (response) => {
      if (response.status() >= 400) issues.push(response.request().resourceType() + " HTTP " + response.status());
    });
    page.on("requestfailed", (request) => {
      if (request.failure()?.errorText !== "net::ERR_ABORTED") issues.push(request.resourceType() + " request failed");
    });
    await page.goto(url.href, { waitUntil: "load" });
    for (const { type, selector } of actions) {
      const target = page.locator(selector);
      if (type === "click") await target.click();
      else await target.waitFor({ state: "visible" });
    }
    const measurements = Object.create(null);
    for (const selector of selectors) {
      await page.locator(selector).waitFor({ state: "visible" });
    }
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    });
    for (const selector of selectors) {
      const target = page.locator(selector);
      measurements[selector] = await target.evaluate(measure);
    }
    const design = await page.evaluate(inventory);
    const png = await page.screenshot({ animations: "disabled", caret: "hide", type: "png" });
    return { png, design, measurements, issues: [...new Set(issues)], warnings: [...new Set(warnings)] };
  } finally {
    await context.close();
  }
}
