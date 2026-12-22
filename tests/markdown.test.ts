// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderMarkdown } from '../site/src/core/markdown';
import type { DocEntry } from '../site/src/core/types';
import { renderReader } from '../site/src/views/reader';

const noImage = () => null;
const asset = (src: string) => new URL(src, `${window.location.origin}/assets/`).href;

const entry: DocEntry = {
  title: '文章', type: 'essay', summary: '', tags: [], category: '', createdAt: '2026-01-01', updatedAt: '2026-01-01',
  path: 'examples/essay.md', sha: '', wordCount: 5, imageCount: 0, language: 'zh', searchText: '',
};

afterEach(() => {
  document.body.replaceChildren();
  window.location.hash = '';
  vi.restoreAllMocks();
});

describe('renderMarkdown', () => {
  it('renders read-only task checkboxes and responsive aligned tables', () => {
    const prose = renderMarkdown('- [ ] 未完成\n- [x] **完成**\n\n| Name | Count |\n|--|--:|\n| Tasks | 2 |', noImage);
    const tasks = [...prose.querySelectorAll<HTMLInputElement>('li input')];
    expect(tasks.map(({ checked, disabled }) => [checked, disabled])).toEqual([[false, true], [true, true]]);
    expect(tasks[0].getAttribute('aria-label')).toBe('未完成');
    expect(prose.querySelector('li strong')?.textContent).toBe('完成');
    expect(prose.querySelector('.md-table-scroll th.md-align-right')?.getAttribute('scope')).toBe('col');
    expect(prose.querySelector('.md-table-scroll td.md-align-right')?.textContent).toBe('2');
  });

  it('does not render raw HTML, document-provided data URLs, or non-web links', () => {
    const prose = renderMarkdown([
      '<script>example</script>', '<img src="./sample.png">',
      '[script link](javascript:void(0)) [custom link](myapp:note) [secure link](https://example.org/)',
      '![data image](data:image/png;base64,AAAA) ![remote image](https://example.org/image.png)',
    ].join('\n\n'), noImage);
    expect(prose.querySelector('script, img')).toBeNull();
    expect(prose.textContent).toContain('<script>example</script>');
    const links = [...prose.querySelectorAll('a')];
    expect(links.map(({ href }) => href)).toEqual(['https://example.org/']);
    expect(links[0].rel).toContain('noreferrer');
  });

  it('loads only local Markdown destinations resolved to same-origin assets or blobs', () => {
    const resolver = vi.fn((src: string) => src === 'unsafe.png' ? 'https://example.org/unsafe.png'
      : src === 'local.png' ? asset(src) : `blob:${window.location.origin}/fake-local-id`);
    const prose = renderMarkdown([
      '![one](local.png "local caption")', '![two](attached.png)', '![three](unsafe.png)', '![four](//example.org/image.png)',
    ].join('\n\n'), resolver);
    expect(resolver.mock.calls.map(([src]) => src)).toEqual(['local.png', 'attached.png', 'unsafe.png']);
    const images = [...prose.querySelectorAll('img')];
    expect(images.map(({ src, referrerPolicy }) => [src, referrerPolicy])).toEqual([
      [asset('local.png'), 'no-referrer'], [`blob:${window.location.origin}/fake-local-id`, 'no-referrer'],
    ]);
    expect(prose.querySelector('figcaption')?.textContent).toBe('local caption');
    expect(prose.querySelectorAll('.md-image-unavailable')).toHaveLength(2);
  });

  it('uses local heading controls without replacing the router hash', () => {
    window.location.hash = '/doc/essay';
    const body = '[跳到第二节](#慢读-2)\n\n## 慢读\n\n## 慢读';
    const prose = renderMarkdown(body, noImage);
    const other = renderMarkdown(body, noImage);
    document.body.append(prose, other);
    const headings = [...prose.querySelectorAll('h2')];
    expect(new Set([...document.querySelectorAll('h2')].map(({ id }) => id)).size).toBe(4);
    prose.querySelector<HTMLButtonElement>('.md-inline-jump')?.click();
    expect(document.activeElement).toBe(headings[1]);
    expect(window.location.hash).toBe('#/doc/essay');
  });

  it('styles syntax, commands with rationale, and error output, and folds code', () => {
    const prose = renderMarkdown([
      '```ts', 'const value = "safe";', '```', '',
      '```bash', '$ echo "# literal" # show the log', '## No setup needed', '# whoami', 'root', '```', '',
      '```stack', 'ExampleError: message', '```',
    ].join('\n'), noImage);
    expect(prose.querySelector('.hljs-keyword')?.textContent).toBe('const');
    expect(prose.querySelector('.md-code-error pre')?.textContent).toBe('ExampleError: message');
    const transcript = prose.querySelector('.md-code-terminal');
    expect(transcript?.querySelectorAll('.md-code-prompt')).toHaveLength(2);
    expect(transcript?.querySelectorAll('.md-code-line')).toHaveLength(4);
    expect(transcript?.querySelector('.md-code-rationale')?.textContent).toBe(' # show the log');
    const fold = transcript?.querySelector<HTMLButtonElement>('button[aria-expanded]');
    fold?.click();
    expect(fold?.getAttribute('aria-expanded')).toBe('false');
    expect(transcript?.querySelector('.md-code-scroll')?.hasAttribute('hidden')).toBe(true);
  });

  it('lays out paired figures and comparisons while preserving nested steps and fenced content', () => {
    const prose = renderMarkdown([
      '::: step Confirm', '::: compare Before and after', '### Before', '```text', ':::', '```', '### After', 'New text', ':::', ':::', '',
      '::: figure Shared caption', '![A](a.png "Caption A")', '', '![B](b.png "Caption B")', ':::',
    ].join('\n'), asset);
    expect(prose.querySelector('.md-step-number')?.textContent).toBe('步骤 1');
    expect(prose.querySelector('.md-step .md-compare-side pre')?.textContent).toBe(':::');
    expect(prose.querySelectorAll('.md-compare-side')).toHaveLength(2);
    expect([...prose.querySelectorAll('.md-figure-grid figcaption')].map(({ textContent }) => textContent)).toEqual(['Caption A', 'Caption B']);
    expect(prose.querySelector('.md-figure-grid + .md-block-title')?.textContent).toBe('Shared caption');
    document.body.append(prose);
    prose.querySelector<HTMLButtonElement>('.md-image-view')?.click();
    expect(prose.querySelector<HTMLDialogElement>('dialog')?.open).toBe(true);
    prose.querySelector<HTMLButtonElement>('.md-lightbox-close')?.click();
    expect(prose.querySelector('dialog')).toBeNull();
  });
});

describe('renderReader', () => {
  it('provides essay TOC navigation and the reading-width toggle', () => {
    const reader = renderReader(entry, '## 第一章\n\n### 细节', noImage);
    document.body.append(reader.element);
    try {
      const toggle = reader.element.querySelector<HTMLButtonElement>('[aria-pressed]');
      expect(toggle?.getAttribute('aria-pressed')).toBe('true');
      toggle?.click();
      expect(reader.element.classList.contains('reader-wide')).toBe(true);
      expect(toggle?.getAttribute('aria-pressed')).toBe('false');
      expect(reader.element.querySelector('progress')?.max).toBe(100);
      expect(reader.element.querySelectorAll('nav button')).toHaveLength(2);
      reader.element.querySelector<HTMLButtonElement>('nav button')?.click();
      expect(document.activeElement).toBe(reader.element.querySelector('h2'));
    } finally { reader.dispose(); }
  });
});
