import type { RepoConfig } from './types';

const API = 'https://api.github.com';
const SHA = /^[0-9a-f]{40}$/i;
export const utf8 = new TextEncoder();

export class GitHubError extends Error {
  constructor(readonly status: number | null, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'GitHubError';
  }
}

function messageFor(status: number): string {
  switch (status) {
    case 401: return 'GitHub 凭据无效或已过期，请重新连接。';
    case 403: return 'GitHub 拒绝访问。请检查令牌权限、分支保护规则或 API 限额。';
    case 404: return 'GitHub 上找不到仓库、分支或文件；请检查设置和令牌权限。';
    case 409: return 'GitHub 检测到提交冲突，请重试。';
    case 422: return 'GitHub 无法接受此次变更；请检查分支保护规则或刷新文件版本。';
    case 429: return 'GitHub API 请求过多，请稍后重试。';
    default: return `GitHub 请求失败（${status}），请稍后重试。`;
  }
}

function segment(value: string): string {
  if (!value || value === '.' || value === '..' || /[\x00-\x1f\x7f]/.test(value)) {
    throw new Error('GitHub 仓库、分支或文件路径无效。');
  }
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) =>
    `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

export function isSafePath(path: string): boolean {
  return !/[\\\x00-\x1f\x7f]/.test(path) && path.split('/').every((piece) =>
    piece !== '' && piece !== '.' && piece !== '..',
  );
}

function repository(config: RepoConfig): string {
  return `/repos/${segment(config.owner)}/${segment(config.repo)}`;
}

function contents(config: RepoConfig, path: string): string {
  if (!isSafePath(path)) throw new Error('GitHub 文件路径无效。');
  return `${repository(config)}/contents/${path.split('/').map(segment).join('/')}`;
}

async function request(
  route: string,
  token: string | undefined,
  init: RequestInit = {},
  accept = 'application/vnd.github+json',
): Promise<Response> {
  const url = new URL(route, API);
  if (url.origin !== API) throw new Error('GitHub API 地址无效。');
  try {
    return await fetch(url.href, {
      ...init,
      headers: {
        Accept: accept,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      },
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    });
  } catch {
    throw new GitHubError(null, '无法连接 GitHub。请检查网络后重试；草稿和发布进度仍保存在本地。');
  }
}

function mustSucceed(response: Response): Response {
  if (!response.ok) throw new GitHubError(response.status, messageFor(response.status));
  return response;
}

function invalidResponse(): GitHubError {
  return new GitHubError(null, 'GitHub 返回了无法识别的响应，请重试。');
}

async function json<T>(response: Response): Promise<T> {
  try {
    const result: unknown = await mustSucceed(response).json();
    if (result === null || typeof result !== 'object') throw invalidResponse();
    return result as T;
  } catch (error) {
    if (error instanceof GitHubError) throw error;
    throw invalidResponse();
  }
}

function requireSha(value: unknown): string {
  if (typeof value !== 'string' || !SHA.test(value)) throw invalidResponse();
  return value.toLowerCase();
}

interface FileResponse { type?: string; sha?: string; encoding?: string; content?: string }

function atRef(route: string, ref: string): string {
  return `${route}?${new URLSearchParams({ ref })}`;
}

async function readFile(config: RepoConfig, token: string, path: string, ref: string): Promise<FileResponse | null> {
  const response = await request(atRef(contents(config, path), ref), token, {}, 'application/vnd.github.object+json');
  if (response.status === 404) return null;
  const result = await json<FileResponse>(response);
  if (result.type !== 'file') throw new Error(`GitHub 路径不是文件：${path}`);
  return result;
}

export async function readBlobSha(config: RepoConfig, token: string, path: string, ref = config.branch): Promise<string | null> {
  const result = await readFile(config, token, path, ref);
  return result ? requireSha(result.sha) : null;
}

export async function readMarkdown(config: RepoConfig, token: string, path: string): Promise<{ sha: string; markdown: string } | null> {
  const result = await readFile(config, token, path, config.branch);
  if (!result) return null;
  const sha = requireSha(result.sha);
  let bytes: Uint8Array;
  if (result.encoding === 'base64' && typeof result.content === 'string') {
    try {
      bytes = Uint8Array.from(atob(result.content.replace(/\s/g, '')), (char) => char.charCodeAt(0));
    } catch {
      throw invalidResponse();
    }
  } else if (result.encoding === 'none') {
    // Raw Contents supports larger files, and the hash check below catches branch races.
    const response = mustSucceed(await request(
      atRef(contents(config, path), config.branch), token, {}, 'application/vnd.github.raw+json',
    ));
    try {
      bytes = new Uint8Array(await response.arrayBuffer());
    } catch {
      throw invalidResponse();
    }
  } else {
    throw invalidResponse();
  }
  if (await gitBlobSha(bytes) !== sha) throw new Error('读取时文件版本发生变化，请重新打开。');
  try {
    return { sha, markdown: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } catch {
    throw new Error('Markdown 文件不是有效的 UTF-8 文本。');
  }
}

export async function gitBlobSha(bytes: Uint8Array): Promise<string> {
  const header = utf8.encode(`blob ${bytes.byteLength}\0`);
  const payload = new Uint8Array(header.length + bytes.byteLength);
  payload.set(header);
  payload.set(bytes, header.length);
  const digest = await crypto.subtle.digest('SHA-1', payload);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function base64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(binary);
}

export async function putBlob(
  config: RepoConfig, token: string, path: string, bytes: Uint8Array, message: string, sha?: string,
): Promise<{ sha: string; commit: string }> {
  const response = await request(contents(config, path), token, {
    method: 'PUT',
    body: JSON.stringify({ message, content: base64(bytes), branch: config.branch, ...(sha ? { sha } : {}) }),
  });
  const result = await json<{ content?: { sha?: string }; commit?: { sha?: string } }>(response);
  return { sha: requireSha(result.content?.sha), commit: requireSha(result.commit?.sha) };
}

export async function deleteBlob(config: RepoConfig, token: string, path: string, sha: string, message: string): Promise<void> {
  const response = await request(contents(config, path), token, {
    method: 'DELETE', body: JSON.stringify({ message, sha, branch: config.branch }),
  });
  if (response.status !== 404) mustSucceed(response);
}

export async function readBranchHead(config: RepoConfig, token: string): Promise<string> {
  const result = await json<{ commit?: { sha?: string } }>(await request(
    `${repository(config)}/branches/${segment(config.branch)}`, token,
  ));
  return requireSha(result.commit?.sha);
}

export async function comparePublished(
  config: RepoConfig, token: string | undefined, publishCommit: string, indexCommit: string,
): Promise<boolean> {
  if (!SHA.test(publishCommit) || !SHA.test(indexCommit)) return false;
  if (publishCommit.toLowerCase() === indexCommit.toLowerCase()) return true;
  const response = await request(`${repository(config)}/compare/${publishCommit}...${indexCommit}?per_page=1`, token);
  const result = await json<{ status?: string }>(response);
  return result.status === 'ahead' || result.status === 'identical';
}

export async function listMarkdownPaths(config: RepoConfig, token: string): Promise<string[]> {
  const result = await json<{ truncated?: boolean; tree?: { path?: string; type?: string; mode?: string }[] }>(
    await request(`${repository(config)}/git/trees/${segment(config.branch)}?recursive=1`, token),
  );
  if (result.truncated) throw new Error('GitHub 文件列表过大，无法完整读取回收站。');
  if (!Array.isArray(result.tree)) throw invalidResponse();
  return result.tree.flatMap(({ path, type, mode }) =>
    typeof path === 'string' && type === 'blob' && mode !== '120000' && isSafePath(path) &&
    path.startsWith('docs/') && path.endsWith('.md') ? [path] : [],
  ).sort();
}
