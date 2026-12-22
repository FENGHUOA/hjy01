import { dump, JSON_SCHEMA, load } from 'js-yaml';
import MarkdownIt from 'markdown-it';
import type { DocEntry, DocMeta } from './types';

const slug = '[a-z0-9]+(?:-[a-z0-9]+)*';
const flatDoc = new RegExp(`^docs/${slug}\\.md$`, 'u');
const nestedDoc = new RegExp(`^docs/(?:${slug}/)*${slug}\\.md$`, 'u');
const safeAssetSegment = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const containerStart = /^:::[\t ]+(compare|figure|step)(?:[\t ]+(.+?))?[\t ]*$/u;
const containerEnd = /^:::[\t ]*$/u;

// Share block tokenization with the browser renderer; rendering stays separate.
export function registerDocumentContainers(markdown: MarkdownIt): void {
  markdown.block.ruler.before('fence', 'md_containers', (state, start, end, silent) => {
    if (state.sCount[start] - state.blkIndent >= 4) return false;
    const lineAt = (line: number) => state.src.slice(state.bMarks[line] + state.tShift[line], state.eMarks[line]);
    const opener = containerStart.exec(lineAt(start));
    if (!opener) return false;
    let depth = 1;
    let fence: string | null = null;
    let close = start + 1;
    for (; close < end; close++) {
      const line = lineAt(close);
      if (line && state.sCount[close] < state.blkIndent) break;
      if (state.sCount[close] - state.blkIndent >= 4) continue;
      const ticks = /^(`{3,}|~{3,})(.*)$/u.exec(line);
      if (fence) {
        if (ticks && ticks[1][0] === fence[0] && ticks[1].length >= fence.length && !ticks[2].trim()) fence = null;
        continue;
      }
      if (ticks && (ticks[1][0] === '~' || !ticks[2].includes('`'))) { fence = ticks[1]; continue; }
      if (containerStart.test(line)) depth++;
      else if (containerEnd.test(line) && --depth === 0) break;
    }
    if (close >= end || depth !== 0) return false;
    if (silent) return true;
    const opening = state.push('md_container_open', 'section', 1);
    opening.block = true;
    opening.map = [start, close + 1];
    opening.meta = { kind: opener[1], title: opener[2]?.trim() ?? '' };
    const limit = state.lineMax;
    state.lineMax = close;
    state.md.block.tokenize(state, start + 1, close);
    state.lineMax = limit;
    const closing = state.push('md_container_close', 'section', -1);
    closing.block = true;
    state.line = close + 1;
    return true;
  }, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });
}

const parser = new MarkdownIt({ html: false, linkify: false });
registerDocumentContainers(parser);
// This parser only reads tokens; it must see unsafe destinations too so the
// publisher can reject them. Never use it to render HTML or normalize URLs.
parser.normalizeLink = (src) => src;
parser.validateLink = () => true;

type Tokens = ReturnType<typeof parser.parse>;

export function isDocPath(path: string): boolean {
  return flatDoc.test(path);
}

export function resolveAssetPath(docPath: string, src: string): string | null {
  if (!nestedDoc.test(docPath)) return null;
  const prefix = '../'.repeat(docPath.split('/').length - 1) + 'assets/';
  if (!src.startsWith(prefix)) return null;
  const asset = src.slice(prefix.length);
  if (!asset.split('/').every((segment) => safeAssetSegment.test(segment))) return null;
  return `assets/${asset}`;
}

function imageSources(tokens: Tokens): string[] {
  const sources: string[] = [];
  const walk = (items: Tokens): void => {
    for (const token of items) {
      if (token.type === 'image') {
        const src = token.attrGet('src');
        if (src !== null) sources.push(src);
      }
      if (token.children) walk(token.children);
    }
  };
  walk(tokens);
  return sources;
}

export function extractImageSources(body: string): string[] {
  return imageSources(parser.parse(body, {}));
}

function isDate(value: string): boolean {
  const match = /^(\d{4}-\d\d-\d\d)(?:T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d))?$/u.exec(value);
  if (!match || !Number.isFinite(Date.parse(value))) return false;
  const calendarDay = new Date(`${match[1]}T00:00:00Z`);
  return Number.isFinite(calendarDay.getTime()) && calendarDay.toISOString().slice(0, 10) === match[1];
}

