import { createEntry, extractImageSources, isDocPath, parseMarkdown, resolveAssetPath, serializeMarkdown } from './documents';
import type { NotebookStore } from './drafts';
import { deleteBlob, GitHubError, gitBlobSha, putBlob, readBlobSha, readBranchHead, utf8 } from './github';
import type { Attachment, Draft, Overlay, RepoConfig } from './types';

export { comparePublished, readMarkdown } from './github';

export interface PublishJob {
  id: string;
  repository: RepoConfig;
  path: string;
  baseSha?: string;
  markdown: string;
  markdownSha: string;
  images: (Attachment & { sha: string })[];
  startedAt: string;
  /** Recorded only after verifying the published document and its images at this commit. */
  markdownCommit?: string;
}

export class PublishConflictError extends Error {
  constructor(message = 'GitHub 上的文章已被新增、修改或删除。本草稿尚在，请重新打开远端版本并合并后发布。') {
    super(message);
    this.name = 'PublishConflictError';
  }
}

interface Target {
  path: string;
  sha: string;
  baseSha?: string;
  bytes: Uint8Array;
  message: string;
}

interface ImageRef { path: string; sha?: string }

function imagePaths(path: string, body: string): string[] {
  const images = extractImageSources(body).map((src) => {
    const asset = resolveAssetPath(path, src);
    if (!asset) throw new Error('文章只支持指向仓库 assets/ 内的相对图片链接。请移除无效链接或重新插入截图。');
    return asset;
  });
  return [...new Set(images)];
}

async function freezeDraft(draft: Draft, config: RepoConfig): Promise<PublishJob> {
  if (!isDocPath(draft.path)) throw new Error('文章路径无效，应为 docs/ 下的 Markdown 文件。');
  if (draft.baseSha !== undefined && !/^[\da-f]{40}$/i.test(draft.baseSha)) {
    throw new Error('本地文章的 GitHub 版本不完整，请重新打开远端版本后再试。');
  }
  const id = crypto.randomUUID();
  let markdown: string;
  try {
    markdown = serializeMarkdown({ ...draft.meta, updatedAt: new Date().toISOString() }, draft.body);
  } catch (cause) {
    throw new Error('文章信息无效，请检查标题、文档类型、摘要、标签和日期。', { cause });
  }
  const paths = new Set(imagePaths(draft.path, draft.body));
  const seen = new Set<string>();
  const attachments = draft.attachments.filter(({ path }) => {
    // A removed Markdown image is no longer part of the publication. Never upload or track an unreferenced file.
    if (!paths.has(path)) return false;
    if (seen.has(path)) throw new Error(`草稿中有重复的截图路径：${path}`);
    seen.add(path);
    return true;
  });
  const [markdownSha, images] = await Promise.all([
    gitBlobSha(utf8.encode(markdown)),
    Promise.all(attachments.map(async (image) => ({ ...image, sha: await gitBlobSha(new Uint8Array(await image.blob.arrayBuffer())) }))),
  ]);
  return {
    id, repository: { ...config }, path: draft.path, baseSha: draft.baseSha?.toLowerCase(),
    markdown, markdownSha, images, startedAt: new Date().toISOString(),
  };
}

function sameRepo(a: RepoConfig, b: RepoConfig): boolean {
  return a.owner.toLowerCase() === b.owner.toLowerCase() && a.repo.toLowerCase() === b.repo.toLowerCase() && a.branch === b.branch;
}

function pendingRecord(job: PublishJob): Promise<Target> | undefined {
  if (!job.images.length) return;
  const path = `.notebook/pending/${job.id}.json`;
  const bytes = utf8.encode(JSON.stringify({
    version: 1, id: job.id, startedAt: job.startedAt,
    document: { path: job.path, sha: job.markdownSha, baseSha: job.baseSha ?? null },
    images: job.images.map(({ path: imagePath, sha }) => ({ path: imagePath, sha })),
  }, null, 2) + '\n');
  return gitBlobSha(bytes).then((sha) => ({ path, sha, bytes, message: `记录待发布截图：${job.id}` }));
}

function conflictFor(target: Target): PublishConflictError {
  return isDocPath(target.path) ? new PublishConflictError() : new PublishConflictError(
    `GitHub 上的路径已被其他内容占用，不会覆盖现有文件：${target.path}`,
  );
}

async function putIfSafe(config: RepoConfig, token: string, target: Target): Promise<string | undefined> {
  let current = await readBlobSha(config, token, target.path);
  for (let attempt = 0; ; attempt++) {
    if (current === target.sha) return;
    if (current !== (target.baseSha ?? null)) throw conflictFor(target);
    try {
      const result = await putBlob(config, token, target.path, target.bytes, target.message, target.baseSha);
      if (result.sha !== target.sha) throw new GitHubError(null, 'GitHub 返回的写入校验值与草稿不一致。');
      return result.commit;
    } catch (error) {
      if (!(error instanceof GitHubError)) throw error;
      const conflict = error.status === 409 || error.status === 422;
      // No/5xx response may mean the PUT succeeded but its response was lost.
      if (!conflict && error.status !== null && error.status < 500) throw error;
      try { current = await readBlobSha(config, token, target.path); } catch { throw error; }
      if (current === target.sha) return;
      if (current !== (target.baseSha ?? null)) throw conflictFor(target);
      if (!conflict || attempt === 1) throw error;
      // Retry 409/422 at most once, only when the original precondition still holds.
    }
  }
}

