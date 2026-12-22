import { afterEach, describe, expect, it, vi } from 'vitest';
import { comparePublished, gitBlobSha, listMarkdownPaths, putBlob, readMarkdown, utf8 } from '../src/core/github';

const repo = { owner: 'owner+name', repo: 'notebook space', branch: 'draft/中文' };
const base = 'a'.repeat(40);
const commit = 'b'.repeat(40);

afterEach(() => vi.unstubAllGlobals());

describe('GitHub Contents client', () => {
  it('encodes each path segment and keeps credentials off redirects and other origins', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ content: { sha: base }, commit: { sha: commit } }));
    vi.stubGlobal('fetch', fetch);
    const result = await putBlob(repo, 'pat-secret', 'docs/中文 #稿.md', utf8.encode('内容✓'), '发布', base);
    expect(result).toEqual({ sha: base, commit });
    const [url, options] = fetch.mock.calls[0]!;
    expect(url).toBe('https://api.github.com/repos/owner%2Bname/notebook%20space/contents/docs/%E4%B8%AD%E6%96%87%20%23%E7%A8%BF.md');
    expect(options).toMatchObject({ method: 'PUT', redirect: 'error', cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
    expect(new Headers(options.headers).get('Authorization')).toBe('Bearer pat-secret');
    const sent = JSON.parse(options.body);
    expect(sent).toMatchObject({ message: '发布', branch: repo.branch, sha: base });
    expect(new TextDecoder().decode(Uint8Array.from(atob(sent.content), (s) => s.charCodeAt(0)))).toBe('内容✓');
    await expect(putBlob(repo, 'pat-secret', 'docs/../outside.md', new Uint8Array(), 'x')).rejects.toThrow('无效');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('reads and verifies Markdown UTF-8 bytes and encodes the ref', async () => {
    const markdown = '# 我的一篇笔记';
    const bytes = utf8.encode(markdown);
    const sha = await gitBlobSha(bytes);
    const fetch = vi.fn().mockResolvedValue(Response.json({
      type: 'file', encoding: 'base64', content: '\n' + btoa(String.fromCharCode(...bytes)) + '\n', sha,
    }));
    vi.stubGlobal('fetch', fetch);
    expect(await readMarkdown(repo, 'pat-secret', 'docs/note.md')).toEqual({ sha, markdown });
    expect(new URL(fetch.mock.calls[0]![0]).searchParams.get('ref')).toBe(repo.branch);
    fetch.mockResolvedValueOnce(new Response(null, { status: 404 }));
    expect(await readMarkdown(repo, 'pat-secret', 'docs/missing.md')).toBeNull();
    fetch.mockResolvedValueOnce(Response.json({ type: 'file', encoding: 'base64', content: 'QQ==', sha }));
    await expect(readMarkdown(repo, 'pat-secret', 'docs/note.md')).rejects.toThrow('版本发生变化');
    expect(await gitBlobSha(utf8.encode('hello\n'))).toBe('ce013625030ba8dba906f756967f9e9ca394464a');
  });

  it('checks ancestry in the publishing-to-index direction without requiring a token', async () => {
    const fetch = vi.fn().mockImplementation(async () => Response.json({ status: 'ahead' }));
    vi.stubGlobal('fetch', fetch);
    expect(await comparePublished(repo, undefined, base, base)).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
    expect(await comparePublished(repo, undefined, base, commit)).toBe(true);
    const [url, options] = fetch.mock.calls[0]!;
    expect(new URL(url).pathname).toContain(`/compare/${base}...${commit}`);
    expect(new Headers(options.headers).has('Authorization')).toBe(false);
    fetch.mockResolvedValueOnce(Response.json({ status: 'diverged' }));
    expect(await comparePublished(repo, 'pat-secret', base, commit)).toBe(false);
    expect(new Headers(fetch.mock.calls[1]![1].headers).get('Authorization')).toBe('Bearer pat-secret');
    expect(await comparePublished(repo, undefined, 'main', commit)).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('lists only safe Markdown blobs from docs and encodes slash-bearing branch names', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ tree: [
      { path: 'docs/z.md', type: 'blob' },
      { path: 'docs/a.md', type: 'blob' },
      { path: 'docs/link.md', type: 'blob', mode: '120000' },
      { path: 'docs/../outside.md', type: 'blob' },
      { path: 'assets/screenshot.md', type: 'blob' },
      { path: 'docs/dir.md', type: 'tree' },
    ] }));
    vi.stubGlobal('fetch', fetch);
    expect(await listMarkdownPaths(repo, 'pat-secret')).toEqual(['docs/a.md', 'docs/z.md']);
    expect(fetch.mock.calls[0]![0]).toContain('/git/trees/draft%2F%E4%B8%AD%E6%96%87?recursive=1');
    fetch.mockResolvedValueOnce(Response.json({ tree: [], truncated: true }));
    await expect(listMarkdownPaths(repo, 'pat-secret')).rejects.toThrow('无法完整读取');
  });
});
