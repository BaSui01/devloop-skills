import * as path from "node:path";
import { splitIdentifierSegments } from "./identifier-segments.js";

/**
 * Bounded query caps so pasted logs, error traces, or large documents never
 * blow up FTS5/segment recall latency.
 */
export const MAX_QUERY_SYMBOLS = 64;
export const MAX_QUERY_TERMS = 128;

const STOP_WORDS = new Set([
  "a", "an", "the", "and", "or", "with", "use", "for", "from", "of", "to", "in", "by", "my",
  "how", "what", "where", "when", "why", "who", "which", "does", "do", "is", "are", "was", "were",
  "can", "could", "should", "would", "will", "this", "that", "these", "those", "it", "its",
  "src", "app", "file", "files", "code", "function", "class", "method", "module", "type",
]);

export function isTestFile(filePath: string): boolean {
  const p = filePath.replaceAll("\\", "/");
  return (
    /(?:^|\/)(?:tests?|__tests__|spec|e2e)\//i.test(p) ||
    /(?:\.test|\.spec|_test)\.[A-Za-z0-9]+$/i.test(p) ||
    /(?:^|\/)test_.+\.py$/i.test(p) ||
    /Test\.[A-Za-z0-9]+$/.test(p)
  );
}

export function blankNonAsciiWords(text: string): string {
  return text.replace(/[^\x00-\x7f]+/g, " ");
}

export function splitAtCjkSwitches(token: string): string[] {
  const parts: string[] = [];
  for (const seg of token.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+|[^\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu) ?? []) {
    if (seg.trim()) parts.push(seg.trim());
  }
  return parts;
}

export function isQueryNameToken(token: string): boolean {
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(token)) {
    return token.length >= 2;
  }
  return token.length >= 3 && !STOP_WORDS.has(token.toLowerCase());
}

/**
 * Extract likely symbol names from a natural language or code query, putting
 * code-shaped identifiers first and capping at MAX_QUERY_SYMBOLS.
 */
export function extractSymbolsFromQuery(query: string): string[] {
  const ordered: string[] = [];
  const seen = new Set<string>();
  const add = (sym: string) => {
    if (!sym || sym.length < 2 || seen.has(sym) || ordered.length >= MAX_QUERY_SYMBOLS) return;
    seen.add(sym);
    ordered.push(sym);
  };

  const asciiView = blankNonAsciiWords(query);

  // Code-shaped tokens first: camelCase/PascalCase, snake_case, SCREAMING_SNAKE, dotted/scoped
  for (const m of asciiView.matchAll(/\b([a-zA-Z_$][a-zA-Z0-9_$]*(?:\.[a-zA-Z_$][a-zA-Z0-9_$]*)+)\b/g)) {
    const full = m[1]!;
    add(full);
    for (const part of full.split(".")) {
      if (part.length >= 2) add(part);
    }
  }
  for (const m of asciiView.matchAll(/\b([a-zA-Z_$][a-zA-Z0-9_$]*(?:::[a-zA-Z_$][a-zA-Z0-9_$]*)+)\b/g)) {
    const full = m[1]!;
    add(full);
    for (const part of full.split("::")) {
      if (part.length >= 2) add(part);
    }
  }
  for (const m of asciiView.matchAll(/\b([A-Z][a-z0-9]+(?:[A-Z][a-z0-9]*)+|[a-z]+(?:[A-Z][a-z0-9]*)+)\b/g)) {
    add(m[1]!);
  }
  for (const m of asciiView.matchAll(/\b([a-zA-Z][a-zA-Z0-9]*(?:_[a-zA-Z0-9]+)+)\b/g)) {
    add(m[1]!);
  }
  for (const m of asciiView.matchAll(/\b([A-Z]{2,})\b/g)) {
    add(m[1]!);
  }

  // Plain lowercase words and CJK/non-ASCII tokens
  for (const m of asciiView.matchAll(/\b([a-z][a-z0-9]{2,})\b/g)) {
    const word = m[1]!;
    if (!STOP_WORDS.has(word)) add(word);
  }
  for (const raw of query.split(/[\s,()[\]{}"'`]+/)) {
    for (const piece of splitAtCjkSwitches(raw)) {
      if (/[^\x00-\x7f]/.test(piece) && isQueryNameToken(piece)) {
        add(piece);
      }
    }
  }

  return ordered;
}

export function getStemVariants(word: string): string[] {
  const lower = word.toLowerCase();
  const variants = new Set<string>([lower]);
  if (lower.length > 4 && lower.endsWith("ing")) variants.add(lower.slice(0, -3));
  if (lower.length > 3 && lower.endsWith("ed")) variants.add(lower.slice(0, -2));
  if (lower.length > 4 && lower.endsWith("ies")) variants.add(lower.slice(0, -3) + "y");
  if (lower.length > 3 && lower.endsWith("es")) variants.add(lower.slice(0, -2));
  if (lower.length > 3 && lower.endsWith("s") && !lower.endsWith("ss")) variants.add(lower.slice(0, -1));
  return [...variants];
}

/**
 * Extract bounded search terms for FTS5 and segment recall, capping at MAX_QUERY_TERMS.
 */
export function extractSearchTerms(query: string): string[] {
  const terms: string[] = [];
  const seen = new Set<string>();
  const push = (t: string) => {
    const clean = t.trim().toLowerCase();
    if (clean.length < 2 || STOP_WORDS.has(clean) || seen.has(clean) || terms.length >= MAX_QUERY_TERMS) return;
    seen.add(clean);
    terms.push(clean);
  };

  for (const sym of extractSymbolsFromQuery(query)) {
    push(sym);
    for (const seg of splitIdentifierSegments(sym)) {
      push(seg);
      for (const stem of getStemVariants(seg)) push(stem);
    }
  }
  for (const raw of query.normalize("NFKC").match(/[\p{Script=Han}]+|[a-zA-Z0-9_]+/gu) ?? []) {
    if (/^\p{Script=Han}/u.test(raw)) {
      push(raw);
      const chars = [...raw];
      for (let i = 0; i + 1 < chars.length; i++) {
        push(chars[i]! + chars[i + 1]!);
      }
    } else {
      push(raw);
      for (const seg of splitIdentifierSegments(raw)) push(seg);
    }
  }

  return terms;
}

export function scorePathRelevance(filePath: string, terms: readonly string[]): number {
  if (!terms.length) return 0;
  const lower = filePath.toLowerCase();
  const base = path.posix.basename(lower);
  let score = 0;
  for (const term of terms) {
    if (base.includes(term)) score += 3;
    else if (lower.includes(term)) score += 1;
  }
  return score;
}

export function deriveProjectNameTokens(projectRoot: string): Set<string> {
  const base = path.basename(projectRoot);
  return new Set(splitIdentifierSegments(base));
}
