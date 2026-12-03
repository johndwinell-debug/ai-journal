import { useEffect, useMemo, useState } from 'react';
import { backend } from './data';
import type { Journal } from './journal';
import { label } from './journal';
import { mergeSavedText, parseQuery, resultBadge, searchRecords, snippet, type Result, type SearchKind, type Segment } from './matching';
import { searchText, type TextMatch } from './talkApi';

const KINDS: Array<{ kind: SearchKind; name: string }> = [
  { kind: 'Topic', name: 'Topics' },
  { kind: 'Note', name: 'Notes' },
  { kind: 'Question', name: 'Questions' },
  { kind: 'Discussion', name: 'Discussions' },
  { kind: 'Reading', name: 'Articles and books' },
];

function Snippet({ parts }: { parts: Segment[] }) {
  return (
    <p className="snippet">
      {parts.map((p, i) => (p.match ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}
    </p>
  );
}

export function Search({ journal, query, onOpen }: { journal: Journal; query: string; onOpen(id: string): void }) {
  const [kind, setKind] = useState<SearchKind | 'all'>('all');
  const [includeProposed, setIncludeProposed] = useState(false);
  const [text, setText] = useState<{ q: string; matches: TextMatch[] } | null>(null);
  const [textState, setTextState] = useState<'idle' | 'busy' | 'error'>('idle');
  const q = query.trim();

  // Saved article text is searched on the server, shortly after typing stops.
  useEffect(() => {
    if (q.length < 2 || !backend.assistantUrl) {
      setText(null);
      setTextState('idle');
      return;
    }
    setTextState('busy');
    let live = true;
    const timer = setTimeout(() => {
      searchText(q).then(
        (matches) => {
          if (!live) return;
          setText({ q, matches });
          setTextState('idle');
        },
        () => live && setTextState('error'),
      );
    }, 350);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q]);

  const results: Result[] = useMemo(() => {
    const local = searchRecords(journal.records, q, { includeProposed });
    return text && text.q === q ? mergeSavedText(local, journal.byId, text.matches, q, { includeProposed }) : local;
  }, [journal, q, includeProposed, text]);

  if (!q) {
    return (
      <div className="empty">
        <p>Search topics, notes, questions, discussions and articles, including the saved text of articles.</p>
        <p className="meta">Every word must appear. Put "quoted words" together to search for a phrase.</p>
      </div>
    );
  }

  const counts = new Map<SearchKind, number>();
  for (const r of results) counts.set(r.kind, (counts.get(r.kind) ?? 0) + 1);
  const shown = kind === 'all' ? results : results.filter((r) => r.kind === kind);

  return (
    <div className="search">
      <div className="row" role="group" aria-label="Filter results">
        <button className={kind === 'all' ? 'small' : 'quiet small'} onClick={() => setKind('all')}>
          All {results.length}
        </button>
        {KINDS.filter((k) => counts.get(k.kind)).map((k) => (
          <button key={k.kind} className={kind === k.kind ? 'small' : 'quiet small'} onClick={() => setKind(k.kind)}>
            {k.name} {counts.get(k.kind)}
          </button>
        ))}
        <label className="row meta">
          <input type="checkbox" checked={includeProposed} onChange={(e) => setIncludeProposed(e.target.checked)} style={{ width: 'auto' }} />
          Include items waiting for review
        </label>
      </div>
      {textState === 'busy' && <p className="meta">Searching the saved text of articles…</p>}
      {textState === 'error' && <p className="meta">The saved text of articles could not be searched just now; other results are shown.</p>}
      {shown.length === 0 ? (
        textState === 'busy' ? null : <p className="empty">Nothing matches every word of “{q}”.</p>
      ) : (
        <ul className="results">
          {shown.map((r) => (
            <li key={r.rec.id}>
              <div className="row result-head">
                <span className={`badge ${resultBadge(r).toLowerCase()}`}>{resultBadge(r)}</span>
                {(r.rec as { review?: string }).review === 'proposed' && <span className="badge proposed">proposed</span>}
                <button className="linkish" onClick={() => onOpen(r.rec.id)}>
                  {snippet(label(r.rec), parseQuery(q), 1000).map((p, i) => (p.match ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}
                </button>
              </div>
              {r.where !== 'title' && <Snippet parts={r.snippet} />}
              <p className="meta">
                {r.where === 'title' ? 'Matched in the title' : `In the ${r.where}`}
                {r.inSavedText && r.where !== 'saved text' && ' · also in the saved text'}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
