// Searching the saved text of articles, which lives only on the server.
// Matching follows web/src/matching.ts: every word must appear, words match from
// their start, "quoted phrases" as written, case and accents ignored.
import type { Archive, ArticleCopy } from './articles.js';

export function fold(s: string): string {
  let out = '';
  for (const ch of s) {
    const base = ch.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    out += base.length === ch.length ? base : base.slice(0, ch.length).padEnd(ch.length, ' ');
  }
  return out;
}

export function parseQuery(q: string): string[] {
  const terms: string[] = [];
  for (const m of q.matchAll(/"([^"]+)"|(\S+)/g)) {
    const raw = (m[1] ?? m[2] ?? '').trim();
    const t = fold(m[1] !== undefined ? raw.replace(/\s+/g, ' ') : raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''));
    if (t && !terms.includes(t)) terms.push(t);
  }
  return terms;
}

const wordChar = /[\p{L}\p{N}]/u;
function hitsExact(folded: string, term: string, max = 50): number[] {
  const out: number[] = [];
  let from = 0;
  while (out.length < max) {
    const i = folded.indexOf(term, from);
    if (i < 0) break;
    if (i === 0 || !wordChar.test(folded[i - 1])) out.push(i);
    from = i + 1;
  }
  return out;
}

// A single word of five letters or more ending in "e" or "s" also matches its
// stem, so "culture" finds "cultural" and "cultures".
export function variants(term: string): string[] {
  if (term.includes(' ') || term.length < 5 || !/[es]$/.test(term)) return [term];
  return [term, term.slice(0, -1)];
}

export function hits(folded: string, term: string, max = 50): number[] {
  const all = new Set<number>();
  for (const v of variants(term)) for (const i of hitsExact(folded, v, max)) all.add(i);
  return [...all].sort((a, b) => a - b).slice(0, max);
}

export interface TextMatch {
  sourceId: string;
  snippet: string; // a window of text around the first match; the app marks the words
  count: number;
}

// Copies are cached briefly, so typing a query does not re-read them all.
let cache: { at: number; copies: Array<Pick<ArticleCopy, 'sourceId' | 'text'>> } | null = null;
export function clearSearchCache() {
  cache = null;
}

export async function searchSavedText(archive: Archive, query: string, limit = 60): Promise<TextMatch[]> {
  const terms = parseQuery(query);
  if (!terms.length || !archive.allCopies) return [];
  if (!cache || Date.now() - cache.at > 60_000) cache = { at: Date.now(), copies: await archive.allCopies() };
  const out: TextMatch[] = [];
  for (const c of cache.copies) {
    if (!c.text) continue;
    const folded = fold(c.text);
    const found = terms.map((t) => hits(folded, t));
    if (found.some((f) => !f.length)) continue;
    const first = Math.min(...found.map((f) => f[0]));
    const start = Math.max(0, first - 120);
    out.push({
      sourceId: c.sourceId,
      snippet: c.text.slice(start, start + 400),
      count: found.reduce((n, f) => n + f.length, 0),
    });
  }
  return out.sort((a, b) => b.count - a.count).slice(0, limit);
}
