/**
 * Compact `object_members` serialization and lookup so large config/settings object
 * literals stay searchable without node-table explosion.
 */

export interface ListedMember {
  name: string;
  path: string[];
  startLine: number;
  endLine: number;
  match: 1 | 2 | 3;
  hasNode: boolean;
}

export interface ObjectMemberInput {
  name: string;
  startLine: number;
  endLine: number;
  hasNode?: boolean;
  children?: ObjectMemberInput[];
}

const LISTED_MEMBER_ID = "field:listed:";

export function listedMemberId(
  ownerId: string,
  member: Pick<ListedMember, "name" | "path" | "startLine">,
): string {
  return `${LISTED_MEMBER_ID}${member.startLine}:${[...member.path, member.name].join(".")}@${ownerId}`;
}

export function parseListedMemberId(
  id: string,
): { line: number; path: string[]; owner: string } | null {
  if (!id.startsWith(LISTED_MEMBER_ID)) return null;
  const colon = id.indexOf(":", LISTED_MEMBER_ID.length);
  const at = id.indexOf("@", colon);
  if (colon === -1 || at === -1) return null;
  const line = Number(id.slice(LISTED_MEMBER_ID.length, colon));
  const path = id.slice(colon + 1, at).split(".");
  if (!Number.isInteger(line) || path.some((name) => name.length === 0)) return null;
  return { line, path, owner: id.slice(at + 1) };
}

export function listedMemberOwnerId(id: string): string | null {
  if (!id.startsWith(LISTED_MEMBER_ID)) return null;
  return id.slice(id.indexOf("@") + 1);
}

export function indexedMemberName(name: string): string {
  let out = "";
  let from = 0;
  for (let i = 1; i < name.length; i++) {
    const c = name.charCodeAt(i);
    if (c < 65 || c > 90) continue;
    const before = name.charCodeAt(i - 1);
    const after = name.charCodeAt(i + 1);
    const afterLowerOrDigit =
      (before >= 97 && before <= 122) || (before >= 48 && before <= 57);
    const endsRun = before >= 65 && before <= 90 && after >= 97 && after <= 122;
    if (afterLowerOrDigit || endsRun) {
      out += `${name.slice(from, i)}.`;
      from = i;
    }
  }
  return from === 0 ? name : out + name.slice(from);
}

export function buildObjectMembersPayload(
  items: readonly ObjectMemberInput[],
): { names: string; lines: string } | null {
  if (!items.length) return null;
  const nameTokens: string[] = [];
  const lineTokens: string[] = [];
  let prevLine = 0;

  const visit = (list: readonly ObjectMemberInput[]) => {
    for (const item of list) {
      if (!item.name || /\s/.test(item.name)) continue;
      const prefix = item.hasNode ? "#" : "";
      nameTokens.push(`${prefix}${indexedMemberName(item.name)}`);
      const delta = item.startLine - prevLine;
      const span = Math.max(0, item.endLine - item.startLine);
      lineTokens.push(span > 0 ? `${delta.toString(36)}+${span.toString(36)}` : delta.toString(36));
      prevLine = item.startLine;
      if (item.children?.length) {
        nameTokens.push("{");
        visit(item.children);
        nameTokens.push("}");
      }
    }
  };
  visit(items);
  if (!lineTokens.length) return null;
  return { names: nameTokens.join(" "), lines: lineTokens.join(" ") };
}

function scanListedNames(
  lower: string,
  words: readonly string[],
  onMatch: (start: number, match: 1 | 2 | 3) => boolean,
  wantMatch?: (match: 1 | 2 | 3) => boolean,
): void {
  const needle = words.join(".").toLowerCase();
  if (!needle) return;
  let at = 0;
  while (at < lower.length) {
    let end = lower.indexOf(" ", at);
    if (end === -1) end = lower.length;
    const token = lower.slice(at, end);
    if (token !== "{" && token !== "}") {
      const clean = token.startsWith("#") ? token.slice(1) : token;
      const plain = clean.replaceAll(".", "");
      const joined = needle.replaceAll(".", "");
      let match: 1 | 2 | 3 | null = null;
      if (plain === joined || clean === needle) match = 3;
      else if (plain.startsWith(joined) || clean.startsWith(needle)) match = 2;
      else if (plain.includes(joined) || clean.includes(needle)) match = 1;
      if (match !== null && (!wantMatch || wantMatch(match))) {
        if (!onMatch(at, match)) break;
      }
    }
    at = end + 1;
  }
}

