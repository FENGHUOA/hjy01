import { describe, expect, it } from 'vitest';
import { highlightParts, searchEntries } from '../site/src/core/search';
import type { DocEntry } from '../site/src/core/types';

function doc(title: string, searchText: string, tags: string[] = []): DocEntry {
  return {
    path: `docs/${title}.md`, sha: 'sha', title, type: 'note', summary: '', tags, category: '',
    createdAt: '2024-01-01', updatedAt: '2024-01-01', wordCount: 2, imageCount: 0,
    language: 'en', searchText,
  };
}

describe('search', () => {
  it('ranks title above tags and code-only body matches', () => {
    const title = doc('Café and topic', 'First');
    const tags = doc('Tags', 'Second', ['café']);
    const code = doc('Code', 'A runnable command:\nrun --name CAFÉ');
    const deleted = { ...title, deleted: true };
    const result = searchEntries([code, tags, deleted, title], 'cAfÉ');
    expect(result.map(({ entry }) => entry)).toEqual([title, tags, code]);
    expect(result[2].snippet).toContain('run --name CAFÉ');
  });

  it('requires all terms across fields and centers a snippet near a deep match', () => {
    const entry = doc('故障排查', `${'before '.repeat(60)} unexpected [trace]+ found ${'after '.repeat(60)}`);
    expect(searchEntries([entry], 'absent')).toEqual([]);
    expect(searchEntries([entry], '   ')).toEqual([]);
    const [hit] = searchEntries([entry], '故障 [Trace]+');
    expect(hit.snippet).toContain('[trace]+');
    expect(hit.snippet.startsWith('…')).toBe(true);
    expect(hit.snippet.endsWith('…')).toBe(true);
  });

  it('emits plain text parts with original spelling, symbols and Unicode', () => {
    const text = '<img> CAFÉ | [a] | İ | Σς | 中文';
    const parts = highlightParts(text, 'café [A] İ σ 中文');
    expect(parts.map((part) => part.text).join('')).toBe(text);
    expect(parts.filter((part) => part.hit).map((part) => part.text)).toEqual(['CAFÉ', '[a]', 'İ', 'Σ', 'ς', '中文']);
    expect(parts[0]).toEqual({ text: '<img> ', hit: false });
    expect(highlightParts(text, ' ')).toEqual([{ text, hit: false }]);
  });
});
