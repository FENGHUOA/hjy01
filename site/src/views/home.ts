import { highlightParts, searchEntries } from '../core/search';
import type { DocEntry } from '../core/types';
import { action, el, external, link, message, shortDate, slugFromPath, TYPE_LABELS } from './ui';

interface HomeOptions {
  entries: DocEntry[];
  query: URLSearchParams;
  writable: boolean;
  indexProblem: boolean;
  resolveImage(entry: DocEntry, src: string): string | null;
  retry(): void;
  onFilterUrl(hash: string): void;
}
const PAT_URL = 'https://github.com/settings/personal-access-tokens/new';
export { PAT_URL };

function appendHighlights(node: HTMLElement, text: string, query: string): void {
  for (const part of highlightParts(text, query)) {
    node.append(part.hit ? el('mark', '', part.text) : document.createTextNode(part.text));
  }
}

function docCard(entry: DocEntry, snippet: string, query: string, opts: HomeOptions, filter: (key: string, value: string) => void): HTMLElement {
  const card = el('article', `doc-card doc-card--${entry.type}`);
  const head = el('div', 'card-kicker');
  const badge = el('span', `type-badge type-badge--${entry.type}`, TYPE_LABELS[entry.type]);
  head.append(badge);
  if (entry.language) head.append(el('span', 'language-badge', entry.language));
  const title = el('h2');
  const anchor = link('', `#/doc/${encodeURIComponent(slugFromPath(entry.path))}`);
  appendHighlights(anchor, entry.title, query);
  title.append(anchor);
  card.append(head, title);
  if (entry.type === 'walkthrough' && entry.thumbnail) {
    const imgSrc = opts.resolveImage(entry, entry.thumbnail);
    if (imgSrc) {
      const frame = el('div', 'card-photo');
      const img = el('img');
      img.src = imgSrc;
      img.alt = '';
      img.loading = 'lazy';
      img.addEventListener('error', () => frame.remove(), { once: true });
      frame.append(img);
      card.append(frame);
    }
  }
  if (entry.summary || snippet) {
    const summary = el('p', snippet ? 'card-summary match-snippet' : 'card-summary');
    appendHighlights(summary, snippet || entry.summary, query);
    card.append(summary);
  }
  if (entry.tags.length) {
    const tags = el('ul', 'tag-list');
    for (const tag of entry.tags) {
      const li = el('li');
      li.append(action(`#${tag}`, () => filter('tag', tag), 'tag'));
      tags.append(li);
    }
    card.append(tags);
  }
  const footer = el('div', 'card-footer');
  const time = el('time', '', shortDate(entry.updatedAt));
  time.dateTime = entry.updatedAt;
  footer.append(time, el('span', '', entry.type === 'walkthrough' ? `${entry.imageCount} 张图` : `${entry.wordCount} 字`));
  if (entry.category) footer.append(el('span', '', entry.category));
  card.append(footer);
  return card;
}

function selectField(label: string, key: string, options: [string, string][], value: string): HTMLLabelElement {
  const wrap = el('label', 'filter-field');
  const select = el('select');
  select.name = key;
  for (const [id, text] of options) {
    const option = el('option', '', text);
    option.value = id;
    select.append(option);
  }
  if (value && !options.some(([id]) => id === value)) {
    const missing = el('option', '', value);
    missing.value = value;
    select.append(missing);
  }
  select.value = value;
  wrap.append(el('span', 'field-label', label), select);
  return wrap;
}

