import { antigravityAdapter } from "./antigravity.mjs";
import { codexAdapter } from "./codex.mjs";
import { snowAppAdapter } from "./snow-app.mjs";
import { snowAdapter } from "./snow.mjs";

export const ALL_ADAPTERS = [snowAdapter, snowAppAdapter, antigravityAdapter, codexAdapter];

export function selectAdapters(target) {
  if (target === "snow") target = "snow-cli";
  if (target === "all") return ALL_ADAPTERS;
  const matched = ALL_ADAPTERS.filter((a) => a.id === target);
  if (matched.length === 0) {
    throw new Error(`Invalid --target "${target}". Expected snow-cli, snow-app, antigravity, codex, or all.`);
  }
  return matched;
}
