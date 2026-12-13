import { checkRelative } from "../../scripts/tasks-state.mjs";

const stop = new Set("a an the and or with use for from of to in by my existing src app js jsx ts tsx mjs md json go py 在 的 这个 一个 请 帮我 项目 现有 功能 开发 需求".split(" "));

// Keep compound identifiers and their parts. A Chinese query and a longer
// decision title can share a meaningful phrase even without whitespace.
export function terms(input: string): string[] {
  const words: string[] = [];
  for (const raw of input.normalize("NFKC").match(/[\p{Script=Han}]+|[a-zA-Z0-9]+/gu) ?? []) {
    if (/^\p{Script=Han}/u.test(raw)) {
      const chars = [...raw];
      for (let i = 0; i + 1 < chars.length; i++) words.push(chars[i] + chars[i + 1]);
    } else {
      const parts = raw.split(/(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/);
      if (parts.length > 1) words.push(raw.toLowerCase());
      words.push(...parts.map((part) => part.toLowerCase()));
    }
  }
  return words.filter((word) => word.length > 1 && !stop.has(word));
}

export function rank<T>(items: T[], query: string, describe: (item: T) => string) {
  const wanted = new Set(terms(query).slice(0, 100));
  if (!wanted.size) return [];
  const counts = new Map<string, number>();
  let length = 0;
  const docs = items.map((item) => {
    const words = terms(describe(item));
    length += words.length;
    const tf = new Map<string, number>();
    for (const word of words) if (wanted.has(word)) tf.set(word, (tf.get(word) ?? 0) + 1);
    for (const word of tf.keys()) counts.set(word, (counts.get(word) ?? 0) + 1);
    return { item, tf, length: words.length };
  });
  const avg = length / items.length || 1;
  return docs.filter((doc) => doc.tf.size).map((doc) => {
    let score = 0;
    for (const [word, freq] of doc.tf) {
      const n = counts.get(word)!;
      const idf = Math.log(1 + (items.length - n + 0.5) / (n + 0.5));
      score += idf * freq * 2.2 / (freq + 1.2 * (0.25 + 0.75 * doc.length / avg));
    }
    return { item: doc.item, score, matches: [...doc.tf.keys()] };
  }).sort((a, b) => b.score - a.score);
}

export function scopePath(input: string): string {
  return (checkRelative(input) as string).split("/").filter((segment) => segment && segment !== ".").join("/") || ".";
}

export function under(path: string, scope: string) {
  return scope === "." || path === scope || path.startsWith(scope + "/");
}

export interface Memory {
  id: string;
  text: string;
  kind: string;
  module?: string;
  sources?: {path: string; hash: string}[];
  stale?: boolean;
  superseded?: boolean;
  changed?: string[];
}

export function normalize(text: string) {
  return text.normalize("NFKC").toLowerCase().replace(/[\s。！.!,，]+/g, "");
}

export function sensitive(text: string) {
  return /\b(?:gh[pousr]_|npm_|sk-)[\w-]{12,}|\bBearer\s+\S+|(?:password|access[_-]?token|secret|api[_-]?key|authorization|密码|密钥)\s*[:=：]\s*\S+/i.test(text);
}

// Only flag explicit polarity conflicts over the same subject. Ambiguous
// paraphrases require a maintainer's judgment.
export function contradicts(a: string, b: string) {
  const polarity = (value: string) => {
    const neg = /\b(?:never|avoid|forbid|disallow|must not|do not|should not)\b|禁止|不允许|不要|不得|切勿/i;
    const pos = /\b(?:always|require|allow|must|should)\b|允许|必须|始终|务必/i;
    const cleaned = value.replace(neg, "").replace(pos, "");
    return { neg: neg.test(value), subject: normalize(cleaned) };
  };
  const first = polarity(a), second = polarity(b);
  return first.subject.length >= 2 && first.subject === second.subject && first.neg !== second.neg;
}

export function relevantMemory(entries: Memory[], goal: string, scope: string[]) {
  const scopes = scope.map(scopePath);
  const active = entries.filter((m) => !m.superseded && !sensitive(m.text) &&
    (!m.module || scopes.some((s) => s !== "." && (under(s, m.module!) || under(m.module!, s)))));
  const seen = new Set<string>();
  const result: {id: string; text: string; score: number; stale: boolean}[] = [];
  for (const { item, score } of rank(active, [goal, ...scopes].join(" "), (m) =>
    [m.text, m.module ?? "", ...(m.sources ?? []).map((s) => s.path)].join(" "))) {
    const key = normalize(item.text);
    if (seen.has(key)) continue;
    const conflict = active.find((m) => m !== item && !m.stale && contradicts(item.text, m.text));
    const stale = Boolean(item.stale || conflict);
    if (conflict) seen.add(normalize(conflict.text));
    seen.add(key);
    const text = conflict ? "Reconcile conflicting decisions " + item.id + " and " + conflict.id
      : item.stale ? "Recheck " + item.changed?.join(", ") : item.text;
    result.push({ id: item.id, score: +score.toFixed(4), text: text.slice(0, 550), stale });
    if (result.length >= 5) break;
  }
  return result;
}
