/**
 * Identifier-segment utilities (`name_segment_vocab`): splits camelCase, PascalCase,
 * acronym runs, snake_case, and dotted names into lowercase word segments so FTS5's
 * single-token blind spots ("OrderStateMachine" -> order / state / machine) are searchable.
 */

const MIN_SEGMENT_CHARS = 2;
const MAX_SEGMENT_CHARS = 32;
const MAX_SEGMENTS_PER_NAME = 12;

export function splitIdentifierSegments(name: string): string[] {
  if (!name) return [];
  const out = new Set<string>();
  for (const run of name.match(/[\p{L}\p{N}]+/gu) ?? []) {
    const parts = run.split(/(?<=[\p{Ll}\p{N}])(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})/u);
    for (const part of parts) {
      if (out.size >= MAX_SEGMENTS_PER_NAME) return [...out];
      const seg = part.toLowerCase();
      if (seg.length < MIN_SEGMENT_CHARS || seg.length > MAX_SEGMENT_CHARS) continue;
      if (/^\p{N}+$/u.test(seg)) continue;
      out.add(seg);
    }
  }
  return [...out];
}

export function normalizeProseWord(word: string): string {
  return word.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase();
}

const MAX_PROSE_CANDIDATES = 16;
const MIN_PROSE_CHARS = 3;
const MAX_PROSE_CHARS = 24;

const ENGLISH_PROSE_STOPWORDS = new Set([
  "about", "above", "actually", "after", "again", "against", "almost", "along", "also", "always",
  "another", "anything", "around", "away", "back", "because", "been", "before", "behind", "being",
  "below", "best", "better", "between", "both", "cannot", "come", "could", "does", "doing", "done",
  "down", "each", "either", "else", "even", "ever", "every", "everything", "fine", "first", "from",
  "getting", "give", "goes", "going", "gone", "good", "great", "have", "having", "help", "here",
  "inside", "instead", "into", "just", "keep", "know", "last", "least", "less", "like", "likely",
  "little", "look", "looking", "made", "make", "making", "many", "maybe", "mind", "more", "most",
  "much", "must", "need", "needs", "never", "next", "nice", "none", "nothing", "okay", "only",
  "onto", "other", "otherwise", "over", "please", "pretty", "probably", "quite", "rather", "really",
  "right", "same", "seem", "seems", "should", "show", "since", "some", "someone", "something",
  "somewhere", "soon", "still", "such", "sure", "take", "than", "thank", "thanks", "that", "their",
  "them", "then", "there", "these", "they", "thing", "things", "think", "this", "those", "though",
  "tried", "tries", "trying", "under", "until", "upon", "very", "want", "wants", "well", "went",
  "were", "what", "when", "which", "while", "will", "wish", "with", "within", "without", "would",
  "wrong", "your", "yours",
  "change", "changes", "check", "class", "classes", "code", "detail", "details",
  "directory", "error", "errors", "example", "examples", "file", "files", "folder", "function",
  "functions", "issue", "issues", "line", "lines", "method", "methods", "name", "names", "problem",
  "problems", "project", "question", "questions", "rename", "test", "tests", "type", "types",
  "update", "value", "values", "warning", "warnings", "work", "working", "write", "writing",
]);

export function extractProseCandidates(prompt: string): string[] {
  if (!prompt) return [];
  const seen = new Set<string>();
  for (const run of prompt.match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (seen.size >= MAX_PROSE_CANDIDATES) break;
    if (run.length > MAX_PROSE_CHARS) continue;
    const w = normalizeProseWord(run);
    if (w.length < MIN_PROSE_CHARS || w.length > MAX_PROSE_CHARS) continue;
    if (/^\p{N}+$/u.test(w)) continue;
    if (ENGLISH_PROSE_STOPWORDS.has(w)) continue;
    seen.add(w);
  }
  return [...seen];
}

export function extractSegmentSearchWords(query: string): string[] {
  if (!query) return [];
  const words = new Set(extractProseCandidates(query));
  const segments: string[] = [];
  for (const run of query.match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (/[\p{Ll}\p{N}]\p{Lu}/u.test(run)) {
      segments.push(...splitIdentifierSegments(run));
    }
  }
  if (segments.length > 0) {
    for (const w of extractProseCandidates(segments.join(" "))) {
      words.add(w);
    }
  }
  return [...words];
}

export function segmentLookupVariants(word: string): string[] {
  const variants = [word];
  const canStrip2 = word.length >= MIN_PROSE_CHARS + 2;
  const canStrip1 = word.length >= MIN_PROSE_CHARS + 1;
  if (/(?:x|sh|ss|zz)es$/.test(word)) {
    if (canStrip2) variants.push(word.slice(0, -2));
  } else if (/(?:ch|s|z|o)es$/.test(word)) {
    if (canStrip2) variants.push(word.slice(0, -2));
    if (canStrip1) variants.push(word.slice(0, -1));
  } else if (word.endsWith("s") && !word.endsWith("ss")) {
    if (canStrip1) variants.push(word.slice(0, -1));
  }
  return variants;
}
