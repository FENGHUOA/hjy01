import { byUpdatedAt } from './index-merge';
import type { DocEntry } from './types';

function literal(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

function termsOf(query: string): string[] {
  return [...new Set(query.trim().split(/\s+/u).filter(Boolean))];
}

function anyTerm(terms: string[], flags: string): RegExp {
  return new RegExp([...terms].sort((a, b) => b.length - a.length).map(literal).join('|'), flags);
}

function makeSnippet(text: string, pattern: RegExp): string {
  const compact = text.replace(/\s+/gu, ' ').trim();
  const index = compact.search(pattern);
  const limit = 160;
  let start = Math.min(Math.max(0, index - 48), Math.max(0, compact.length - limit));
  // Preserve Unicode code points when slicing by RegExp's UTF-16 offsets.
  if (/^[\uDC00-\uDFFF]$/u.test(compact[start] ?? '')) start--;
  let end = start + limit;
  if (/^[\uDC00-\uDFFF]$/u.test(compact[end] ?? '')) end--;
  return `${start ? '…' : ''}${compact.slice(start, end)}${end < compact.length ? '…' : ''}`;
}

export function searchEntries(entries: DocEntry[], query: string): { entry: DocEntry; score: number; snippet: string }[] {
  const terms = termsOf(query);
  if (!terms.length) return [];
  const patterns = terms.map((term) => new RegExp(literal(term), 'iu'));
  const snippetPattern = anyTerm(terms, 'iu');
  const hits: { entry: DocEntry; score: number; snippet: string }[] = [];
  for (const entry of entries) {
    if (entry.deleted) continue;
    let score = 0;
    for (const pattern of patterns) {
      const weight = (pattern.test(entry.title) ? 12 : 0)
        + (entry.tags.some((tag) => pattern.test(tag)) ? 6 : 0)
        + (pattern.test(entry.summary) ? 3 : 0)
        + (pattern.test(entry.category) ? 2 : 0)
        + (pattern.test(entry.searchText) ? 1 : 0);
      if (!weight) {
        score = 0;
        break;
      }
      score += weight;
    }
    if (score) {
      const text = snippetPattern.test(entry.searchText) ? entry.searchText : entry.summary || entry.searchText || entry.title;
      hits.push({ entry, score, snippet: makeSnippet(text, snippetPattern) });
    }
  }
  return hits.sort((a, b) => b.score - a.score || byUpdatedAt(a.entry, b.entry));
}

export function highlightParts(text: string, query: string): { text: string; hit: boolean }[] {
  const terms = termsOf(query);
  if (!terms.length) return [{ text, hit: false }];
  const parts: { text: string; hit: boolean }[] = [];
  let start = 0;
  for (const match of text.matchAll(anyTerm(terms, 'giu'))) {
    const index = match.index ?? 0;
    if (index > start) parts.push({ text: text.slice(start, index), hit: false });
    parts.push({ text: match[0], hit: true });
    start = index + match[0].length;
  }
  if (start < text.length || parts.length === 0) parts.push({ text: text.slice(start), hit: false });
  return parts;
}
