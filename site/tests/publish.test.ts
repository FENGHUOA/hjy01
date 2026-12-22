import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openNotebook } from '../src/core/drafts';
import { gitBlobSha, utf8 } from '../src/core/github';
import { PublishConflictError, publishDraft } from '../src/core/publish';
import type { Attachment, Draft } from '../src/core/types';

const repo = { owner: 'alice', repo: 'notebook', branch: 'main' };
const date = '2026-12-22T00:00:00Z';
const attachment = (name: string): Attachment => ({
  path: `assets/2026/test/${name}.png`, name: `${name}.png`, blob: new Blob([name], { type: 'image/png' }),
});
function newDraft(...attachments: Attachment[]): Draft {
  return {
    id: crypto.randomUUID(), path: 'docs/test.md', savedAt: date,
    meta: { title: '实录', type: 'note', summary: '', tags: [], category: '', createdAt: date, updatedAt: date },
    body: '冻结的文章\n' + attachments.map(({ path }) => `![截图](../${path})`).join('\n'), attachments,
  };
}

class FakeGitHub {
  files = new Map<string, { sha: string; bytes: Uint8Array }>();
  writes: { method: string; path: string; sha?: string }[] = [];
  offline = false;
  head = '0'.repeat(40);
  snapshots = new Map<string, typeof this.files>();
  beforePut?: (path: string) => Promise<Response | undefined>;
  afterPut?: (path: string) => void;
  failDelete = false;
  #sequence = 0;

