import MarkdownIt from 'markdown-it';
import DOMPurify from 'dompurify';
import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import python from 'highlight.js/lib/languages/python';
import go from 'highlight.js/lib/languages/go';
import javascript from 'highlight.js/lib/languages/javascript';
import typescript from 'highlight.js/lib/languages/typescript';
import yaml from 'highlight.js/lib/languages/yaml';
import json from 'highlight.js/lib/languages/json';
import sql from 'highlight.js/lib/languages/sql';
import nginx from 'highlight.js/lib/languages/nginx';
import { registerDocumentContainers } from './documents';

const languages = { bash, python, go, javascript, typescript, yaml, json, sql, nginx };
for (const [name, language] of Object.entries(languages)) hljs.registerLanguage(name, language);

const aliases = new Map([
  ['sh', 'bash'], ['shell', 'bash'], ['zsh', 'bash'], ['shellscript', 'bash'],
  ['py', 'python'], ['golang', 'go'], ['js', 'javascript'], ['jsx', 'javascript'],
  ['ts', 'typescript'], ['tsx', 'typescript'], ['yml', 'yaml'], ['jsonc', 'json'],
  ['postgres', 'sql'], ['postgresql', 'sql'], ['mysql', 'sql'], ['nginx-conf', 'nginx'],
]);
const terminalLabels = new Set(['console', 'terminal', 'shell-session', 'bash-session']);
const outputLabels = new Set(['output', 'console-output', 'stdout']);
const errorLabels = new Set(['error', 'stack', 'stacktrace', 'traceback', 'stderr']);
const markdown = new MarkdownIt({ html: false, linkify: false });

interface ImageSpec { src: string; alt: string; title: string }
interface CodeSpec { source: string; label: string }
interface RenderEnv { images: ImageSpec[]; code: CodeSpec[] }

// Neither image URLs nor highlighted text are given directly to an HTML sink.
markdown.renderer.rules.image = (tokens, index, options, env: RenderEnv, renderer) => {
  const token = tokens[index];
  const slot = env.images.push({
    src: token.attrGet('src') ?? '',
    alt: renderer.renderInlineAsText(token.children ?? [], options, env),
    title: token.attrGet('title') ?? '',
  }) - 1;
  return `<span class="md-image-slot" data-md-slot="${slot}"></span>`;
};
function codeSlot(source: string, label: string, env: RenderEnv): string {
  const slot = env.code.push({ source: source.replace(/\n$/, ''), label }) - 1;
  return `<div class="md-code-slot" data-md-slot="${slot}"></div>\n`;
}
markdown.renderer.rules.fence = (tokens, index, _options, env: RenderEnv) =>
  codeSlot(tokens[index].content, tokens[index].info.trim().split(/\s/, 1)[0].toLowerCase(), env);
markdown.renderer.rules.code_block = (tokens, index, _options, env: RenderEnv) =>
  codeSlot(tokens[index].content, '', env);

for (const tag of ['th_open', 'td_open']) {
  markdown.renderer.rules[tag] = (tokens, index, options, _env, renderer) => {
    const token = tokens[index];
    const align = /^text-align:(left|center|right)$/.exec(token.attrGet('style') ?? '');
    if (token.attrs) token.attrs = token.attrs.filter(([key]) => key !== 'style');
    if (align) token.attrSet('class', `md-align-${align[1]}`);
    if (tag === 'th_open') token.attrSet('scope', 'col');
    return renderer.renderToken(tokens, index, options);
  };
}

markdown.core.ruler.after('inline', 'md_tasks', (state) => {
  for (let index = 2; index < state.tokens.length; index++) {
    const inline = state.tokens[index];
    const paragraph = state.tokens[index - 1];
    const item = state.tokens[index - 2];
    const first = inline.children?.[0];
    if (inline.type !== 'inline' || paragraph.type !== 'paragraph_open' || item.type !== 'list_item_open' || first?.type !== 'text') continue;
    const task = /^\[([ xX])\](?:[\t ]+|$)/.exec(first.content);
    if (!task) continue;
    item.attrJoin('class', 'md-task');
    first.content = first.content.slice(task[0].length);
    const checkbox = new state.Token('md_task_checkbox', '', 0);
    checkbox.meta = task[1] !== ' ';
    inline.children?.unshift(checkbox);
  }
});
markdown.renderer.rules.md_task_checkbox = (tokens, index) => tokens[index].meta
  ? '<input type="checkbox" disabled checked aria-label="已完成"> '
  : '<input type="checkbox" disabled aria-label="未完成"> ';

