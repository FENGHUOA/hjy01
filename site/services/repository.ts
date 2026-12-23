import type { Snapshot, Entry, Draft, Delta, Attachment } from '../types'
import { authorEntry,config,url } from '../config'
import { api } from './auth'
import * as store from './storage'
import { publish } from './publisher'
import { trashExpiry } from '../shared/retention'

export async function merge(snapshot:Snapshot, changes:Delta[], included?:(commit:string, head:string)=>Promise<boolean>) {
  const entries = new Map(snapshot.documents.map(e=>[e.path,e]))
  if (snapshot.about) entries.set(snapshot.about.path,snapshot.about)
  const retired:Delta[] = [], active:Delta[] = []
  for (const delta of changes) {
    const remote = entries.get(delta.entry.path)
    const expiry=delta.entry.deleted && !remote ? trashExpiry(delta.entry.deletedAt) : undefined
    const purged=expiry!==undefined && Boolean(snapshot.sourceCommit) && Date.parse(snapshot.generatedAt)>=expiry
    if (purged || remote?.contentSha === delta.entry.contentSha || snapshot.sourceCommit === delta.commit ||
        (snapshot.sourceCommit && included && await included(delta.commit,snapshot.sourceCommit).catch(()=>false))) {
      retired.push(delta)
    } else {
      entries.set(delta.entry.path,delta.entry)
      active.push(delta)
    }
  }
  return {entries,retired,active}
}

const empty:Snapshot = {version:1,sourceCommit:'',generatedAt:'',documents:[]}
let snapshot = empty
let list = new Map<string,Entry>()
let overlays:Delta[] = []
export let offline = false
export const articles = (deleted=false) => [...list.values()].filter(e=>e.path!==config.aboutPath && Boolean(e.deleted)===deleted).sort((a,b)=>Date.parse(b.updated)-Date.parse(a.updated))
export const about = () => list.get(config.aboutPath)
export function imageResolver(extra:Attachment[]=[]) {
  const urls = new Map<string,string>()
  const images = [...extra,...overlays.flatMap(d=>d.attachments)]
  return {
    src(path:string) {
      const attachment = images.find(a=>a.path===path)
      if (!attachment) return url(path)
      if (!urls.has(path)) urls.set(path,URL.createObjectURL(attachment.blob))
      return urls.get(path)!
    },
    release(){ for (const object of urls.values()) URL.revokeObjectURL(object); urls.clear() }
  }
}
export async function sync() {
  let fresh = false
  try {
    const response = await fetch(url('index.json'),{cache:'no-cache',signal:AbortSignal.timeout(7000)})
    if (!response.ok) throw new Error()
    const data = await response.json()
    if (!Array.isArray(data.documents)) throw new Error()
    snapshot = data
    fresh = true
    await store.setCache('index',snapshot).catch(()=>{})
  } catch {
    const cached = await store.getCache('index').catch(()=>null)
    if (cached && typeof cached !== 'string') snapshot = cached
  }
  offline = !fresh
  const client = fresh && api()
  const changes = authorEntry ? await store.changes().catch(()=>[]) : []
  const result = await merge(snapshot,changes,client ? client.isIncluded.bind(client) : undefined)
  list = result.entries
  overlays = result.active
  if (fresh) await Promise.all(result.retired.map(async d=>{
    if (d.cleanupBranch) {
      if (!client) return
      await client.removeStage(d.cleanupBranch)
    }
    await store.retire(d)
  }).map(task=>task.catch(()=>{})))
}
export async function load(entry:Entry) {
  const local = overlays.find(d=>d.entry.path===entry.path)
  if (local) return local.markdown
  const cached = await store.getCache(entry.contentSha).catch(()=>null)
  if (typeof cached === 'string') return cached
  const response = await fetch(`${url(entry.path)}?rev=${entry.contentSha}`)
  if (!response.ok) throw new Error('没能取到正文，请联网后刷新页面。')
  const text = await response.text()
  await store.setCache(entry.contentSha,text).catch(()=>{})
  return text
}
export async function submit(draft:Draft, progress?:(s:string)=>void) {
  if (!draft.job) draft.meta.updated = new Date().toISOString()
  const delta = await publish(draft,api(),async d=>{
    await store.saveDraft(d)
    if (d.job) progress?.(`提交中 · 已传 ${d.job.uploaded.length} 张图`)
  })
  await store.finalize(draft,delta)
  list.set(delta.entry.path,delta.entry)
  overlays = [...overlays.filter(d=>d.entry.path!==delta.entry.path),delta]
  return delta.entry
}
