import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { openNotebook } from '../src/core/drafts';
import type { PublishJob } from '../src/core/publish';
import type { Draft, Overlay, PublicIndex } from '../src/core/types';

const stamp = '2026-12-22T10:00:00Z';
const path = 'docs/draft.md';
const sha = 'a'.repeat(40);
const commit = 'b'.repeat(40);
const draft = (): Draft => ({
  id: 'id', path,
  meta: { title: '草稿', type: 'note', category: '', tags: [], summary: '', createdAt: stamp, updatedAt: stamp },
  body: '本地原稿', savedAt: stamp,
  attachments: [{ path: 'assets/screenshot.png', blob: new Blob(['image'], { type: 'image/png' }), name: '截图.png' }],
});
const job = (): PublishJob => ({
  id: crypto.randomUUID(), repository: { owner: 'alice', repo: 'notebook', branch: 'main' },
  path, markdown: 'frozen markdown', markdownSha: sha, images: [], startedAt: stamp,
});
const overlay = (): Overlay => ({
  entry: { ...draft().meta, path, sha, wordCount: 1, imageCount: 0, searchText: '', language: 'zh' },
  markdown: 'frozen markdown', commit, images: draft().attachments,
});

describe('scoped notebook storage', () => {
  it('persists blobs, drafts, overlays and index across connections without crossing scopes', async () => {
    const scope = crypto.randomUUID();
    const one = openNotebook(scope);
    const two = openNotebook(scope);
    const other = openNotebook(scope + '-other');
    const original = draft();
    const index: PublicIndex = { version: 1, commit, entries: [overlay().entry] };
    await one.saveDraft(original);
    await one.putOverlay(overlay());
    await one.putIndex(index);
    const [loaded] = await two.listDrafts();
    expect(loaded).toMatchObject({ id: original.id, body: original.body });
    expect(await loaded!.attachments[0]!.blob.text()).toBe('image');
    expect((await two.listOverlays())[0]!.entry.sha).toBe(sha);
    expect(await two.getIndex()).toEqual(index);
    expect(await other.getDraft(original.id)).toBeUndefined();
    expect(await other.listOverlays()).toEqual([]);
    expect(await other.getIndex()).toBeUndefined();
    await one.deleteDraft(original.id);
    expect(await two.getDraft(original.id)).toBeUndefined();
  });

  it('keeps independently saved drafts and only removes an overlay when its SHA still matches', async () => {
    const store = openNotebook(crypto.randomUUID());
    const original = draft();
    const independent = { ...draft(), id: 'separate', body: '另一份' };
    await store.saveDraft(original);
    await store.saveDraft(independent);
    const frozen = await store.beginPublish(original, job());
    expect((await store.beginPublish(original, job())).id).toBe(frozen.id);
    await store.recordPublished(original.id, 'wrong-job', commit);
    expect((await store.getDraft(original.id))!.job?.markdownCommit).toBeUndefined();
    await store.recordPublished(original.id, frozen.id, commit);
    expect((await store.getDraft(original.id))!.job?.markdownCommit).toBe(commit);
    await store.finalizePublish(original.id, frozen.id, overlay());
    expect((await store.listDrafts()).map(({ id }) => id)).toEqual([independent.id]);
    await store.removeOverlay(path, 'old-sha');
    expect(await store.listOverlays()).toHaveLength(1);
    await store.removeOverlay(path, sha);
    expect(await store.listOverlays()).toEqual([]);
  });

  it('preserves a newer autosave from another tab, regardless of timestamp, and rebases it', async () => {
    const scope = crypto.randomUUID();
    const one = openNotebook(scope);
    const two = openNotebook(scope);
    const original = draft();
    await one.saveDraft(original);
    const frozen = await one.beginPublish(original, job());
    const updated = { ...original, body: '发布期间继续编辑', attachments: [{ ...original.attachments[0]!, blob: new Blob(['other']) }] };
    await two.saveDraft(updated);
    expect((await one.getDraft(original.id))!.job?.id).toBe(frozen.id);
    await one.recordPublished(original.id, frozen.id, commit);
    await one.finalizePublish(original.id, frozen.id, overlay());
    const saved = (await two.getDraft(original.id))!;
    expect(saved.body).toBe(updated.body);
    expect(saved.baseSha).toBe(sha);
    expect(saved.job).toBeUndefined();
    expect(await saved.attachments[0]!.blob.text()).toBe('other');
    expect((await two.listOverlays())[0]!.commit).toBe(commit);
  });
});