registerDocumentContainers(markdown);
markdown.renderer.rules.md_container_open = (tokens, index) => {
  const { kind, title } = tokens[index].meta as { kind: string; title: string };
  const className = kind === 'figure' ? 'md-figure-pair' : kind === 'compare' ? 'md-compare' : 'md-step';
  return `<section class="${className}">\n${title ? `<p class="md-block-title">${markdown.utils.escapeHtml(title)}</p>\n` : ''}`;
};
markdown.renderer.rules.md_container_close = () => '</section>\n';

const safeTags = [
  'a', 'blockquote', 'br', 'code', 'del', 'div', 'em', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr',
  'input', 'li', 'ol', 'p', 'section', 'span', 'strong', 'table', 'tbody', 'td', 'th', 'thead', 'tr', 'ul',
];
const urlWhitespace = /[\u0000- \u007f\\]/u;
const scheme = /^[a-z][a-z0-9+.-]*:/i;

function resolveUrl(value: string): URL | null {
  if (!value || urlWhitespace.test(value)) return null;
  try { return new URL(value, window.location.href); }
  catch { return null; }
}

function isLocalImagePath(src: string): boolean {
  return !!src && !urlWhitespace.test(src) && !scheme.test(src) && !src.startsWith('//') && !/^[#?]/.test(src);
}

function imageUrl(src: string, resolveImage: (src: string) => string | null): string | null {
  if (!isLocalImagePath(src)) return null;
  try {
    const resolved = resolveImage(src);
    const safe = resolved ? resolveUrl(resolved) : null;
    if (!safe || safe.origin !== window.location.origin || safe.username || safe.password) return null;
    return ['blob:', 'http:', 'https:'].includes(safe.protocol) ? safe.href : null;
  } catch { return null; }
}

function button(label: string, className: string): HTMLButtonElement {
  const control = document.createElement('button');
  control.type = 'button';
  control.className = className;
  control.textContent = label;
  return control;
}

// Preserve the browser's native dialog focus trap and Escape behavior.
function showImage(root: HTMLElement, src: string, alt: string, caption: string, opener: HTMLButtonElement): void {
  if (root.querySelector('.md-lightbox')) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'md-lightbox';
  dialog.setAttribute('aria-label', alt || caption || '图片预览');
  const close = button('关闭', 'md-lightbox-close');
  close.autofocus = true;
  const image = document.createElement('img');
  image.alt = alt;
  image.referrerPolicy = 'no-referrer';
  image.src = src;
  const figure = document.createElement('figure');
  figure.append(image);
  if (caption) {
    const text = document.createElement('figcaption');
    text.textContent = caption;
    figure.append(text);
  }
  dialog.append(close, figure);
  const dismiss = () => {
    dialog.remove();
    opener.focus({ preventScroll: true });
  };
  const closeDialog = () => { if (typeof dialog.close === 'function') dialog.close(); else dismiss(); };
  dialog.addEventListener('close', dismiss, { once: true });
  close.addEventListener('click', closeDialog);
  dialog.addEventListener('click', (event) => { if (event.target === dialog) closeDialog(); });
  root.append(dialog);
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else { dialog.open = true; close.focus(); }
}

function replaceImage(slot: HTMLElement, spec: ImageSpec, root: HTMLElement, resolveImage: (src: string) => string | null): void {
  const url = imageUrl(spec.src, resolveImage);
  let display: HTMLElement;
  if (url) {
    const image = document.createElement('img');
    image.alt = spec.alt;
    image.loading = 'lazy';
    image.decoding = 'async';
    image.referrerPolicy = 'no-referrer';
    image.src = url;
    if (slot.closest('a, button')) display = image;
    else {
      const zoom = button('', 'md-image-view');
      zoom.setAttribute('aria-label', spec.alt ? `查看大图：${spec.alt}` : '查看大图');
      zoom.setAttribute('aria-haspopup', 'dialog');
      zoom.append(image);
      zoom.addEventListener('click', () => showImage(root, url, spec.alt, spec.title, zoom));
      display = zoom;
    }
  } else {
    display = document.createElement('span');
    display.className = 'md-image-unavailable';
    display.textContent = spec.alt ? `图片不可用：${spec.alt}` : '图片不可用';
  }
  const paragraph = slot.parentElement;
  if (paragraph?.tagName === 'P' && paragraph.children.length === 1 && !paragraph.textContent?.trim()) {
    const figure = document.createElement('figure');
    figure.className = 'md-figure';
    figure.append(display);
    if (spec.title) {
      const caption = document.createElement('figcaption');
      caption.textContent = spec.title;
      figure.append(caption);
    }
    paragraph.replaceWith(figure);
  } else {
    if (spec.title) display.title = spec.title;
    slot.replaceWith(display);
  }
}

function colorizedLines(source: string, language: string): DocumentFragment[] {
  const plain = () => source.split('\n').map((text) => {
    const line = document.createDocumentFragment();
    line.append(text);
    return line;
  });
  if (!Object.hasOwn(languages, language) || source.length > 24_000) return plain();
  let highlighted: DocumentFragment | null;
  try {
    highlighted = DOMPurify.sanitize(hljs.highlight(source, { language, ignoreIllegals: true }).value, {
      ALLOWED_TAGS: ['span'], ALLOWED_ATTR: ['class'], ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false,
      RETURN_DOM_FRAGMENT: true,
    });
  } catch { return plain(); }
  if (!highlighted) return plain();
  const lines = [document.createDocumentFragment()];
  const visit = (node: Node, css: readonly string[]) => {
    if (node instanceof Text) {
      node.data.split('\n').forEach((piece, i) => {
        if (i) lines.push(document.createDocumentFragment());
        if (!piece) return;
        let parent: DocumentFragment | HTMLSpanElement = lines[lines.length - 1];
        for (const className of css) {
          const span = document.createElement('span');
          span.className = className;
          parent.append(span);
          parent = span;
        }
        parent.append(piece);
      });
    } else {
      const className = node instanceof HTMLSpanElement ? node.className : '';
      const next = className ? [...css, className] : css;
      node.childNodes.forEach((child) => visit(child, next));
    }
  };
  visit(highlighted, []);
  return lines;
}

interface TranscriptLine { kind: 'command' | 'rationale' | 'output'; code: string; prompt?: string; explanation?: string }

function shellComment(line: string): number {
  let quote = '';
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '\\' && quote !== "'") { i++; continue; }
    if (quote) { if (char === quote) quote = ''; continue; }
    if (char === '"' || char === "'" || char === '`') quote = char;
    else if (char === '#' && /\s/.test(line[i - 1] ?? ' ') && /\s/.test(line[i + 1] ?? ' ')) return i;
  }
  return -1;
}

