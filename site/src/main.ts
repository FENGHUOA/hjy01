import './styles/base.css';
import './styles/shelf.css';
import './styles/reader.css';
import './styles/editor.css';
import { isDocPath, parseMarkdown, resolveAssetPath } from './core/documents';
import { openNotebook } from './core/drafts';
import { comparePublished, listMarkdownPaths, readMarkdown } from './core/github';
import { mergeIndex } from './core/index-merge';
import { publishDraft } from './core/publish';
import type { DocEntry, DocType, Draft, Overlay, PublicIndex, RepoConfig } from './core/types';
import { draftExits, newDraft, renderEditor, type ActiveEditor } from './views/editor';
import { PAT_URL, renderHome } from './views/home';
import { renderReader } from './views/reader';
import { action, download, el, errorText, external, link, loading, message, safeStorage, saveStorage, shortDate, slugFromPath, TYPE_LABELS } from './views/ui';

type Theme = 'system' | 'light' | 'dark';
const emptyIndex = (): PublicIndex => ({ version: 1, commit: '', entries: [] });
const emptyRepo: RepoConfig = { owner: '', repo: '', branch: 'main' };
const base = new URL('./', document.baseURI);
const scopeKey = `paper-notes:${base.pathname}`;
const siteUrl = (path: string) => new URL(path, base);
const fileUrl = (path: string) => siteUrl(path.split('/').map(encodeURIComponent).join('/')).href;

function configFrom(value: unknown): RepoConfig | null {
  if (!value || typeof value !== 'object') return null;
  const config = value as Partial<RepoConfig>;
  return typeof config.owner === 'string' && /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/u.test(config.owner) &&
    typeof config.repo === 'string' && /^[A-Za-z0-9._-]+$/u.test(config.repo) && config.repo !== '.' && config.repo !== '..' &&
    typeof config.branch === 'string' && /^[A-Za-z0-9._/-]+$/u.test(config.branch) && !config.branch.includes('..') ?
    { owner: config.owner, repo: config.repo, branch: config.branch } : null;
}

function readCachedConfig(): RepoConfig {
  try { return configFrom(JSON.parse(safeStorage(`${scopeKey}:repo`))) ?? emptyRepo; } catch { return emptyRepo; }
}

