import type { DocType, Draft, RepoConfig } from '../core/types';

export const TYPE_LABELS: Record<DocType, string> = { note: '技术笔记', essay: '长文', walkthrough: '截图教程' };

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function action(text: string, onClick: () => void, className = 'button'): HTMLButtonElement {
  const button = el('button', className, text);
  button.type = 'button';
  button.addEventListener('click', onClick);
  return button;
}

export function link(text: string, href: string, className = ''): HTMLAnchorElement {
  const node = el('a', className, text);
  node.href = href;
  return node;
}

export function external(text: string, href: string, className = ''): HTMLAnchorElement {
  const node = link(text, href, className);
  node.target = '_blank';
  node.rel = 'noopener noreferrer';
  return node;
}

export function message(title: string, body: string, ...actions: HTMLElement[]): HTMLElement {
  const item = el('section', 'notice-card');
  item.append(el('h1', '', title), el('p', '', body));
  if (actions.length) {
    const row = el('div', 'button-row');
    row.append(...actions);
    item.append(row);
  }
  return item;
}

export function loading(label: string): HTMLElement {
  const group = el('div', 'loading-state');
  const status = el('p', '', label);
  status.setAttribute('role', 'status');
  const skeletons = el('div', 'skeletons');
  skeletons.setAttribute('aria-hidden', 'true');
  skeletons.append(el('div'), el('div'), el('div'));
  group.append(status, skeletons);
  return group;
}

export function shortDate(date: string): string {
  return date.slice(0, 10).replaceAll('-', '·');
}

export function slugFromPath(path: string): string {
  return path.slice('docs/'.length, -'.md'.length);
}

export function download(blob: Blob, name: string): void {
  const objectUrl = URL.createObjectURL(blob);
  const anchor = link('', objectUrl);
  anchor.download = name;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  // Some mobile browsers start reading the download after the click callback returns.
  setTimeout(() => URL.revokeObjectURL(objectUrl), 30_000);
}

export async function copy(value: string): Promise<void> {
  if (!navigator.clipboard?.writeText) throw new Error('浏览器不支持自动复制，请手动选中链接。');
  await navigator.clipboard.writeText(value);
}

export function pullRequestLink(repo: RepoConfig, draft: Draft): string {
  const target = `docs/${slugFromPath(draft.path)}`;
  const query = new URLSearchParams({ expand: '1', title: draft.meta.title });
  return `https://github.com/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}/compare/${encodeURIComponent(repo.branch)}...${encodeURIComponent(target)}?${query}`;
}

export function safeStorage(key: string): string {
  try { return localStorage.getItem(key) ?? ''; } catch { return ''; }
}
export function saveStorage(key: string, value: string): boolean {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
    return true;
  } catch { return false; }
}
export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : '暂时没成功，请再试一次。';
}
