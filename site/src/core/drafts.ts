import type { Draft, Overlay, PublicIndex } from './types';
import type { PublishJob } from './publish';

export interface NotebookStore {
  saveDraft(draft: Draft): Promise<void>;
  getDraft(id: string): Promise<Draft | undefined>;
  listDrafts(): Promise<Draft[]>;
  deleteDraft(id: string): Promise<void>;
  putOverlay(overlay: Overlay): Promise<void>;
  listOverlays(): Promise<Overlay[]>;
  removeOverlay(path: string, sha: string): Promise<void>;
  getIndex(): Promise<PublicIndex | undefined>;
  putIndex(index: PublicIndex): Promise<void>;
  beginPublish(draft: Draft, job: PublishJob): Promise<PublishJob>;
  recordPublished(draftId: string, jobId: string, commit: string): Promise<void>;
  finalizePublish(draftId: string, jobId: string, overlay: Overlay): Promise<void>;
}

interface StoredDraft {
  draft: Draft;
  revision: string;
  frozenRevision?: string;
  priorOverlayCommit?: string;
}

type StoreName = 'drafts' | 'overlays' | 'cache';
const INDEX_KEY = 'public-index';

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function storageError(cause: unknown): Error {
  return new Error('无法访问本地笔记数据。请检查浏览器存储权限和剩余空间后重试。', { cause });
}

function sameDraftRevision(a: Draft, b: Draft): boolean {
  // Only compare plain fields here. Blob equality needs async I/O outside this transaction;
  // for attachments we instead rely on the exact revision returned by this store.
  return !a.attachments.length && !b.attachments.length && a.savedAt === b.savedAt &&
    a.path === b.path && a.baseSha === b.baseSha && a.body === b.body &&
    JSON.stringify(a.meta) === JSON.stringify(b.meta);
}