async function fetchJson(path: string): Promise<unknown> {
  const response = await fetch(siteUrl(path), { cache: 'no-cache', signal: AbortSignal.timeout(10_000) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

function validEntry(value: unknown): value is DocEntry {
  if (!value || typeof value !== 'object') return false;
  const x = value as DocEntry;
  return typeof x.path === 'string' && isDocPath(x.path) && typeof x.title === 'string' && Object.hasOwn(TYPE_LABELS, x.type) &&
    typeof x.summary === 'string' && typeof x.category === 'string' && typeof x.createdAt === 'string' && typeof x.updatedAt === 'string' &&
    typeof x.sha === 'string' && /^[0-9a-f]{40}$/u.test(x.sha) && typeof x.searchText === 'string' && typeof x.language === 'string' &&
    typeof x.wordCount === 'number' && typeof x.imageCount === 'number' && (!x.thumbnail || typeof x.thumbnail === 'string') &&
    Array.isArray(x.tags) && x.tags.every((tag) => typeof tag === 'string');
}

function parseIndex(value: unknown): PublicIndex {
  if (value === null) return emptyIndex();
  if (value && typeof value === 'object') {
    const x = value as PublicIndex;
    if (x.version === 1 && typeof x.commit === 'string' && /^(?:[0-9a-f]{40})?$/u.test(x.commit) && Array.isArray(x.entries) && x.entries.every(validEntry)) return x;
  }
  throw new Error('目录文件格式不对。');
}

function routeOf(hash: string): { page: string; id: string; query: URLSearchParams } {
  const clean = hash.replace(/^#\/?/u, '');
  const marker = clean.indexOf('?');
  const query = new URLSearchParams(marker < 0 ? '' : clean.slice(marker + 1));
  const [page, id = '', ...extra] = (marker < 0 ? clean : clean.slice(0, marker)).split('/');
  try { return { page: extra.length ? 'missing' : page || 'home', id: decodeURIComponent(id), query }; }
  catch { return { page: 'missing', id: '', query }; }
}

function app(root: HTMLElement): void {
  let repo = readCachedConfig();
  let store = openNotebook(`${scopeKey}:${repo.owner}/${repo.repo}:${repo.branch}`);
  let tokenKey = '';
  let token = '';
  let latestIndex = emptyIndex();
  let overlays: Overlay[] = [];
  let drafts: Draft[] = [];
  let indexProblem = false;
  let loadingIndex = true;
  let ready = false;
  let refreshId = 0;
  let renderId = 0;
  let visibleHash = location.hash;
  let editor: ActiveEditor | undefined;
  let readerDispose: (() => void) | undefined;
  let urls = new Map<Blob, string>();
  let shelfHref = '#/';
  let skipGuard = false;
  let transitionInProgress = false;
  let theme = themeValue(safeStorage(`${scopeKey}:theme`));
  let trashBusy = false;
  const systemTheme = matchMedia('(prefers-color-scheme: dark)');
  const head = el('header', 'site-header');
  const notices = el('div', 'site-notices');
  const content = el('main', 'site-main');
  content.id = 'main-content'; content.tabIndex = -1;
  const foot = el('footer', 'site-footer');
  const toasts = el('div', 'toasts');
  toasts.setAttribute('aria-live', 'polite');
  const skip = action('跳到正文', () => content.focus(), 'skip-link');
  foot.append(el('span', '', '纸间杂记'), el('span', '', '字慢慢写，日子慢慢过。'));
  root.replaceChildren(skip, head, notices, content, foot, toasts);
  content.append(loading('正翻开这本笔记…'));

  function themeValue(value: string): Theme { return value === 'light' || value === 'dark' ? value : 'system'; }
  function applyTheme(): void { document.documentElement.dataset.theme = theme === 'system' ? (systemTheme.matches ? 'dark' : 'light') : theme; }
  systemTheme.addEventListener('change', applyTheme);
  applyTheme();

  function notify(text: string, failure = false): void {
    const toast = el('div', `toast${failure ? ' toast--error' : ''}`);
    if (failure) toast.setAttribute('role', 'alert');
    toast.append(el('span', '', text), action('关闭', () => toast.remove(), 'toast-close'));
    toasts.append(toast);
    setTimeout(() => toast.remove(), failure ? 10_000 : 4_000);
  }

  function renderShell(): void {
    const inner = el('div', 'site-header-inner');
    const brand = link('纸间杂记', '#/', 'brand');
    brand.prepend(el('span', 'brand-mark'));
    const nav = el('nav', 'site-nav'); nav.setAttribute('aria-label', '站点导航');
    nav.append(link('笔记', '#/'));
    if (token) nav.append(link('随手记', '#/new'));
    if (token || drafts.length) nav.append(link('草稿', '#/drafts'));
    if (token) nav.append(link('回收站', '#/trash'));
    nav.append(link('设置', '#/settings'));
    const themePick = el('select', 'theme-select');
    themePick.setAttribute('aria-label', '配色主题');
    for (const [value, label] of [['system', '跟随系统'], ['light', '浅色'], ['dark', '深色']]) {
      const choice = el('option', '', label); choice.value = value; themePick.append(choice);
    }
    themePick.value = theme;
    themePick.addEventListener('change', () => {
      theme = themeValue(themePick.value);
      saveStorage(`${scopeKey}:theme`, theme);
      applyTheme();
    });
    inner.append(brand, nav, themePick);
    head.replaceChildren(inner);
    renderNotices();
  }

  function renderNotices(): void {
    notices.replaceChildren();
    if (!token && ready) {
      const line = el('p', 'site-band', '当前为阅读模式。');
      line.append(' ', link('这是我的笔记本', '#/settings'));
      notices.append(line);
    }
    if (!navigator.onLine) {
      const offline = el('p', 'site-band site-band--offline', '现在离线。还可以读已缓存的内容，草稿也会留在这台设备。');
      offline.setAttribute('role', 'status');
      notices.append(offline);
    }
  }

  function setHash(hash: string, alreadySaved = false): void {
    skipGuard = alreadySaved;
    if (location.hash === hash) { void onHashChange(); return; }
    location.hash = hash;
  }

  function assetsFor(path: string, src: string): string | null {
    const asset = resolveAssetPath(path, src);
    if (!asset) return null;
    // Other local deltas may own a fresh attachment reused in this document before Pages catches up.
    const pending = overlays.flatMap((overlay) => overlay.images).find((image) => image.path === asset);
    if (!pending) return fileUrl(asset);
    let url = urls.get(pending.blob);
    if (!url) { url = URL.createObjectURL(pending.blob); urls.set(pending.blob, url); }
    return url;
  }

  function resetReader(): void {
    readerDispose?.(); readerDispose = undefined;
    for (const url of urls.values()) URL.revokeObjectURL(url);
    urls = new Map();
  }

  async function onHashChange(): Promise<void> {
    if (!ready || transitionInProgress) return;
    if (editor && location.hash !== visibleHash) {
      transitionInProgress = true;
      try {
        if (!skipGuard) {
          if (editor.busy() || (editor.shouldWarn() && !confirm('还有未提交的更改。保存草稿并离开这一页？'))) {
            if (editor.busy()) notify('还在处理，请稍等一下。');
            history.replaceState(history.state, '', new URL(visibleHash || '#/', location.href));
            return;
          }
          await editor.flush();
        }
      } catch (error) {
        history.replaceState(history.state, '', visibleHash || '#/');
        notify(errorText(error), true);
        return;
      } finally {
        transitionInProgress = false;
        skipGuard = false;
      }
    }
    skipGuard = false;
    await renderRoute(true);
  }

  function settings(): HTMLElement {
    const page = el('section', 'settings-paper');
    page.append(el('p', 'eyebrow', '只在这台设备'), el('h1', '', '写作设置'));
    page.append(el('p', '', repo.owner ? `目标仓库：${repo.owner}/${repo.repo}（${repo.branch}）` : '还没有设置目标仓库；这里只能阅读与下载已有的本机草稿。'));
    const warning = el('div', 'token-warning');
    warning.append(el('strong', '', '仅供笔记本主人个人自用'),
      el('p', '', '令牌保存在这个浏览器的 localStorage。同源页面或恶意扩展可能读取它；尤其不要和不信任的 GitHub Pages 项目共用域名。请不要在共享设备上保存。'),
      el('p', '', '仅创建 Fine-grained PAT，选择 Only select repositories → 本仓库，Repository permissions 只加 Contents: Read and write。Metadata 自动只读属于正常现象。建议设置较短的过期时间。'),
      el('p', '', '一键清除只退出本机写作模式。如果令牌可能泄露，请立刻在 GitHub 撤销它。'));
    const links = el('div', 'button-row');
    links.append(external('创建 Fine-grained PAT ↗', PAT_URL, 'button'), external('到 GitHub 管理或撤销 ↗', 'https://github.com/settings/personal-access-tokens', 'button'));
    page.append(warning, links);
    const form = el('form', 'settings-form');
    const field = el('label', 'editor-field'); field.append(el('span', 'field-label', 'Fine-grained PAT'));
    const input = el('input'); input.type = 'password'; input.autocomplete = 'off'; input.spellcheck = false;
    input.placeholder = token ? '已保存在本机；粘贴新令牌可替换' : '在这里粘贴令牌';
    input.disabled = !repo.owner;
    field.append(input);
    const buttons = el('div', 'button-row');
    const submit = el('button', 'button primary', '保存，开启写作'); submit.type = 'submit'; submit.disabled = !repo.owner;
    const clear = action('一键清除令牌', () => {
      if (!saveStorage(tokenKey, '')) { notify('浏览器阻止了清除，请在浏览器里清除该站点的数据。', true); return; }
      token = '';
      renderShell(); void renderRoute(false);
      notify('本机令牌已清除。要使旧令牌失效，请到 GitHub 撤销。');
    });
    clear.disabled = !token;
    buttons.append(submit, clear);
    form.append(field, buttons);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const value = input.value.trim();
      if (!/^github_pat_[A-Za-z0-9_]+$/u.test(value)) { notify('请粘贴 GitHub Fine-grained PAT，不要用 Classic Token。', true); return; }
      if (!saveStorage(tokenKey, value)) { notify('浏览器不允许保存令牌，写作模式没有开启。', true); return; }
      token = value; input.value = '';
      renderShell(); void renderRoute(false);
      notify('令牌已保存在本机；保存第一篇时会校验仓库权限。');
    });
    page.append(form);
    return page;
  }

  async function openDraft(draft: Draft, alreadySaved = false): Promise<void> {
    try {
      await store.saveDraft(draft);
      drafts = await store.listDrafts();
      renderShell();
      setHash(`#/draft/${encodeURIComponent(draft.id)}`, alreadySaved);
    } catch (error) { notify(errorText(error), true); }
  }

  function chooseType(): HTMLElement {
    const page = el('section', 'choose-type');
    page.append(el('p', 'eyebrow', '留一页给自己'), el('h1', '', '今天想记点什么？'));
    const grid = el('div', 'card-grid');
    const detail: Record<DocType, string> = {
      note: '一行命令、一段代码、几句提醒。', essay: '慢慢展开，有目录，也有安静的阅读宽度。', walkthrough: '按步骤把截图和说明并排放好。',
    };
    for (const [kind, label] of Object.entries(TYPE_LABELS)) {
      const type = kind as DocType;
      const card = el('article', `doc-card doc-card--${type}`);
      const button = action(`写${label}`, () => { void openDraft(newDraft(type)); }, 'button');
      card.append(el('h2', '', label), el('p', '', detail[type]), button);
      grid.append(card);
    }
    page.append(grid, el('p', 'small-hint', '手头有现成的 .md？先选形态，再把文件拖到编辑器里。'));
    return page;
  }

  function draftShelf(): HTMLElement {
    const page = el('section', 'draft-shelf');
    page.append(el('h1', '', '还没写完的几页'), el('p', '', '草稿只在这个浏览器；清理站点数据前，记得下载一份。'));
    if (!drafts.length) {
      page.append(message('没有待整理的草稿', '写到一半的笔记，就会在这儿等你。', token ? link('随手记点什么', '#/new', 'button') : link('回到笔记', '#/', 'button')));
      return page;
    }
    for (const draft of drafts) {
      const card = el('article', 'local-card');
      card.append(el('h2', '', draft.meta.title || '还没有标题'), el('p', 'small-hint', `${TYPE_LABELS[draft.meta.type]} · ${shortDate(draft.savedAt)}${draft.job ? ' · 上次提交未完成' : ''}`));
      if (token) card.append(link(draft.job ? '恢复并重试' : '接着写', `#/draft/${encodeURIComponent(draft.id)}`, 'button primary'));
      card.append(draftExits(() => draft, repo, notify));
      if (draft.attachments.length) {
        const row = el('div', 'button-row');
        for (const attachment of draft.attachments) row.append(action(`下载图片：${attachment.name}`, () => download(attachment.blob, attachment.path.split('/').pop() ?? attachment.name), 'button quiet'));
        card.append(row);
      }
      if (token && !draft.job) card.append(action('移除此草稿', () => {
        if (!confirm('移除仅保存在本机的这份草稿？')) return;
        void store.deleteDraft(draft.id).then(updateDraftsAndRoute, (error) => notify(errorText(error), true));
      }, 'button quiet'));
      page.append(card);
    }
    return page;
  }

  async function updateDraftsAndRoute(): Promise<void> {
    drafts = await store.listDrafts();
    renderShell();
    if (!editor) await renderRoute(false);
  }

  function acceptPublication(result: Overlay): void {
    overlays = [...overlays.filter((overlay) => overlay.entry.path !== result.entry.path), result];
    notify(result.entry.deleted ? '这一篇先放到了回收站。' : '已写入 GitHub，本机目录现在就能看到。');
    void store.listDrafts().then((result) => { drafts = result; renderShell(); }, () => {});
  }

  async function changeDeletion(path: string, deleted: boolean, button: HTMLButtonElement): Promise<void> {
    if (trashBusy || !token) return;
    if (deleted && !confirm('把这篇移到回收站？它将从公开目录和搜索中移除，但不会抹掉 Git 历史。')) return;
    trashBusy = true;
    button.disabled = true;
    try {
      const live = await readMarkdown(repo, token, path);
      if (!live) throw new Error('仓库中找不到这篇文档。');
      const parsed = parseMarkdown(live.markdown);
      if (Boolean(parsed.meta.deleted) === deleted) { notify(deleted ? '这篇已经在回收站。' : '这篇已经恢复。'); return; }
      const draft: Draft = { ...parsed, id: crypto.randomUUID(), path, baseSha: live.sha, attachments: [], savedAt: new Date().toISOString(), meta: { ...parsed.meta, deleted } };
      await store.saveDraft(draft);
      const result = await publishDraft(draft, repo, token, store);
      acceptPublication(result);
      setHash(deleted ? '#/trash' : `#/doc/${encodeURIComponent(slugFromPath(path))}`);
    } catch (error) {
      notify(`${errorText(error)} 未完成的更改保留在草稿区。`, true);
      try { drafts = await store.listDrafts(); renderShell(); } catch { /* Storage may be the reason for the failure. */ }
    } finally { trashBusy = false; button.disabled = false; }
  }

  async function trashShelf(ticket: number): Promise<void> {
    const page = el('section', 'trash-shelf');
    page.append(el('h1', '', '回收站'), el('p', '', '删掉的笔记暂放在这里，可以恢复。Git 历史不会被抹掉。'));
    const waiting = loading('正在找暂存的笔记…');
    page.append(waiting);
    content.replaceChildren(page);
    const local = overlays.filter((overlay) => overlay.entry.deleted).map(({ entry }) => entry);
    const candidates = new Map(local.map((entry) => [entry.path, entry]));
    let incomplete = false;
    if (navigator.onLine) {
      try {
        const paths = await listMarkdownPaths(repo, token);
        const active = new Set(latestIndex.entries.map((entry) => entry.path));
        const touched = new Set(overlays.map((overlay) => overlay.entry.path));
        const toCheck = paths.filter((path) => isDocPath(path) && (!active.has(path) || indexProblem) && !touched.has(path));
        for (let offset = 0; offset < toCheck.length; offset += 6) {
          if (ticket !== renderId) return;
          const batch = await Promise.allSettled(toCheck.slice(offset, offset + 6).map(async (path) => {
            const file = await readMarkdown(repo, token, path);
            if (!file) return;
            const { meta } = parseMarkdown(file.markdown);
            if (meta.deleted) candidates.set(path, { ...meta, path, sha: file.sha, wordCount: 0, imageCount: 0, language: '', searchText: '' });
          }));
          if (batch.some((item) => item.status === 'rejected')) incomplete = true;
        }
      } catch { incomplete = true; }
    } else incomplete = true;
    if (ticket !== renderId) return;
    waiting.remove();
    if (incomplete) page.append(el('p', 'token-warning', '暂时没取到完整的回收站；下面是已经找到的项目。'));
    if (!candidates.size && !incomplete) page.append(message('回收站还空着', '删除的笔记会放到这里，不会立刻丢掉。'));
    for (const entry of [...candidates.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) {
      const row = el('article', 'local-card');
      const restore = action('恢复到笔记列表', () => { void changeDeletion(entry.path, false, restore); });
      row.append(el('h2', '', entry.title), el('p', 'small-hint', entry.path), restore);
      page.append(row);
    }
  }

  async function showReader(entry: DocEntry, ticket: number): Promise<void> {
    content.replaceChildren(loading('在找这一页…'));
    const buttons = el('div', 'reader-bar button-row');
    buttons.append(link('← 回到笔记', shelfHref, 'button quiet'));
    if (token) {
      buttons.append(link('编辑', `#/edit/${encodeURIComponent(slugFromPath(entry.path))}`, 'button'));
      const remove = action('移到回收站', () => { void changeDeletion(entry.path, true, remove); }, 'button quiet');
      buttons.append(remove);
    }
    try {
      const overlay = overlays.find((item) => item.entry.path === entry.path);
      let text: string;
      if (overlay) text = overlay.markdown;
      else {
        const url = new URL(fileUrl(entry.path));
        url.searchParams.set('v', entry.sha);
        const result = await fetch(url, { cache: 'force-cache', signal: AbortSignal.timeout(12_000) });
        if (!result.ok) throw new Error('正文还没准备好。');
        text = await result.text();
      }
      if (ticket !== renderId) return;
      const view = renderReader(entry, parseMarkdown(text).body, (src) => assetsFor(entry.path, src));
      readerDispose = view.dispose;
      content.replaceChildren(buttons, view.element);
      document.title = `${entry.title} · 纸间杂记`;
    } catch (error) {
      if (ticket === renderId) content.replaceChildren(buttons, message('这一页没翻开', errorText(error), action('再试一次', () => { void renderRoute(false); })));
    }
  }

  async function renderRoute(focus: boolean): Promise<void> {
    const ticket = ++renderId;
    visibleHash = location.hash;
    editor?.dispose(); editor = undefined;
    resetReader();
    document.title = '纸间杂记';
    const route = routeOf(location.hash);
    const missing = () => message('没有找到这一页', '链接可能有误，或这篇笔记还没发布。', link('回到笔记', '#/', 'button'));
    if (focus) { window.scrollTo(0, 0); content.focus({ preventScroll: true }); }
    if (['new', 'edit', 'draft', 'trash'].includes(route.page) && !token) {
      content.replaceChildren(message('当前为阅读模式', '本机没有写作令牌。你可以继续看笔记；主人可在设置里启用写作。', link('回到笔记', '#/', 'button'), link('打开设置', '#/settings', 'button')));
      return;
    }
    const entries = mergeIndex(latestIndex, overlays).entries;
    const path = `docs/${route.id}.md`;
    switch (route.page) {
      case 'home': {
        shelfHref = location.hash || '#/';
        content.replaceChildren(loadingIndex && !entries.length ? loading('正在找笔记…') : renderHome({ entries, query: route.query, writable: Boolean(token), indexProblem,
          resolveImage: (entry, src) => assetsFor(entry.path, src), retry: () => { void refreshIndex(); },
          onFilterUrl: (hash) => { shelfHref = visibleHash = hash; } }));
        break;
      }
      case 'settings': content.replaceChildren(settings()); break;
      case 'new': content.replaceChildren(chooseType()); break;
      case 'drafts': content.replaceChildren(draftShelf()); break;
      case 'trash': await trashShelf(ticket); break;
      case 'doc': {
        const entry = entries.find((item) => item.path === path);
        if (entry) await showReader(entry, ticket);
        else content.replaceChildren(loadingIndex ? loading('正在找这一页…') : indexProblem ? message('目录暂时没取到', '目前没办法确认这篇笔记是否存在。', action('再试一次', () => { void refreshIndex(); })) : missing());
        break;
      }
      case 'draft': {
        content.replaceChildren(loading('正在打开草稿…'));
        try {
          const draft = await store.getDraft(route.id);
          if (ticket !== renderId) return;
          if (!draft) { content.replaceChildren(missing()); break; }
          editor = renderEditor({ draft, store, repo, token, notify, resolveImage: assetsFor,
            onDuplicate: (copy) => openDraft(copy, true),
            onPublished: (result, remaining) => {
              acceptPublication(result);
              if (remaining) { notify('已提交上一版；后来的更改仍在草稿里。'); setHash(`#/draft/${encodeURIComponent(remaining.id)}`, true); }
              else setHash(result.entry.deleted ? '#/trash' : `#/doc/${encodeURIComponent(slugFromPath(result.entry.path))}`, true);
            } });
          content.replaceChildren(editor.element);
        } catch (error) { if (ticket === renderId) content.replaceChildren(message('草稿没打开', errorText(error), link('回到草稿区', '#/drafts', 'button'))); }
        break;
      }
      case 'edit': {
        if (!isDocPath(path)) { content.replaceChildren(missing()); break; }
        content.replaceChildren(loading('正在打开仓库版本…'));
        try {
          const existing = await store.listDrafts();
          if (ticket !== renderId) break;
          const recover = existing.find((draft) => draft.path === path);
          const openLatest = async (): Promise<void> => {
            const overlay = overlays.find((item) => item.entry.path === path);
            const live = navigator.onLine ? await readMarkdown(repo, token, path) : overlay ? { sha: overlay.entry.sha, markdown: overlay.markdown } : null;
            if (ticket !== renderId) return;
            if (!live) { content.replaceChildren(message('还没取到仓库正文', '联网后再打开，已有的本机草稿仍可恢复。', link('查看草稿', '#/drafts', 'button'))); return; }
            await openDraft({ ...parseMarkdown(live.markdown), id: crypto.randomUUID(), path, baseSha: live.sha, attachments: [], savedAt: new Date().toISOString() });
          };
          if (recover) {
            const latest = action('从仓库最新版另开草稿', () => {
              latest.disabled = true;
              void openLatest().catch((error) => notify(errorText(error), true)).finally(() => { latest.disabled = false; });
            });
            content.replaceChildren(message('这一篇已有草稿', '可以从原来停下的地方接着写。若仓库版本有冲突，另开一份，把旧草稿的内容手工合并。',
              link('继续本机草稿', `#/draft/${encodeURIComponent(recover.id)}`, 'button primary'), latest));
          } else await openLatest();
        } catch (error) { if (ticket === renderId) content.replaceChildren(message('暂时不能编辑', errorText(error), link('查看草稿', '#/drafts', 'button'))); }
        break;
      }
      default: content.replaceChildren(missing());
    }
  }

  async function refreshIndex(): Promise<void> {
    const ticket = ++refreshId;
    loadingIndex = true;
    if (!editor && ['home', 'doc'].includes(routeOf(location.hash).page)) void renderRoute(false);
    try {
      const value = await fetchJson('index.json');
      if (ticket !== refreshId) return;
      const index = parseIndex(value);
      if (value !== null || !latestIndex.entries.length) latestIndex = index;
      indexProblem = false;
      if (value !== null) void store.putIndex(index).catch(() => {});
      const confirmed = new Set<string>();
      const snapshot = [...overlays];
      if (index.commit && repo.owner) {
        const exact = new Map(index.entries.map((entry) => [entry.path, entry.sha]));
        for (const overlay of snapshot) {
          if (exact.get(overlay.entry.path) === overlay.entry.sha || !overlay.commit || confirmed.has(overlay.commit)) continue;
          try { if (await comparePublished(repo, token || undefined, overlay.commit, index.commit)) confirmed.add(overlay.commit); } catch { /* A failed comparison must not discard a local update. */ }
          if (ticket !== refreshId) return;
        }
      }
      const merged = mergeIndex(latestIndex, snapshot, confirmed);
      for (const overlay of merged.confirmed) {
        try {
          await store.removeOverlay(overlay.entry.path, overlay.entry.sha);
          overlays = overlays.filter((item) => item.entry.path !== overlay.entry.path || item.entry.sha !== overlay.entry.sha);
        } catch { /* Keeping a redundant local copy is safer than dropping it on write failure. */ }
      }
    } catch { if (ticket === refreshId) indexProblem = true; }
    finally {
      if (ticket === refreshId) {
        loadingIndex = false;
        if (!editor && ['home', 'doc'].includes(routeOf(location.hash).page)) void renderRoute(false);
      }
    }
  }

  addEventListener('hashchange', () => { void onHashChange(); });
  addEventListener('online', () => { renderNotices(); if (ready) void refreshIndex(); });
  addEventListener('offline', renderNotices);
  addEventListener('storage', (event) => {
    if (event.key === tokenKey || event.key === null) {
      token = safeStorage(tokenKey);
      renderShell();
      if (!editor) void renderRoute(false);
      else if (!token) {
        notify('令牌在另一标签页被清除。请保存草稿后离开。', true);
        void editor.flush().then(() => setHash('#/drafts', true), (error) => notify(errorText(error), true));
      }
    }
  });
  addEventListener('beforeunload', (event) => {
    if (editor?.shouldWarn() || editor?.busy()) { event.preventDefault(); event.returnValue = ''; }
  });
  addEventListener('pagehide', () => { if (editor) void editor.flush().catch(() => {}); });

  async function start(): Promise<void> {
    try {
      const config = await fetchJson('site-config.json');
      repo = configFrom(config) ?? emptyRepo;
      saveStorage(`${scopeKey}:repo`, repo.owner ? JSON.stringify(repo) : '');
    } catch { /* Last known public configuration is enough to restore local drafts offline. */ }
    store = openNotebook(`${scopeKey}:${repo.owner}/${repo.repo}:${repo.branch}`);
    tokenKey = `${scopeKey}:pat:${repo.owner}/${repo.repo}`;
    token = repo.owner ? safeStorage(tokenKey) : '';
    const results = await Promise.allSettled([store.getIndex(), store.listOverlays(), store.listDrafts()] as const);
    if (results[0].status === 'fulfilled' && results[0].value) latestIndex = results[0].value;
    if (results[1].status === 'fulfilled') overlays = results[1].value;
    if (results[2].status === 'fulfilled') drafts = results[2].value;
    if (token && results.some((result) => result.status === 'rejected')) notify('浏览器的草稿存储暂时不可用。提交前请先备份。', true);
    ready = true;
    renderShell();
    void renderRoute(false);
    void refreshIndex();
  }
  renderShell();
  void start();
}

app(document.querySelector<HTMLElement>('#app')!);
