// BUG: shared mutable default object leaks across tenants
const DEFAULT_PREFS = { theme: "light", flags: [] };
const store = new Map();

export function getPrefs(tenantId) {
  if (!store.has(tenantId)) {
    store.set(tenantId, DEFAULT_PREFS);
  }
  return store.get(tenantId);
}

export function setTheme(tenantId, theme) {
  const prefs = getPrefs(tenantId);
  prefs.theme = theme;
  return prefs;
}
