import { openDB, type DBSchema } from 'idb'
import { scope } from '../config'
import type { Draft, Snapshot, Delta } from '../types'

interface Schema extends DBSchema {
  drafts: { key:string; value:Draft }
  changes: { key:string; value:Delta }
  cache: { key:string; value:Snapshot | string }
}
const db = () => openDB<Schema>(scope, 1, {
  upgrade(database) {
    for (const store of ['drafts','changes','cache'] as const) database.createObjectStore(store)
  }
})
let connection: ReturnType<typeof db> | undefined
const open = () => connection ??= db()
export const drafts = async () => (await open()).getAll('drafts')
export const getDraft = async (id:string) => (await open()).get('drafts', id)
export const dropDraft = async (id:string) => (await open()).delete('drafts', id)
export const changes = async () => (await open()).getAll('changes')
export const getCache = async (key:string) => (await open()).get('cache',key)
export async function setCache(key:string, value:Snapshot|string) { await (await open()).put('cache',value,key) }
export const clearCache = async () => (await open()).clear('cache')

export async function saveDraft(draft:Draft) {
  const prev = draft.saved
  const copy = structuredClone(draft)
  copy.saved = Math.max(Date.now(), prev+1)
  const tx = (await open()).transaction('drafts','readwrite')
  const latest = await tx.store.get(copy.id)
  if ((latest?.saved ?? 0) !== prev) throw new Error('草稿已在别处修改，请下载本页备份后重新打开。')
  await tx.store.put(copy,copy.id)
  await tx.done
  draft.saved = copy.saved
}

export async function finalize(draft:Draft, delta:Delta) {
  const tx = (await open()).transaction(['changes','drafts'],'readwrite')
  const store = tx.objectStore('changes')
  const prev = await store.get(delta.entry.path)
  // 再次编辑时，前一次提交的插图可能还没部署到 Pages。
  if (prev) delta.attachments.push(...prev.attachments.filter(a => !delta.attachments.some(b=>b.path===a.path)))
  await store.put(delta,delta.entry.path)
  const ds = tx.objectStore('drafts')
  if ((await ds.get(draft.id))?.saved === draft.saved) await ds.delete(draft.id)
  await tx.done
}
export async function retire(delta:Delta) {
  const tx = (await open()).transaction('changes','readwrite')
  if ((await tx.store.get(delta.entry.path))?.commit === delta.commit) await tx.store.delete(delta.entry.path)
  await tx.done
}