export function renderHome(opts: HomeOptions): HTMLElement {
  const root = el('div', 'shelf');
  const intro = el('header', 'shelf-intro');
  intro.append(el('p', 'eyebrow', '纸上留痕 · 自用笔记'), el('h1', '', '翻翻笔记'), el('p', '', '把后来还想找得到的东西，放在这里。'));
  root.append(intro);
  if (opts.indexProblem) root.append(message('目录暂时没取到', '网络或 Pages 可能还没准备好；有本机缓存的笔记仍能看。', action('重新加载', opts.retry)));
  if (!opts.entries.length && !opts.indexProblem) {
    const empty = el('section', 'empty-paper');
    const decoration = el('div', 'paper-mark', 'NO. 01');
    decoration.setAttribute('aria-hidden', 'true');
    empty.append(decoration, el('h2', '', '第一页，还空着'), el('p', '', '可以先写一条命令和两三行说明。技术笔记不必很长，有一天还能找得到就好。'));
    const row = el('div', 'button-row');
    if (opts.writable) row.append(link('随手记点什么', '#/new', 'button primary'));
    else row.append(link('查看写作设置', '#/settings', 'button primary'), external('去 GitHub 创建令牌 ↗', PAT_URL, 'button'));
    empty.append(row);
    root.append(empty);
    return root;
  }
  const form = el('form', 'filters');
  form.setAttribute('role', 'search');
  const lookup = el('label', 'search-field');
  lookup.append(el('span', 'sr-only', '搜索笔记'));
  const input = el('input');
  input.type = 'search';
  input.maxLength = 200;
  input.name = 'q';
  input.placeholder = '搜标题、命令，或一行报错…';
  input.value = opts.query.get('q') ?? '';
  lookup.append(input);
  form.append(lookup);
  const sorted = (xs: string[]): [string, string][] => [...new Set(xs.filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN')).map((x) => [x, x]);
  const filterRow = el('div', 'filter-row');
  filterRow.append(
    selectField('形态', 'type', [['', '全部形态'], ...Object.entries(TYPE_LABELS)], opts.query.get('type') ?? ''),
    selectField('分类', 'category', [['', '全部分类'], ...sorted(opts.entries.map((x) => x.category))], opts.query.get('category') ?? ''),
    selectField('标签', 'tag', [['', '全部标签'], ...sorted(opts.entries.flatMap((x) => x.tags))], opts.query.get('tag') ?? ''),
  );
  const selects = [...filterRow.querySelectorAll('select')];
  const result = el('section', 'shelf-result');
  const count = el('p', 'result-count');
  count.setAttribute('role', 'status');
  const cards = el('div', 'card-grid');
  const filter = (key: string, value: string) => {
    const control = selects.find((select) => select.name === key);
    if (control) control.value = value;
    display();
  };
  function display(updateURL = true): void {
    const filters = new URLSearchParams();
    for (const control of [input, ...selects]) if (control.value.trim()) filters.set(control.name, control.value.trim());
    if (updateURL) {
      const hash = `#/${filters.size ? `?${filters}` : ''}`;
      history.replaceState(history.state, '', hash);
      opts.onFilterUrl(hash);
    }
    const q = filters.get('q') ?? '';
    const eligible = opts.entries.filter((entry) => (!filters.has('type') || entry.type === filters.get('type')) &&
      (!filters.has('category') || entry.category === filters.get('category')) && (!filters.has('tag') || entry.tags.includes(filters.get('tag')!)));
    const indexed = q ? searchEntries(eligible, q) : eligible.map((entry) => ({ entry, snippet: '' }));
    count.textContent = `找到 ${indexed.length} 篇${q ? ' · 按相关度排序' : ' · 最近更新在前'}`;
    cards.replaceChildren(...indexed.map(({ entry, snippet }) => docCard(entry, snippet, q, opts, filter)));
    if (!indexed.length) cards.append(message('没翻到这一篇', '试试少写几个字，或者换一个标签。', action('清掉筛选', reset)));
  }
  function reset(): void {
    input.value = '';
    for (const control of selects) control.value = '';
    display();
    input.focus();
  }
  filterRow.append(action('重置', reset, 'button quiet'));
  form.append(filterRow);
  form.addEventListener('submit', (event) => { event.preventDefault(); display(); });
  input.addEventListener('input', () => display());
  filterRow.addEventListener('change', () => display());
  result.append(count, cards);
  root.append(form, result);
  if (opts.entries.length > 500) root.append(el('p', 'small-hint', '笔记已经超过 500 篇；如果搜索开始变慢，可以考虑换成 FlexSearch。'));
  display(false);
  return root;
}