async function firstInvalidImage(config: RepoConfig, token: string, refs: ImageRef[], ref = config.branch): Promise<string | undefined> {
  for (const { path, sha } of refs) {
    const current = await readBlobSha(config, token, path, ref);
    if (!current || (sha && sha !== current)) return path;
  }
}

function missingImage(path: string): Error {
  return new Error(`找不到预期的截图：${path}。请重新插入截图或检查仓库中的文件。`);
}

async function completeMarkdown(
  job: PublishJob, config: RepoConfig, token: string, refs: ImageRef[], pending: Target | undefined,
): Promise<string> {
  const checkBase = (sha: string | null) => {
    if (sha !== job.markdownSha && sha !== (job.baseSha ?? null)) throw new PublishConflictError();
  };
  const current = await readBlobSha(config, token, job.path);
  checkBase(current);
  if (current === job.markdownSha) {
    const head = await readBranchHead(config, token);
    const pinned = await readBlobSha(config, token, job.path, head);
    checkBase(pinned);
    if (pinned === job.markdownSha && !await firstInvalidImage(config, token, refs, head)) return head;
  }

  const missingBefore = await firstInvalidImage(config, token, refs.filter((ref) => !ref.sha));
  if (missingBefore) throw missingImage(missingBefore);
  if (pending) await putIfSafe(config, token, pending);
  for (const image of job.images) {
    await putIfSafe(config, token, {
      path: image.path, sha: image.sha, bytes: new Uint8Array(await image.blob.arrayBuffer()),
      message: `添加笔记截图：${image.path}`,
    });
  }

  const missingAfter = await firstInvalidImage(config, token, refs);
  if (missingAfter) throw missingImage(missingAfter);
  const written = await putIfSafe(config, token, {
    path: job.path, sha: job.markdownSha, bytes: utf8.encode(job.markdown), baseSha: job.baseSha,
    message: `发布笔记：${job.path}`,
  });
  const commit = written ?? await readBranchHead(config, token);
  if (!written && await readBlobSha(config, token, job.path, commit) !== job.markdownSha) {
    throw new PublishConflictError();
  }
  const missingAtCommit = await firstInvalidImage(config, token, refs, commit);
  if (missingAtCommit) throw missingImage(missingAtCommit);
  return commit;
}

export async function publishDraft(draft: Draft, config: RepoConfig, token: string, store: NotebookStore): Promise<Overlay> {
  // Use the stored job, never a caller's stale job from another tab or scope.
  const existing = await store.getDraft(draft.id);
  if (!token) {
    if (!existing) await store.saveDraft(draft);
    throw new Error('本机没有写作令牌。草稿仍在，可导出 .md 或在设置中开启写作后重试。');
  }
  const job = existing?.job ?? await store.beginPublish(draft, await freezeDraft(draft, config));
  if (!sameRepo(job.repository, config)) throw new Error('此草稿有其它仓库或分支的未完成发布，请切回原设置再恢复。');
  const entry = createEntry(job.path, job.markdownSha, job.markdown);
  const shaByPath = new Map(job.images.map(({ path, sha }) => [path, sha]));
  const refs = imagePaths(job.path, parseMarkdown(job.markdown).body).map((path) => ({ path, sha: shaByPath.get(path) }));
  const pending = await pendingRecord(job);

  let commit = job.markdownCommit;
  if (!commit) {
    commit = await completeMarkdown(job, config, token, refs, pending);
    await store.recordPublished(draft.id, job.id, commit);
  }
  const images = new Map(job.images.map(({ path, blob, name }) => [path, { path, blob, name }]));
  const referenced = new Set(refs.map(({ path }) => path));
  // A second edit can still reference an image from a delta that Pages has not copied yet.
  if (referenced.size > images.size) {
    for (const previous of await store.listOverlays()) {
      for (const image of previous.images) if (referenced.has(image.path) && !images.has(image.path)) images.set(image.path, image);
    }
  }
  const overlay: Overlay = { entry, markdown: job.markdown, commit, images: [...images.values()] };
  await store.finalizePublish(draft.id, job.id, overlay);
  if (pending) {
    try {
      // Contents DELETE requires this blob SHA, so a changed record cannot be removed.
      await deleteBlob(config, token, pending.path, pending.sha, `完成待发布记录：${job.id}`);
    } catch {
      // The publication is already verified and cached. Leave the intent for manual cleanup.
    }
  }
  return overlay;
}
