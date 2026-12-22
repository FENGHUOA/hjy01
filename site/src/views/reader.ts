import { jumpToMarkdownHeading, renderMarkdown } from '../core/markdown';
import type { DocEntry } from '../core/types';

let readerSequence = 0;

function makeButton(label: string, className: string): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = label;
  return button;
}

function visibleArea(element: HTMLElement): { top: number; bottom: number } {
  for (let ancestor = element.parentElement; ancestor && ancestor !== document.body; ancestor = ancestor.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(ancestor).overflowY) && ancestor.scrollHeight > ancestor.clientHeight) {
      const top = ancestor.getBoundingClientRect().top + ancestor.clientTop;
      return { top, bottom: top + ancestor.clientHeight };
    }
  }
  return { top: 0, bottom: window.innerHeight };
}

export function renderReader(entry: DocEntry, markdown: string, resolveImage: (src: string) => string | null): { element: HTMLElement; dispose: () => void } {
  const element = document.createElement('div');
  element.className = 'doc-reader';
  const sequence = ++readerSequence;
  const article = document.createElement('article');
  article.className = 'reader-article';
  article.setAttribute('aria-label', entry.title);
  const prose = renderMarkdown(markdown, resolveImage);
  const toolbar = document.createElement('div');
  toolbar.className = 'reader-toolbar';
  const meter = document.createElement('div');
  meter.className = 'reader-meter';
  const meterLabel = document.createElement('span');
  meterLabel.textContent = '阅读进度';
  const progress = document.createElement('progress');
  progress.max = 100;
  progress.value = 0;
  progress.setAttribute('aria-label', '阅读进度');
  const percentage = document.createElement('span');
  percentage.textContent = '0%';
  percentage.setAttribute('aria-hidden', 'true');
  meter.append(meterLabel, progress, percentage);
  const width = makeButton('窄栏 · 68ch', 'reader-action');
  width.setAttribute('aria-label', '68ch 窄栏');
  width.setAttribute('aria-pressed', 'true');
  width.addEventListener('click', () => {
    const wide = element.classList.toggle('reader-wide');
    width.setAttribute('aria-pressed', String(!wide));
    width.textContent = wide ? '宽栏' : '窄栏 · 68ch';
    schedule();
  });
  toolbar.append(meter, width);
  const heading = document.createElement('header');
  heading.className = 'reader-heading';
  const title = document.createElement('h1');
  title.textContent = entry.title;
  const meta = document.createElement('p');
  const labels = { note: '技术笔记', essay: '长文', walkthrough: '截图教程' };
  meta.textContent = [labels[entry.type], entry.updatedAt?.slice(0, 10), entry.category, ...entry.tags.map((tag) => `#${tag}`)].filter(Boolean).join(' · ');
  heading.append(title, meta);
  if (entry.type !== 'note' && entry.summary) {
    const standfirst = document.createElement('p');
    standfirst.className = 'reader-standfirst';
    standfirst.textContent = entry.summary;
    heading.append(standfirst);
  }
  article.append(toolbar, heading, prose);
  element.append(article);

  const headings = entry.type === 'essay' ? [...prose.querySelectorAll<HTMLElement>('[data-md-heading]')] : [];
  const tocButtons: HTMLButtonElement[] = [];
  let active: HTMLButtonElement | undefined;
  let toggle: HTMLButtonElement | undefined;
  const setTocOpen = (open: boolean) => {
    element.classList.toggle('reader-toc-open', open);
    toggle?.setAttribute('aria-expanded', String(open));
    if (toggle) toggle.textContent = open ? '关闭目录' : '目录';
  };
  if (headings.length) {
    element.classList.add('reader-has-toc');
    const id = `reader-toc-${sequence}`;
    const nav = document.createElement('nav');
    nav.className = 'reader-toc';
    nav.id = id;
    nav.setAttribute('aria-labelledby', `${id}-title`);
    const label = document.createElement('p');
    label.textContent = '文内目录';
    label.className = 'reader-toc-title';
    label.id = `${id}-title`;
    const list = document.createElement('ol');
    const minDepth = Math.min(...headings.map((heading) => Number(heading.tagName.slice(1))));
    for (const heading of headings) {
      const item = document.createElement('li');
      const depth = Math.min(Number(heading.tagName.slice(1)) - minDepth, 3);
      const jump = makeButton(heading.dataset.mdHeading ?? '章节', `reader-toc-link reader-toc-indent-${depth}`);
      jump.addEventListener('click', () => {
        setTocOpen(false);
        jumpToMarkdownHeading(heading);
        schedule();
      });
      tocButtons.push(jump);
      item.append(jump);
      list.append(item);
    }
    nav.append(label, list);
    toggle = makeButton('目录', 'reader-action reader-toc-toggle');
    toggle.setAttribute('aria-controls', id);
    toggle.setAttribute('aria-expanded', 'false');
    toggle.addEventListener('click', () => {
      const open = !element.classList.contains('reader-toc-open');
      setTocOpen(open);
      if (open) (active ?? tocButtons[0]).focus();
    });
    element.append(toggle, nav);
  }

  let frame: number | null = null;
  let disposed = false;
  function update() {
    frame = null;
    if (disposed || !element.isConnected) return;
    const { top, bottom } = visibleArea(prose);
    const body = prose.getBoundingClientRect();
    const offset = Math.min(120, (bottom - top) / 3);
    const start = top + offset;
    const scrollLength = body.height - (bottom - start);
    const reading = body.bottom <= bottom ? 100 : scrollLength > 0
      ? Math.max(0, Math.min(100, Math.round((start - body.top) / scrollLength * 100))) : 0;
    if (progress.value !== reading) {
      progress.value = reading;
      percentage.textContent = `${reading}%`;
    }
    let current = -1;
    for (let i = 0; i < headings.length; i++) {
      if (headings[i].getBoundingClientRect().top <= start) current = i;
      else break;
    }
    const next = tocButtons[current];
    if (active !== next) {
      active?.removeAttribute('aria-current');
      next?.setAttribute('aria-current', 'location');
      active = next;
    }
  }
  function schedule() {
    if (!disposed && frame === null) frame = window.requestAnimationFrame(update);
  }
  function onKey(event: KeyboardEvent) {
    if (event.key === 'Escape' && element.classList.contains('reader-toc-open')) {
      setTocOpen(false);
      toggle?.focus();
    }
  }
  function onOutside(event: Event) {
    if (!element.classList.contains('reader-toc-open')) return;
    if (event.target instanceof Node && !element.querySelector('.reader-toc')?.contains(event.target) && !toggle?.contains(event.target)) {
      setTocOpen(false);
    }
  }
  window.addEventListener('scroll', schedule, { capture: true, passive: true });
  window.addEventListener('resize', schedule, { passive: true });
  prose.addEventListener('load', schedule, true);
  if (headings.length) {
    element.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onOutside);
  }
  const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(schedule);
  observer?.observe(prose);
  schedule();

  return {
    element,
    dispose: () => {
      disposed = true;
      if (frame !== null) window.cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule, true);
      window.removeEventListener('resize', schedule);
      prose.removeEventListener('load', schedule, true);
      element.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onOutside);
      observer?.disconnect();
      const dialog = prose.querySelector<HTMLDialogElement>('.md-lightbox');
      if (dialog?.open) dialog.close?.();
      dialog?.remove();
    },
  };
}