function parseTranscript(source: string): TranscriptLine[] {
  let continuing = false;
  return source.split('\n').map((line) => {
    const rationale = /^\s*(?:##[\t ]+|#[\t ]*(?:note|说明|原因)\s*[:：]\s*)(.*)$/i.exec(line);
    if (rationale && !continuing) return { kind: 'rationale', code: rationale[1] };
    const prompt = /^\s*([$#])[\t ]+(.*)$/.exec(line);
    if (!prompt && !continuing) return { kind: 'output', code: line };
    const command = prompt ? prompt[2] : line;
    const at = shellComment(command);
    const code = at < 0 ? command : command.slice(0, at).trimEnd();
    continuing = /(?:^|[^\\])(?:\\\\)*\\$/.test(code);
    return { kind: 'command', code, prompt: prompt?.[1], explanation: at < 0 ? undefined : command.slice(at + 1).trim() };
  });
}

async function copyText(text: string): Promise<void> {
  if (typeof navigator.clipboard?.writeText === 'function') {
    await navigator.clipboard.writeText(text);
    return;
  }
  const field = document.createElement('textarea');
  field.className = 'md-copy-field';
  field.value = text;
  field.readOnly = true;
  const focused = document.activeElement;
  document.body.append(field);
  field.select();
  try {
    if (!document.execCommand?.('copy')) throw new Error('Clipboard unavailable');
  } finally {
    field.remove();
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  }
}

function renderCode({ source, label }: CodeSpec): HTMLElement {
  const terminal = terminalLabels.has(label);
  const language = terminal ? 'bash' : aliases.get(label) ?? label;
  const error = errorLabels.has(label);
  const output = outputLabels.has(label);
  const parsed = language === 'bash' && label !== 'shellscript' ? parseTranscript(source) : [];
  const transcript = terminal || parsed.some(({ kind }) => kind === 'command') ? parsed : null;
  const frame = document.createElement('section');
  frame.className = `md-code${error ? ' md-code-error' : ''}${transcript ? ' md-code-terminal' : ''}`;
  const header = document.createElement('header');
  header.className = 'md-code-header';
  const title = document.createElement('span');
  title.className = 'md-code-title';
  title.textContent = error ? '错误堆栈' : output ? '输出' : transcript ? '命令' : Object.hasOwn(languages, language) ? language : '代码';
  const count = transcript?.length ?? source.split('\n').length;
  const status = document.createElement('span');
  status.className = 'md-code-status';
  status.setAttribute('role', 'status');
  const copyable = transcript ? transcript.filter(({ kind }) => kind === 'command').map(({ code }) => code).join('\n') : source;
  const copy = button(transcript ? '复制命令' : '复制', 'md-code-action');
  copy.disabled = !copyable;
  copy.addEventListener('click', async () => {
    status.textContent = '';
    try {
      await copyText(copyable);
      status.textContent = '已复制';
    } catch { status.textContent = '无法复制，请手动选择'; }
  });
  const fold = button('折叠', 'md-code-action');
  fold.setAttribute('aria-expanded', 'true');
  const scroller = document.createElement('div');
  scroller.className = 'md-code-scroll';
  scroller.tabIndex = 0;
  scroller.setAttribute('role', 'region');
  scroller.setAttribute('aria-label', title.textContent);
  const pre = document.createElement('pre');
  const code = document.createElement('code');
  const sourceLines = colorizedLines(transcript ? transcript.map((line) => line.kind === 'command' ? line.code : '').join('\n') : source, language);
  for (let i = 0; i < count; i++) {
    const line = document.createElement('span');
    line.className = 'md-code-line';
    const item = transcript?.[i];
    if (item?.prompt) {
      const prompt = document.createElement('span');
      prompt.className = 'md-code-prompt';
      prompt.textContent = `${item.prompt} `;
      line.append(prompt);
    }
    if (item && item.kind !== 'command') {
      line.classList.add(`md-code-${item.kind}`);
      line.append(item.code);
    } else if (sourceLines[i]) line.append(sourceLines[i]);
    if (item?.explanation) {
      const note = document.createElement('span');
      note.className = 'md-code-rationale';
      note.textContent = ` # ${item.explanation}`;
      line.append(note);
    }
    code.append(line);
  }
  fold.addEventListener('click', () => {
    scroller.hidden = !scroller.hidden;
    fold.textContent = scroller.hidden ? `展开 · ${count} 行` : '折叠';
    fold.setAttribute('aria-expanded', String(!scroller.hidden));
  });
  header.append(title, status, copy, fold);
  pre.append(code);
  scroller.append(pre);
  frame.append(header, scroller);
  return frame;
}

let documentSequence = 0;

function headingSlug(value: string): string {
  return value.normalize('NFKC').toLowerCase().trim().replace(/[^\p{Letter}\p{Number}\p{Mark}_-]+/gu, '-')
    .replace(/^-+|-+$/g, '') || 'section';
}

export function jumpToMarkdownHeading(heading: HTMLElement): void {
  heading.focus({ preventScroll: true });
  heading.scrollIntoView?.({ block: 'start' });
}

function installHeadingAnchors(root: HTMLElement): Map<string, HTMLElement> {
  const bySlug = new Map<string, HTMLElement>();
  const prefix = `md-${++documentSequence}-`;
  for (const heading of root.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')) {
    const label = heading.textContent?.trim() || '章节';
    const base = headingSlug(label);
    let slug = base;
    let n = 2;
    while (bySlug.has(slug)) slug = `${base}-${n++}`;
    heading.id = `${prefix}${slug}`;
    heading.tabIndex = -1;
    heading.dataset.mdHeading = label;
    bySlug.set(slug, heading);
    const anchor = button('¶', 'md-heading-jump');
    anchor.setAttribute('aria-label', `跳至：${label}`);
    anchor.addEventListener('click', () => jumpToMarkdownHeading(heading));
    heading.append(anchor);
  }
  return bySlug;
}

function validateAnchors(root: HTMLElement, headings: Map<string, HTMLElement>): void {
  for (const anchor of root.querySelectorAll('a')) {
    const value = anchor.getAttribute('href') ?? '';
    if (value.startsWith('#')) {
      let fragment = value.slice(1);
      try { fragment = decodeURIComponent(fragment); } catch { /* Leave malformed fragments unmatched. */ }
      const heading = fragment ? headings.get(fragment) ?? headings.get(headingSlug(fragment)) : undefined;
      if (heading) {
        const jump = button('', 'md-inline-jump');
        jump.title = anchor.title;
        jump.append(...anchor.childNodes);
        jump.addEventListener('click', () => jumpToMarkdownHeading(heading));
        anchor.replaceWith(jump);
        continue;
      }
    } else {
      const url = resolveUrl(value);
      if (url && ['http:', 'https:', 'mailto:'].includes(url.protocol) && !url.username && !url.password) {
        // Absolute assignment avoids any influence from a host page's <base>.
        anchor.href = url.href;
        anchor.rel = 'noreferrer noopener';
        continue;
      }
    }
    anchor.replaceWith(...anchor.childNodes);
  }
}

function layoutContainers(root: HTMLElement): void {
  let stepNumber = 0;
  for (const section of root.querySelectorAll<HTMLElement>('.md-step')) {
    const label = document.createElement('span');
    label.className = 'md-step-number';
    label.textContent = `步骤 ${++stepNumber}`;
    section.prepend(label);
  }
  for (const section of root.querySelectorAll<HTMLElement>('.md-compare')) {
    const sections = Array.from(section.children).filter((child) => child.tagName === 'H3');
    if (sections.length !== 2) continue;
    const grid = document.createElement('div');
    grid.className = 'md-compare-grid';
    const first = document.createElement('div');
    const second = document.createElement('div');
    first.className = second.className = 'md-compare-side';
    section.insertBefore(grid, sections[0]);
    let current: Element | null = sections[0];
    let target = first;
    while (current) {
      const next: Element | null = current.nextElementSibling;
      if (current === sections[1]) target = second;
      target.append(current);
      current = next;
    }
    grid.append(first, second);
  }
  for (const section of root.querySelectorAll<HTMLElement>('.md-figure-pair')) {
    const body = Array.from(section.children).filter((child) => !child.classList.contains('md-block-title'));
    if (body.length !== 2 || !body.every((child) => child.tagName === 'FIGURE')) continue;
    const grid = document.createElement('div');
    grid.className = 'md-figure-grid';
    grid.append(...body);
    section.append(grid);
    const caption = section.querySelector(':scope > .md-block-title');
    if (caption) section.append(caption);
  }
}

export function renderMarkdown(body: string, resolveImage: (src: string) => string | null): HTMLElement {
  const root = document.createElement('div');
  root.className = 'md-content';
  const env: RenderEnv = { images: [], code: [] };
  const clean = DOMPurify.sanitize(markdown.render(body, env), {
    ALLOWED_TAGS: safeTags,
    ALLOWED_ATTR: ['aria-label', 'checked', 'class', 'data-md-slot', 'disabled', 'href', 'scope', 'start', 'title', 'type'],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    RETURN_DOM_FRAGMENT: true,
  });
  if (clean) root.append(clean);
  // Links must be validated before installing interactive image/view controls.
  const headings = installHeadingAnchors(root);
  validateAnchors(root, headings);
  for (const slot of root.querySelectorAll<HTMLElement>('.md-image-slot')) {
    const spec = env.images[Number(slot.dataset.mdSlot)];
    if (spec) replaceImage(slot, spec, root, resolveImage);
  }
  for (const slot of root.querySelectorAll<HTMLElement>('.md-code-slot')) {
    const spec = env.code[Number(slot.dataset.mdSlot)];
    if (spec) slot.replaceWith(renderCode(spec));
  }
  for (const table of root.querySelectorAll('table')) {
    const scroller = document.createElement('div');
    scroller.className = 'md-table-scroll';
    scroller.tabIndex = 0;
    scroller.setAttribute('role', 'region');
    scroller.setAttribute('aria-label', '表格');
    table.replaceWith(scroller);
    scroller.append(table);
  }
  layoutContainers(root);
  return root;
}
