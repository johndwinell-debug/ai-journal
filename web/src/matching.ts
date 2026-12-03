// Word search across the journal. Every word in the query must appear
// somewhere in an item (words match from their start, so "cult" finds
// "culture"); "quoted phrases" must appear as written. Case and accents are
// ignored. Keep matching in step with functions/src/search.ts.
import { isNote, isQuestion, isSource, isThread, isTopic, kindOf, label, reviewOf } from './journal';
import type { Rec } from './model';

// Lower-case and drop accents without changing the length, so positions found
// in the folded text are positions in the original.
export function fold(s: string): string {
  let out = '';
  for (const ch of s) {
    const base = ch.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    const one = base.length === ch.length ? base : base.slice(0, ch.length).padEnd(ch.length, ' ');
    out += one;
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

// Where a term starts a word in already-folded text.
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

export interface Segment {
  text: string;
  match: boolean;
}

// A short window of text around the first match, with every match marked.
export function snippet(text: string, terms: string[], width = 180): Segment[] {
  const folded = fold(text);
  const firsts = terms.map((t) => hits(folded, t, 1)[0]).filter((i): i is number => i !== undefined);
  const first = firsts.length ? Math.min(...firsts) : 0;
  let start = Math.max(0, first - Math.floor(width / 3));
  let end = Math.min(text.length, start + width);
  if (end - start < width) start = Math.max(0, end - width);
  if (start > 0) {
    const sp = text.indexOf(' ', start);
    if (sp > 0 && sp < first) start = sp + 1;
  }
  if (end < text.length) {
    const sp = text.lastIndexOf(' ', end);
    if (sp > first) end = sp;
  }
  const spans: Array<[number, number]> = [];
  for (const t of terms) {
    for (const i of hits(folded, t)) {
      if (i < start || i >= end) continue;
      let j = i + Math.min(t.length, folded.length - i);
      if (!t.includes(' ')) while (j < end && wordChar.test(folded[j])) j++; // the whole word
      spans.push([i, Math.min(end, j)]);
    }
  }
  spans.sort((a, b) => a[0] - b[0]);
  const out: Segment[] = [];
  let at = start;
  if (start > 0) out.push({ text: '… ', match: false });
  for (const [a, b] of spans) {
    if (a < at) continue;
    if (a > at) out.push({ text: text.slice(at, a), match: false });
    out.push({ text: text.slice(a, b), match: true });
    at = b;
  }
  if (at < end) out.push({ text: text.slice(at, end), match: false });
  if (end < text.length) out.push({ text: ' …', match: false });
  return out.map((s) => ({ ...s, text: s.text.replace(/\s+/g, ' ') }));
}

interface Field {
  name: string; // shown beside the snippet, such as "in the transcript"
  text: string;
  weight: number;
}

function fieldsOf(r: Rec): Field[] {
  const f: Field[] = [];
  const add = (name: string, text: string | undefined, weight: number) => {
    if (text && text.trim()) f.push({ name, text, weight });
  };
  if (isNote(r)) {
    add('title', r.title, 6);
    add('text', r.text, 2);
    add('your comment', r.acceptComment, 1);
  } else if (isQuestion(r)) {
    add('question', r.text, 5);
  } else if (isSource(r)) {
    add('title', r.title, 6);
    add('author', r.author, 3);
    add('publisher', r.publisher, 1);
    add('summary', r.summary, 2);
    add('excerpt', r.excerpt, 1.5);
    add('tags', r.tags?.join(', '), 1);
  } else if (isThread(r)) {
    add('title', r.title, 6);
    add('summary', r.summary, 2);
    for (const m of r.messages ?? []) add(m.role === 'john' ? 'what you said' : "Claude's reply", m.text, 1);
    add('pasted transcript', r.rawText, 1);
  }
  return f;
}

export type SearchKind = 'Topic' | 'Note' | 'Question' | 'Discussion' | 'Reading';

export function searchKind(r: Rec): SearchKind | null {
  if (isTopic(r)) return 'Topic';
  if (isNote(r)) return 'Note';
  if (isQuestion(r)) return 'Question';
  if (isThread(r)) return 'Discussion';
  if (isSource(r)) return 'Reading';
  return null;
}

export interface Result {
  rec: Rec;
  kind: SearchKind;
  score: number;
  where: string; // which part matched, for the snippet's label
  snippet: Segment[];
  inSavedText?: boolean; // also found in the article's saved copy
}

export function searchRecords(records: Rec[], query: string, opts: { includeProposed?: boolean } = {}): Result[] {
  const terms = parseQuery(query);
  if (!terms.length) return [];
  const out: Result[] = [];
  for (const r of records) {
    const kind = searchKind(r);
    if (!kind) continue;
    const review = reviewOf(r);
    if (review === 'dismissed' || (review === 'proposed' && !opts.includeProposed)) continue;
    const fields = fieldsOf(r).map((f) => ({ ...f, folded: fold(f.text) }));
    let score = 0;
    let missing = false;
    for (const t of terms) {
      let best = 0;
      let count = 0;
      for (const f of fields) {
        const n = hits(f.folded, t, 20).length;
        if (n) {
          best = Math.max(best, f.weight);
          count += n;
        }
      }
      if (!best) {
        missing = true;
        break;
      }
      score += best + Math.min(count, 8) * 0.25;
    }
    if (missing) continue;
    // The snippet comes from the part holding the most of the query.
    const scored = fields
      .map((f) => ({ f, n: terms.filter((t) => hits(f.folded, t, 1).length).length }))
      .filter((x) => x.n)
      .sort((a, b) => b.n - a.n || b.f.weight - a.f.weight);
    const best = scored[0].f;
    if (kind === 'Topic') score += 2;
    if (terms.length > 1 && hits(fold(fieldsOf(r).map((x) => x.text).join(' ')), terms.join(' '), 1).length) score += 2;
    out.push({ rec: r, kind, score, where: best.name, snippet: snippet(best.text, terms) });
  }
  return out.sort((a, b) => b.score - a.score || b.rec.updated.localeCompare(a.rec.updated));
}

// Matches the server found in saved article text are folded into the results.
export function mergeSavedText(
  results: Result[],
  byId: Map<string, Rec>,
  matches: Array<{ sourceId: string; snippet: string; count: number }>,
  query: string,
  opts: { includeProposed?: boolean } = {},
): Result[] {
  const terms = parseQuery(query);
  const out = results.map((r) => ({ ...r }));
  for (const m of matches) {
    const existing = out.find((r) => r.rec.id === m.sourceId);
    if (existing) {
      existing.inSavedText = true;
      existing.score += 1;
      continue;
    }
    const rec = byId.get(m.sourceId);
    if (!rec || !isSource(rec)) continue;
    const review = reviewOf(rec);
    if (review === 'dismissed' || (review === 'proposed' && !opts.includeProposed)) continue;
    out.push({ rec, kind: 'Reading', score: 1 + Math.min(m.count, 20) * 0.1, where: 'saved text', snippet: snippet(m.snippet, terms), inSavedText: true });
  }
  return out.sort((a, b) => b.score - a.score || b.rec.updated.localeCompare(a.rec.updated));
}

export function resultTitle(r: Result): string {
  return r.kind === 'Reading' ? label(r.rec) : r.kind === 'Question' ? '' : label(r.rec);
}

export function resultBadge(r: Result): string {
  return kindOf(r.rec);
}
