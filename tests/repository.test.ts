// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import {describe,expect,it} from 'vitest'
import {merge} from '../site/services/repository'
import {getDraft,saveDraft,finalize,changes,retire} from '../site/services/storage'
import {makeEntry,serialize} from '../site/shared/documents'
import type {Snapshot,Delta,Draft,Meta} from '../site/types'

const meta:Meta={title:'测试',slug:'test',type:'note',deleted:false,summary:'',category:'',tags:[],created:'2026-01-01',updated:'2026-01-01'}
const markdown=serialize(meta,'hello'),path='docs/test.md'
const old=makeEntry(path,markdown,'a')
const snapshot:Snapshot={documents:[old],version:1,sourceCommit:'old',generatedAt:''}
const delta:Delta={entry:{...old,contentSha:'b',deleted:true},commit:'new',markdown,attachments:[]}

describe('索引与草稿事务',()=>{
  it('远端为空也能读取新增文章',async()=>{
    const result=await merge({...snapshot,documents:[]},[{...delta,entry:old}])
    expect(result.entries.get(path)).toEqual(old)
  })
  it('删除优先于尚未更新的部署',async()=>{
    const result=await merge(snapshot,[delta],async()=>false)
    expect(result.entries.get(path)?.deleted).toBe(true)
    expect(result.active).toEqual([delta])
  })
  it('同步到相同内容或后续提交才移除增量',async()=>{
    expect((await merge({...snapshot,documents:[delta.entry]},[delta])).retired).toHaveLength(1)
    expect((await merge(snapshot,[delta],async()=>true)).entries.get(path)).toEqual(old)
    expect((await merge(snapshot,[delta],async()=>{throw Error('offline')})).active).toHaveLength(1)
  })
  it('部署清理后即使没有 PAT 也不让本地删除增量重新显示',async()=>{
    const deletedAt='2026-01-01T00:00:00.000Z'
    const local={...delta,entry:{...delta.entry,deletedAt}}
    const deployed={...snapshot,documents:[],sourceCommit:'post-prune',generatedAt:'2026-02-01T00:00:00.000Z'}
    const result=await merge(deployed,[local])
    expect(result.entries.has(path)).toBe(false)
    expect(result.retired).toEqual([local])
    const before=await merge({...deployed,generatedAt:'2026-01-10T00:00:00.000Z'},[local])
    expect(before.active).toEqual([local])
  })
  it('拒绝其它标签页的过期版本并原子交接成功的草稿',async()=>{
    const draft:Draft={id:'id',saved:0,path,meta,body:'hello',attachments:[]}
    await saveDraft(draft)
    const stale=await getDraft('id')
    draft.body='world';await saveDraft(draft)
    await expect(saveDraft(stale!)).rejects.toThrow(/别处/)
    await finalize(draft,delta)
    expect(await getDraft('id')).toBeUndefined()
    expect((await changes()).length).toBe(1)
    await retire({...delta,commit:'stale'})
    expect((await changes()).length).toBe(1)
    await retire(delta)
    expect(await changes()).toEqual([])
  })
})