function locateListedMembers(
  names: string,
  lines: string,
  chosen: ReadonlyMap<number, 1 | 2 | 3>,
): Array<{ at: number; member: ListedMember }> {
  const out: Array<{ at: number; member: ListedMember }> = [];
  if (chosen.size === 0) return out;
  const path: string[] = [];
  let line = 0;
  let lineAt = 0;
  let previousFrom = 0;
  let previousTo = 0;
  const nameAt = (from: number, to: number) => {
    const raw = names.slice(names.charCodeAt(from) === 35 ? from + 1 : from, to);
    return raw.replaceAll(".", "");
  };

  let at = 0;
  while (at < names.length) {
    let end = names.indexOf(" ", at);
    if (end === -1) end = names.length;
    const ch = names.charCodeAt(at);
    if (ch === 123) {
      path.push(nameAt(previousFrom, previousTo));
    } else if (ch === 125) {
      path.pop();
    } else {
      let entryEnd = lines.indexOf(" ", lineAt);
      if (entryEnd === -1) entryEnd = lines.length;
      const entry = lines.slice(lineAt, entryEnd);
      const plus = entry.indexOf("+");
      const runsOn = plus !== -1;
      line += parseInt(runsOn ? entry.slice(0, plus) : entry, 36);
      const match = chosen.get(at);
      if (match !== undefined) {
        const more = runsOn ? parseInt(entry.slice(plus + 1), 36) : 0;
        if (Number.isFinite(line) && Number.isFinite(more)) {
          out.push({
            at,
            member: {
              name: nameAt(at, end),
              path: [...path],
              startLine: line,
              endLine: line + more,
              match,
              hasNode: ch === 35,
            },
          });
        }
      }
      lineAt = entryEnd + 1;
      previousFrom = at;
      previousTo = end;
    }
    at = end + 1;
  }
  return out;
}

export function findListedMembers(
  names: string,
  lines: string,
  words: readonly string[],
  limit: number,
  lower = names.toLowerCase(),
): ListedMember[] {
  if (words.length === 0 || limit <= 0) return [];
  const found = new Map<number, 1 | 2 | 3>();
  const kept = [0, 0, 0, 0];
  scanListedNames(
    lower,
    words,
    (start, match) => {
      const had = found.get(start);
      if (had === undefined || had < match) {
        found.set(start, match);
        kept[match] = (kept[match] ?? 0) + 1;
      }
      return (kept[3] ?? 0) < limit;
    },
    (match) => (kept[match] ?? 0) < limit,
  );
  const chosen = new Map(
    [...found]
      .sort((a, b) => b[1] - a[1] || a[0] - b[0])
      .slice(0, limit),
  );
  return locateListedMembers(names, lines, chosen)
    .map((foundItem) => foundItem.member)
    .sort((a, b) => b.match - a.match || a.startLine - b.startLine);
}

export function findListedMembersHoldingTwo(
  names: string,
  lines: string,
  terms: ReadonlyArray<readonly string[]>,
  limit: number,
  lower = names.toLowerCase(),
): ListedMember[] {
  if (limit <= 0) return [];
  const ordered = terms.filter((words) => words.length > 0);
  if (ordered.length < 2) return [];
  const held = new Map<number, { terms: number; match: 1 | 2 | 3 }>();
  for (const words of ordered) {
    const seen = new Set<number>();
    scanListedNames(lower, words, (start, match) => {
      if (!seen.has(start)) {
        seen.add(start);
        const had = held.get(start);
        if (had) {
          had.terms += 1;
          if (match > had.match) had.match = match;
        } else if (held.size < 4096) {
          held.set(start, { terms: 1, match });
        }
      }
      return true;
    });
  }
  const ranked = [...held]
    .filter(([, h]) => h.terms >= 2)
    .sort((a, b) => b[1].terms - a[1].terms || b[1].match - a[1].match || a[0] - b[0])
    .slice(0, limit);
  const rank = new Map(ranked.map(([start], i) => [start, i]));
  return locateListedMembers(names, lines, new Map(ranked.map(([start, h]) => [start, h.match])))
    .sort((a, b) => (rank.get(a.at) ?? 0) - (rank.get(b.at) ?? 0))
    .map((foundItem) => foundItem.member);
}