function readMeta(value: unknown): DocMeta {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Frontmatter must be a YAML mapping.');
  }
  const data = value as Record<string, unknown>;
  const text = (key: string, optional = false): string => {
    const field = data[key];
    if (field === undefined && optional) return '';
    if (typeof field !== 'string') throw new Error(`${key} must be a string.`);
    return field.trim();
  };
  const title = text('title');
  const type = text('type');
  if (!title) throw new Error('Title is required.');
  if (type !== 'note' && type !== 'essay' && type !== 'walkthrough') {
    throw new Error('Type must be note, essay, or walkthrough.');
  }
  const createdAt = text('createdAt');
  const updatedAt = text('updatedAt');
  if (!isDate(createdAt) || !isDate(updatedAt)) {
    throw new Error('createdAt and updatedAt must be dates (YYYY-MM-DD or ISO timestamps with a time zone).');
  }
  const tags = data.tags === undefined ? [] : data.tags;
  if (!Array.isArray(tags) || !tags.every((tag) => typeof tag === 'string' && tag.trim().length > 0)) {
    throw new Error('Tags must be a list of nonempty strings.');
  }
  if (data.deleted !== undefined && typeof data.deleted !== 'boolean') {
    throw new Error('deleted must be a boolean.');
  }
  return {
    title, type, createdAt, updatedAt,
    summary: text('summary', true),
    tags: [...new Set(tags.map((tag: string) => tag.trim()))],
    category: text('category', true),
    ...(typeof data.deleted === 'boolean' ? { deleted: data.deleted } : {}),
  };
}

function checkPublishingMeta(meta: DocMeta): void {
  if (meta.type === 'essay' && !meta.summary) throw new Error('Essays require a summary.');
  if (meta.type === 'essay' && meta.tags.length === 0) throw new Error('Essays require at least one tag.');
}

export function validateDocMeta(meta: DocMeta): void {
  checkPublishingMeta(readMeta(meta));
}

export function parseMarkdown(markdown: string): { meta: DocMeta; body: string } {
  const source = markdown.replace(/^\uFEFF/u, '');
  const opening = /^---[\t ]*\r?\n/u.exec(source);
  if (!opening) throw new Error('Missing opening YAML frontmatter delimiter (---).');
  const remainder = source.slice(opening[0].length);
  const closing = /(?:^|(?<=\n))---[\t ]*(?:\r?\n|$)/u.exec(remainder);
  if (!closing) throw new Error('Missing closing YAML frontmatter delimiter (---).');
  const data = load(remainder.slice(0, closing.index), { schema: JSON_SCHEMA });
  return { meta: readMeta(data), body: remainder.slice(closing.index + closing[0].length) };
}

export function serializeMarkdown(meta: DocMeta, body: string): string {
  const normalized = readMeta(meta);
  checkPublishingMeta(normalized);
  const yaml = dump(normalized, { schema: JSON_SCHEMA, noRefs: true, lineWidth: -1 });
  return `---\n${yaml}---\n${body}`;
}

function inlineText(tokens: Tokens): string {
  return tokens.map((token) => {
    switch (token.type) {
      case 'text':
      case 'code_inline':
        return token.content;
      case 'softbreak':
      case 'hardbreak':
        return '\n';
      case 'image':
        return [inlineText(token.children ?? []), token.attrGet('title')].filter(Boolean).join(' ');
      default:
        return '';
    }
  }).join('');
}

function shortSummary(text: string): string {
  const prose = Array.from(text.replace(/\s+/gu, ' ').trim());
  return prose.length > 160 ? `${prose.slice(0, 159).join('').trimEnd()}…` : prose.join('');
}

export function createEntry(path: string, sha: string, markdown: string): DocEntry {
  if (!isDocPath(path)) throw new Error(`Invalid document path: ${path}`);
  const { meta, body } = parseMarkdown(markdown);
  checkPublishingMeta(meta);
  const tokens = parser.parse(body, {});
  const sources = imageSources(tokens);
  const searchable: string[] = [];
  const prose: string[] = [];
  const summary: string[] = [];
  let beforeCode = true;
  let inParagraph = false;
  for (const token of tokens) {
    if (token.type === 'paragraph_open' || token.type === 'paragraph_close') {
      inParagraph = token.type === 'paragraph_open';
    } else if (token.type === 'fence' || token.type === 'code_block') {
      beforeCode = false;
      searchable.push(token.content);
    } else if (token.type === 'md_container_open') {
      const title = token.meta.title as string;
      if (title) {
        searchable.push(title);
        prose.push(title);
      }
    } else if (token.type === 'inline') {
      const text = inlineText(token.children ?? []);
      searchable.push(text);
      prose.push(text);
      if (beforeCode && inParagraph) summary.push(text);
    }
  }
  const proseText = prose.join('\n');
  const han = proseText.match(/\p{Script=Han}/gu)?.length ?? 0;
  const latin = proseText.match(/[\p{Script=Latin}\p{N}][\p{Script=Latin}\p{N}\p{M}]*(?:['’-][\p{Script=Latin}\p{N}][\p{Script=Latin}\p{N}\p{M}]*)*/gu)?.length ?? 0;
  const thumbnail = meta.type === 'walkthrough' ? sources.find((src) => resolveAssetPath(path, src)) : undefined;
  return {
    ...meta, path, sha,
    summary: meta.summary || (meta.type === 'note' ? shortSummary(summary.join(' ')) : ''),
    wordCount: han + latin,
    imageCount: sources.length,
    language: han > 0 ? 'zh' : 'en',
    ...(thumbnail !== undefined ? { thumbnail } : {}),
    searchText: searchable.join('\n').trim(),
  };
}