export function openNotebook(scope: string): NotebookStore {
  let pendingDb: Promise<IDBDatabase> | undefined;
  const seenRevisions = new WeakMap<Draft, string>();

  function open(): Promise<IDBDatabase> {
    if (pendingDb) return pendingDb;
    const connection = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(`personal-docs:${scope}`, 1);
      let blocked = false;
      req.onupgradeneeded = () => {
        for (const name of ['drafts', 'overlays', 'cache'] satisfies StoreName[]) {
          req.result.createObjectStore(name);
        }
      };
      req.onblocked = () => {
        blocked = true;
        reject(new Error('本地笔记数据库被其他页面占用。'));
      };
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const db = req.result;
        if (blocked) {
          db.close();
          return;
        }
        db.onversionchange = db.onclose = () => {
          db.close();
          if (pendingDb === connection) pendingDb = undefined;
        };
        resolve(db);
      };
    });
    pendingDb = connection;
    void connection.catch(() => {
      if (pendingDb === connection) pendingDb = undefined;
    });
    return connection;
  }

  async function run<T>(
    stores: StoreName[], mode: IDBTransactionMode, operation: (tx: IDBTransaction) => Promise<T>,
  ): Promise<T> {
    try {
      const db = await open();
      const tx = db.transaction(stores, mode);
      const done = new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      });
      void done.catch(() => {});
      try {
        const result = await operation(tx);
        await done;
        return result;
      } catch (error) {
        try { tx.abort(); } catch { /* Transaction may already have ended. */ }
        await done.catch(() => {});
        throw error;
      }
    } catch (error) {
      throw storageError(error);
    }
  }

  function read<T>(store: StoreName, key: string): Promise<T | undefined> {
    return run([store], 'readonly', (tx) => request(tx.objectStore(store).get(key)));
  }

  async function write(store: StoreName, key: string, value: unknown): Promise<void> {
    await run([store], 'readwrite', (tx) => request(tx.objectStore(store).put(value, key)));
  }

  const getStored = (store: IDBObjectStore, id: string): Promise<StoredDraft | undefined> => request(store.get(id));
  function expose(record: StoredDraft): Draft {
    seenRevisions.set(record.draft, record.revision);
    return record.draft;
  }

  return {
    async saveDraft(draft) {
      const { job: _incomingJob, ...editable } = draft;
      const revision = crypto.randomUUID();
      await run(['drafts'], 'readwrite', async (tx) => {
        const drafts = tx.objectStore('drafts');
        const previous = await getStored(drafts, draft.id);
        const next: StoredDraft = {
          ...previous,
          draft: { ...editable, ...(previous?.draft.job ? { job: previous.draft.job } : {}) },
          revision,
        };
        await request(drafts.put(next, draft.id));
      });
      seenRevisions.set(draft, revision);
    },
    async getDraft(id) {
      const record = await read<StoredDraft>('drafts', id);
      return record ? expose(record) : undefined;
    },
    async listDrafts() {
      const records: StoredDraft[] = await run(['drafts'], 'readonly', (tx) => request(tx.objectStore('drafts').getAll()));
      return records.map(expose).sort((a, b) => b.savedAt.localeCompare(a.savedAt));
    },
    async deleteDraft(id) {
      await run(['drafts'], 'readwrite', (tx) => request(tx.objectStore('drafts').delete(id)));
    },
    putOverlay: (overlay) => write('overlays', overlay.entry.path, overlay),
    listOverlays: () => run(['overlays'], 'readonly', (tx) => request(tx.objectStore('overlays').getAll())),
    async removeOverlay(path, sha) {
      await run(['overlays'], 'readwrite', async (tx) => {
        const overlays = tx.objectStore('overlays');
        const existing: Overlay | undefined = await request(overlays.get(path));
        if (existing?.entry.sha === sha) await request(overlays.delete(path));
      });
    },
    getIndex: () => read('cache', INDEX_KEY),
    putIndex: (index) => write('cache', INDEX_KEY, index),
    beginPublish(draft, job) {
      return run(['drafts', 'overlays'], 'readwrite', async (tx) => {
        const drafts = tx.objectStore('drafts');
        const stored = await getStored(drafts, draft.id);
        if (stored?.draft.job) return stored.draft.job;
        const revision = stored?.revision ?? crypto.randomUUID();
        const matches = !stored || (seenRevisions.get(draft) === revision &&
          draft.savedAt === stored.draft.savedAt) || sameDraftRevision(draft, stored.draft);
        const prior: Overlay | undefined = await request(tx.objectStore('overlays').get(job.path));
        const record: StoredDraft = {
          draft: { ...(stored?.draft ?? draft), job }, revision,
          frozenRevision: matches ? revision : undefined,
          priorOverlayCommit: prior?.commit,
        };
        await request(drafts.put(record, draft.id));
        return job;
      });
    },
    async recordPublished(draftId, jobId, commit) {
      await run(['drafts'], 'readwrite', async (tx) => {
        const drafts = tx.objectStore('drafts');
        const stored = await getStored(drafts, draftId);
        const job = stored?.draft.job;
        if (stored && job?.id === jobId && !job.markdownCommit) {
          job.markdownCommit = commit;
          await request(drafts.put(stored, draftId));
        }
      });
    },
    async finalizePublish(draftId, jobId, overlay) {
      await run(['drafts', 'overlays'], 'readwrite', async (tx) => {
        const drafts = tx.objectStore('drafts');
        const stored = await getStored(drafts, draftId);
        const job = stored?.draft.job;
        if (!stored || job?.id !== jobId || job.path !== overlay.entry.path || job.markdownSha !== overlay.entry.sha) return;
        const overlays = tx.objectStore('overlays');
        const prior: Overlay | undefined = await request(overlays.get(job.path));
        // Another draft may have installed a newer overlay while this job was running.
        if (!prior || prior.commit === stored.priorOverlayCommit || prior.entry.sha === job.baseSha) {
          await request(overlays.put(overlay, job.path));
        }
        if (stored.revision === stored.frozenRevision) {
          await request(drafts.delete(draftId));
        } else {
          const { job: _finishedJob, ...keep } = stored.draft;
          if (keep.path === job.path && keep.baseSha === job.baseSha) keep.baseSha = job.markdownSha;
          await request(drafts.put({ draft: keep, revision: stored.revision } satisfies StoredDraft, draftId));
        }
      });
    },
  };
}