  private snapshot() {
    this.head = (++this.#sequence).toString(16).padStart(40, '0');
    this.snapshots.set(this.head, new Map(this.files));
  }

  async edit(path: string, bytes: Uint8Array) {
    const sha = await gitBlobSha(bytes);
    this.files.set(path, { sha, bytes });
    this.snapshot();
    return sha;
  }

  fetch = vi.fn(async (urlString: string, options: RequestInit) => {
    if (this.offline) throw new TypeError('Offline');
    const url = new URL(urlString);
    expect(url.origin).toBe('https://api.github.com');
    expect(options.redirect).toBe('error');
    expect(new Headers(options.headers).get('Authorization')).toBe('Bearer token');
    if (url.pathname.endsWith('/branches/main')) return Response.json({ commit: { sha: this.head } });
    const route = '/repos/alice/notebook/contents/';
    if (!url.pathname.startsWith(route)) throw new Error('Unexpected route');
    const path = decodeURIComponent(url.pathname.slice(route.length));
    const method = options.method ?? 'GET';
    if (method === 'GET') {
      const ref = url.searchParams.get('ref');
      const file = (ref === repo.branch ? this.files : this.snapshots.get(ref!))?.get(path);
      return file ? Response.json({ type: 'file', sha: file.sha }) : new Response(null, { status: 404 });
    }
    const { content, sha, branch } = JSON.parse(String(options.body));
    expect(branch).toBe(repo.branch);
    this.writes.push({ method, path, sha });
    if (method === 'PUT') {
      const refusal = await this.beforePut?.(path);
      if (refusal) return refusal;
      if (this.files.get(path)?.sha !== sha) return new Response(null, { status: 422 });
      const writtenSha = await this.edit(path, Uint8Array.from(atob(content), (char) => char.charCodeAt(0)));
      this.afterPut?.(path);
      return Response.json({ content: { sha: writtenSha }, commit: { sha: this.head } });
    }
    if (method !== 'DELETE') throw new Error('Unexpected method');
    if (this.failDelete) return new Response(null, { status: 403 });
    if (this.files.get(path)?.sha !== sha) return new Response(null, { status: 409 });
    this.files.delete(path);
    this.snapshot();
    return Response.json({ commit: { sha: this.head } });
  });
}

function setup(draft: Draft) {
  const gh = new FakeGitHub();
  vi.stubGlobal('fetch', gh.fetch);
  const store = openNotebook(crypto.randomUUID());
  return { gh, store, run: (variant = draft) => publishDraft(variant, repo, 'token', store) };
}

afterEach(() => vi.unstubAllGlobals());

describe('resumable publication against a mocked GitHub', () => {
  it('keeps a draft without a token and does not attempt network writes', async () => {
    const draft = newDraft();
    const { gh, store } = setup(draft);
    await expect(publishDraft(draft, repo, '', store)).rejects.toThrow('没有写作令牌');
    expect(await store.getDraft(draft.id)).toMatchObject({ body: draft.body });
    expect(gh.fetch).not.toHaveBeenCalled();
  });

  it('keeps already committed image blobs referenced by a newer local revision', async () => {
    const draft = newDraft(attachment('one'));
    const { gh, store, run } = setup(draft);
    const previous = await run();
    const edit = { ...draft, id: crypto.randomUUID(), baseSha: previous.entry.sha, body: draft.body + '\n\n续写', attachments: [] };
    const next = await run(edit);
    expect(next.images.map(({ path }) => path)).toEqual([draft.attachments[0]!.path]);
    expect(gh.writes.filter(({ path }) => path === draft.attachments[0]!.path)).toHaveLength(1);
    expect((await store.listOverlays())[0]?.entry.sha).toBe(next.entry.sha);
  });
  it.each([409, 422])('re-reads and retries a safe %i once, retaining the original precondition', async (status) => {
    const d = newDraft();
    const { gh, store, run } = setup(d);
    d.baseSha = await gh.edit(d.path, utf8.encode('original'));
    await store.saveDraft(d);
    gh.beforePut = async () => {
      gh.beforePut = undefined;
      return new Response(null, { status });
    };
    const published = await run();
    expect(published.entry.sha).toBe(gh.files.get(d.path)?.sha);
    expect(gh.writes.map(({ sha }) => sha)).toEqual([d.baseSha, d.baseSha]);
    expect(await store.getDraft(d.id)).toBeUndefined();
  });

  it.each([409, 422])('never overwrites a newer edit after a %i', async (status) => {
    const d = newDraft();
    const { gh, store, run } = setup(d);
    d.baseSha = await gh.edit(d.path, utf8.encode('original'));
    await store.saveDraft(d);
    gh.beforePut = async () => {
      await gh.edit(d.path, utf8.encode('concurrent edit'));
      return new Response(null, { status });
    };
    await expect(run()).rejects.toBeInstanceOf(PublishConflictError);
    expect(gh.writes).toHaveLength(1);
    expect(new TextDecoder().decode(gh.files.get(d.path)!.bytes)).toBe('concurrent edit');
    expect((await store.getDraft(d.id))?.job?.baseSha).toBe(d.baseSha);
    expect(await store.listOverlays()).toEqual([]);
  });

  it('does not retry a persistent conflict indefinitely', async () => {
    const d = newDraft();
    const { gh, store, run } = setup(d);
    gh.beforePut = async () => new Response(null, { status: 409 });
    await expect(run()).rejects.toMatchObject({ status: 409 });
    expect(gh.writes).toHaveLength(2);
    expect((await store.getDraft(d.id))?.job).toBeDefined();
  });

  it('freezes hashes in IndexedDB before the very first request, even offline', async () => {
    const d = newDraft(attachment('one'));
    const { gh, store, run } = setup(d);
    gh.fetch.mockImplementationOnce(async () => {
      const stored = (await store.getDraft(d.id))!;
      expect(stored.body).toBe(d.body);
      expect(stored.job?.markdownSha).toBe(await gitBlobSha(utf8.encode(stored.job!.markdown)));
      expect(stored.job?.images[0]?.sha).toBe(await gitBlobSha(utf8.encode('one')));
      throw new TypeError('Offline');
    });
    await expect(run()).rejects.toThrow('检查网络');
    expect(gh.writes).toEqual([]);
    expect(await store.listOverlays()).toEqual([]);
    expect((await store.getDraft(d.id))?.job).toBeDefined();
    await expect(run()).resolves.toHaveProperty('entry.path', d.path);
  });

  it('uses the same marker on resume, skips existing images, and preserves newer local autosaves', async () => {
    const d = newDraft(attachment('one'), attachment('two'));
    const { gh, store, run } = setup(d);
    await store.saveDraft(d);
    gh.beforePut = async (path) => {
      if (path !== d.attachments[1]!.path) return undefined;
      gh.offline = true;
      throw new TypeError('connection dropped');
    };
    await expect(run()).rejects.toThrow('检查网络');
    const job = (await store.getDraft(d.id))!.job!;
    const pendingPath = `.notebook/pending/${job.id}.json`;
    const marker = gh.files.get(pendingPath)!;
    expect(JSON.parse(new TextDecoder().decode(marker.bytes))).toMatchObject({
      document: { path: d.path, sha: job.markdownSha, baseSha: null },
      images: job.images.map(({ path, sha }) => ({ path, sha })),
    });
    expect(gh.files.has(d.path)).toBe(false);
    expect(await store.listOverlays()).toEqual([]);
    expect(gh.writes.map(({ path }) => path)).toEqual([pendingPath, d.attachments[0]!.path, d.attachments[1]!.path]);

    const newer = { ...d, body: '我在离线时继续编辑', attachments: [] };
    await store.saveDraft(newer);
    gh.offline = false;
    gh.beforePut = undefined;
    const overlay = await run(newer);
    expect(overlay.markdown).toContain(d.body);
    expect(overlay.images.map(({ path }) => path)).toEqual(d.attachments.map(({ path }) => path));
    expect(gh.writes.slice(3)).toMatchObject([
      { path: d.attachments[1]!.path, method: 'PUT' }, { path: d.path, method: 'PUT' },
      { path: pendingPath, method: 'DELETE', sha: marker.sha },
    ]);
    expect(gh.files.has(pendingPath)).toBe(false);
    expect((await store.getDraft(d.id))?.body).toBe(newer.body);
    expect((await store.getDraft(d.id))?.baseSha).toBe(job.markdownSha);
    expect((await store.getDraft(d.id))?.job).toBeUndefined();
  });

  it('recovers a Markdown commit whose response was lost without issuing another PUT', async () => {
    const d = newDraft(attachment('one'));
    const { gh, store, run } = setup(d);
    gh.afterPut = (path) => {
      if (path !== d.path) return;
      gh.offline = true;
      throw new TypeError('response dropped after accepted write');
    };
    await expect(run()).rejects.toThrow('检查网络');
    const commit = gh.head;
    const job = (await store.getDraft(d.id))!.job!;
    expect(gh.files.get(d.path)?.sha).toBe(job.markdownSha);
    gh.offline = false;
    gh.afterPut = undefined;
    gh.failDelete = true;
    await expect(run()).resolves.toHaveProperty('commit', commit);
    expect(gh.writes.filter(({ path, method }) => path === d.path && method === 'PUT')).toHaveLength(1);
    expect(gh.files.has(`.notebook/pending/${job.id}.json`)).toBe(true);
    expect(await store.listOverlays()).toHaveLength(1);
  });

  it('refuses to overwrite an immutable image and leaves the intent for recovery', async () => {
    const image = attachment('one');
    const d = newDraft(image);
    const { gh, store, run } = setup(d);
    const foreignSha = await gh.edit(image.path, utf8.encode('another image'));
    await expect(run()).rejects.toBeInstanceOf(PublishConflictError);
    const job = (await store.getDraft(d.id))!.job!;
    expect(gh.files.get(image.path)?.sha).toBe(foreignSha);
    expect(gh.writes).toMatchObject([{ path: `.notebook/pending/${job.id}.json`, method: 'PUT' }]);
    expect(await store.listOverlays()).toEqual([]);
  });

  it('never uploads unreferenced draft attachments or publishes a missing image reference', async () => {
    const d = newDraft(attachment('unreferenced'));
    d.body = '![missing](../assets/unknown.png)';
    const { gh, store, run } = setup(d);
    await expect(run()).rejects.toThrow('找不到预期的截图');
    expect(gh.writes).toEqual([]);
    expect((await store.getDraft(d.id))?.job?.images).toEqual([]);
    await gh.edit('assets/unknown.png', utf8.encode('existing'));
    await expect(run()).resolves.toHaveProperty('images', []);
    expect(gh.writes.map(({ path }) => path)).toEqual([d.path]);
  });
});
