import { describe, expect, it } from 'vitest';
import { mergeIndex } from '../site/src/core/index-merge';
import type { DocEntry, Overlay, PublicIndex } from '../site/src/core/types';

function doc(slug: string, sha: string, changes: Partial<DocEntry> = {}): DocEntry {
  return {
    path: `docs/${slug}.md`, sha, title: slug, type: 'note', summary: '', tags: [], category: '',
    createdAt: '2024-01-01', updatedAt: '2024-01-01', wordCount: 0, imageCount: 0,
    language: 'en', searchText: '', ...changes,
  };
}

function overlay(entry: DocEntry, commit: string): Overlay {
  return { entry, commit, markdown: '', images: [] };
}

function published(...entries: DocEntry[]): PublicIndex {
  return { version: 1, commit: 'published', entries };
}

describe('index and local overlay merge', () => {
  it('confirms exact blob SHAs, retaining mismatches over older published content', () => {
    const source = doc('same', 'included');
    const stale = doc('other', 'old');
    const confirmed = overlay({ ...source, title: 'local version' }, 'a');
    const newer = overlay({ ...stale, sha: 'new', updatedAt: '2024-02-01' }, 'b');
    expect(mergeIndex(published(source, stale), [confirmed, newer])).toEqual({
      entries: [newer.entry, source], confirmed: [confirmed],
    });
  });

  it('hides tombstones and only acknowledges omitted local deletions by commit', () => {
    const source = doc('current', 'old');
    const deletion = overlay({ ...source, sha: 'new', deleted: true }, 'delete-commit');
    const legacyTombstone = doc('old-deletion', 'deleted', { deleted: true });
    expect(mergeIndex(published(source, legacyTombstone), [deletion])).toEqual({ entries: [], confirmed: [] });
    expect(mergeIndex(published(), [deletion], new Set(['new']))).toEqual({ entries: [], confirmed: [] });
    expect(mergeIndex(published(), [deletion], new Set(['delete-commit']))).toEqual({ entries: [], confirmed: [deletion] });
  });

  it('uses the latest local overlay by path and sorts by time, not timestamp string', () => {
    const source = doc('a', 'published', { updatedAt: '2024-01-02T03:00:00+10:00' });
    const other = doc('b', 'other', { updatedAt: '2024-01-01T18:00:00Z' });
    const previous = overlay({ ...source, sha: 'older' }, 'yesterday');
    const current = overlay(source, 'today');
    expect(mergeIndex(published(source, other), [previous, current])).toEqual({
      entries: [other, source], confirmed: [current],
    });
  });
});
