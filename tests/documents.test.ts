import { describe, expect, it } from 'vitest';
import { createEntry, extractImageSources, isDocPath, parseMarkdown, resolveAssetPath, serializeMarkdown, validateDocMeta } from '../site/src/core/documents';
import type { DocMeta } from '../site/src/core/types';

const note: DocMeta = {
  title: 'Notes: 你好', type: 'note', summary: '', tags: [], category: '',
  createdAt: '2024-02-29', updatedAt: '2024-03-01T09:15:00+08:00',
};

function frontmatter(fields = '', body = ''): string {
  return `---\ntitle: Docs\ntype: note\ncreatedAt: 2024-02-29\nupdatedAt: 2024-03-01\n${fields}---\n${body}`;
}

// Test exact body preservation, including leading blank lines and code indentation.
const body = '\n# Heading\n\n中文 two Latin words.\n\n```ts\nconst searchableCode = "hidden";\n```\n\nLater prose.\n';

describe('Markdown documents', () => {
  it('round-trips safe YAML, mixed text, quotes and body verbatim', () => {
    const meta = { ...note, title: 'A #name: yes', category: '2024-02-29', tags: ['one, two', '你好'], deleted: true };
    expect(parseMarkdown(serializeMarkdown(meta, body))).toEqual({ meta, body });
    const crlf = '﻿' + frontmatter('', '留\r\n').replace(/(?<!\r)\n/gu, '\r\n');
    expect(parseMarkdown(crlf)).toMatchObject({ meta: { tags: [], category: '', summary: '' }, body: '留\r\n' });
  });

  it('rejects malformed dates, duplicate YAML keys, unsafe tags and bad field types', () => {
    expect(() => parseMarkdown('no header')).toThrow(/frontmatter/i);
    expect(() => parseMarkdown(frontmatter().replace('2024-02-29', '2024-02-30'))).toThrow(/dates/i);
    expect(() => parseMarkdown(frontmatter('title: Duplicate\n'))).toThrow(/duplicated mapping key/i);
    expect(() => parseMarkdown(frontmatter('summary: !!js/function x\n'))).toThrow(/unknown tag/i);
    expect(() => parseMarkdown(frontmatter('tags: a\n'))).toThrow(/tags/i);
    expect(() => parseMarkdown(frontmatter('deleted: "false"\n'))).toThrow(/boolean/i);
  });

  it('allows reading unfinished essays, but validates metadata before publishing', () => {
    const essay = { ...note, type: 'essay' as const };
    const raw = frontmatter().replace('type: note', 'type: essay');
    expect(parseMarkdown(raw).meta.type).toBe('essay');
    expect(() => validateDocMeta(essay)).toThrow(/summary/i);
    expect(() => serializeMarkdown({ ...essay, summary: '  ' }, body)).toThrow(/summary/i);
    expect(() => serializeMarkdown({ ...essay, summary: 'Intro' }, body)).toThrow(/tag/i);
    expect(() => createEntry('docs/essay.md', 'sha', raw)).toThrow(/summary/i);
    expect(() => serializeMarkdown({ ...essay, summary: 'Intro', tags: ['topic'] }, body)).not.toThrow();
  });

  it('derives note summaries only from prose before block code, with Chinese and Latin word counting', () => {
    const entry = createEntry('docs/notes.md', 'sha', serializeMarkdown(note, body));
    expect(entry).toMatchObject({
      sha: 'sha', summary: '中文 two Latin words.', wordCount: 8, imageCount: 0, language: 'zh',
    });
    expect(entry.searchText).toContain('const searchableCode = "hidden";');
    expect(entry.searchText).toContain('Later prose.');
    expect(createEntry('docs/notes.md', 'sha', serializeMarkdown(note, '    ls\n\nLater\n')).summary).toBe('');
  });

  it('extracts Markdown images inside groups, nested blockquotes and links, not raw HTML or code', () => {
    const markdown = [
      '::: figure Group', '', '![first][id]', '',
      '> [![linked](../assets/nested/second.png)](https://example.test)', '', ':::', '',
      '[id]: ../assets/first.jpg "Title"', '',
      '`![inline](../assets/skipped.png)`', '', '```', '![code](../assets/skipped.png)', '```', '',
      '<img src="../assets/skipped.png">',
    ].join('\n');
    expect(extractImageSources(markdown)).toEqual(['../assets/first.jpg', '../assets/nested/second.png']);
    const entry = createEntry('docs/guide.md', 'sha', serializeMarkdown({ ...note, type: 'walkthrough' }, markdown));
    expect(entry).toMatchObject({ imageCount: 2, thumbnail: '../assets/first.jpg' });
  });
});

describe('document and image paths', () => {
  it('accepts a flat lowercase slug and exact relative assets paths', () => {
    expect(isDocPath('docs/chapter-2.md')).toBe(true);
    expect(resolveAssetPath('docs/chapter-2.md', '../assets/gallery/Photo_2.png')).toBe('assets/gallery/Photo_2.png');
    expect(resolveAssetPath('docs/section/chapter-2.md', '../../assets/photo.png')).toBe('assets/photo.png');
    for (const path of ['docs/Hello.md', 'docs/你好.md', 'docs/folder/a.md', 'docs/a--b.md', 'docs/a.md\n', '../docs/a.md']) {
      expect(isDocPath(path), path).toBe(false);
    }
  });

  it.each([
    '/assets/a.png', 'assets/a.png', '../assets', '../assets/a.png?query', '../assets/a.png#hash',
    '../../assets/a.png', '../assets/a/../b.png', '../assets//a.png', '../assets/./a.png',
    '../assets/%2e%2e/b.png', '../assets/a%2fb.png', '../assets/a\\b.png', '../assets/ſ.png',
    '../assets/a.png\n', '../assets/.hidden.png', 'https://images.test/a.png', '//images.test/a.png',
    'javascript:alert(1)', 'data:image/png;base64,AAAA',
  ])('rejects unsafe image src %s', (src) => {
    expect(resolveAssetPath('docs/normal.md', src)).toBeNull();
  });
});
