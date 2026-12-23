import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { expiredMarkdown } from '../scripts/prune-trash'

const day = 24 * 60 * 60 * 1000
const now = Date.parse('2026-12-01T12:00:00.000Z')
const markdown = (deletedAt: string, deleted = true) => `---\ntitle: Test\ndeleted: ${deleted}\ndeletedAt: '${deletedAt}'\n---\n正文\n`

describe('30-day trash retention', () => {
  it('includes the 30-day boundary but not a younger, restored or invalid document', () => {
    const date = (offset: number) => new Date(now - offset * day).toISOString()
    expect(expiredMarkdown('docs/old.md', markdown(date(30)), now, 'docs/about.md')).toBe(true)
    expect(expiredMarkdown('docs/nested/old.md', markdown(date(31)), now, 'docs/about.md')).toBe(true)
    for (const source of [markdown(new Date(now - 30 * day + 1).toISOString()), markdown(date(40), false),
      markdown('2026-02-30T00:00:00.000Z'), markdown('2026-11-01'), markdown('invalid'),
      '---\ndeleted: true\n---\n正文', '---\ndeleted: true']) {
      expect(expiredMarkdown('docs/new.md', source, now, 'docs/about.md')).toBe(false)
    }
    expect(expiredMarkdown('docs/about.md', markdown(date(40)), now, 'docs/about.md')).toBe(false)
    expect(expiredMarkdown('templates/old.md', markdown(date(40)), now, 'docs/about.md')).toBe(false)
  })
})

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

it('prunes the current branch only and refuses a failed non-force push', () => {
  const root = mkdtempSync(join(tmpdir(), 'notes-prune-'))
  const remote = join(root, 'remote.git'), clone = join(root, 'checkout')
  const run = () => execFileSync(process.execPath,
    [createRequire(import.meta.url).resolve('tsx/cli'), resolve('scripts/prune-trash.ts')],
    { cwd: clone, encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: 'true', PUBLISH_BRANCH: 'main' }, stdio: ['ignore', 'pipe', 'pipe'] })
  try {
    git(root, 'init', '--bare', '--initial-branch=main', remote)
    git(root, 'clone', remote, clone)
    git(clone, 'config', 'user.name', 'Test')
    git(clone, 'config', 'user.email', 'test@example.org')
    mkdirSync(join(clone, 'docs'))
    writeFileSync(join(clone, 'site.config.json'), JSON.stringify({ aboutPath: 'docs/about.md', github: { branch: 'main' } }))
    writeFileSync(join(clone, 'docs', 'expired.md'), markdown(new Date(Date.now()-40*day).toISOString()))
    writeFileSync(join(clone, 'docs', 'recent.md'), markdown(new Date(Date.now()-day).toISOString()))
    writeFileSync(join(clone, 'docs', 'about.md'), markdown(new Date(Date.now()-40*day).toISOString()))
    git(clone, 'add', '.')
    const old=new Date(Date.now()-40*day).toISOString()
    execFileSync('git', ['commit', '-m', 'fixture'], {cwd:clone, env:{...process.env,GIT_AUTHOR_DATE:old,GIT_COMMITTER_DATE:old}})
    git(clone, 'push', '-u', 'origin', 'main')
    const hook = join(clone, '.git', 'hooks', 'pre-push')
    writeFileSync(hook, '#!/bin/sh\nexit 1\n')
    chmodSync(hook, 0o755)
    expect(() => run()).toThrow()
    expect(git(root, '--git-dir', remote, 'ls-tree', '-r', '--name-only', 'main')).toContain('docs/expired.md')
    rmSync(hook)
    git(clone, 'reset', '--hard', 'origin/main')
    expect(run()).toContain('已从当前分支删除 1 篇')
    const paths = git(root, '--git-dir', remote, 'ls-tree', '-r', '--name-only', 'main')
    expect(paths).not.toContain('docs/expired.md')
    expect(paths).toContain('docs/recent.md')
    expect(paths).toContain('docs/about.md')
    expect(existsSync(join(clone, 'docs', 'expired.md'))).toBe(false)
    expect(run()).toContain('没有到期')
    expect(readFileSync(join(clone, 'docs', 'recent.md'), 'utf8')).toContain('deleted: true')
    writeFileSync(join(clone, 'docs', 'newly-committed.md'), markdown(old))
    git(clone, 'add', 'docs/newly-committed.md')
    git(clone, 'commit', '-m', 'retry old deletion today')
    git(clone, 'push', 'origin', 'main')
    expect(run()).toContain('没有到期')
    expect(existsSync(join(clone, 'docs', 'newly-committed.md'))).toBe(true)
    const head=git(clone, 'rev-parse', 'HEAD')
    execFileSync(process.execPath,
      [createRequire(import.meta.url).resolve('tsx/cli'), resolve('scripts/build-index.ts')],
      { cwd: clone, env: { ...process.env, GITHUB_SHA: 'stale-trigger', BUILD_SOURCE_COMMIT: head } })
    const index=JSON.parse(readFileSync(join(clone, 'dist', 'index.json'), 'utf8'))
    expect(index.sourceCommit).toBe(head)
    expect(index.documents.map((entry: { path: string }) => entry.path)).toEqual(['docs/newly-committed.md','docs/recent.md'])
    expect(existsSync(join(clone, 'dist', 'docs', 'expired.md'))).toBe(false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 20000)

it('rejects a concurrent restoration instead of overwriting the remote branch', () => {
  const root=mkdtempSync(join(tmpdir(),'notes-restore-'))
  const remote=join(root,'remote.git'), checkout=join(root,'checkout'), rescuer=join(root,'rescuer')
  try {
    git(root,'init','--bare','--initial-branch=main',remote)
    git(root,'clone',remote,checkout)
    git(checkout,'config','user.name','Test')
    git(checkout,'config','user.email','test@example.org')
    mkdirSync(join(checkout,'docs'))
    writeFileSync(join(checkout,'site.config.json'),JSON.stringify({aboutPath:'docs/about.md',github:{branch:'main'}}))
    const old=new Date(Date.now()-40*day).toISOString()
    writeFileSync(join(checkout,'docs','expired.md'),markdown(old))
    git(checkout,'add','.')
    execFileSync('git',['commit','-m','fixture'],{cwd:checkout,env:{...process.env,GIT_AUTHOR_DATE:old,GIT_COMMITTER_DATE:old}})
    git(checkout,'push','-u','origin','main')
    git(root,'clone',remote,rescuer)
    git(rescuer,'config','user.name','Test')
    git(rescuer,'config','user.email','test@example.org')
    writeFileSync(join(rescuer,'docs','expired.md'),markdown(old,false))
    git(rescuer,'commit','-am','restore document')
    const hook=join(checkout,'.git','hooks','pre-push')
    writeFileSync(hook,`#!/bin/sh\ngit -C "${rescuer}" push origin main\n`)
    chmodSync(hook,0o755)
    expect(()=>execFileSync(process.execPath,
      [createRequire(import.meta.url).resolve('tsx/cli'),resolve('scripts/prune-trash.ts')],
      {cwd:checkout,env:{...process.env,GITHUB_ACTIONS:'true',PUBLISH_BRANCH:'main'},stdio:['ignore','pipe','pipe']})).toThrow()
    const restored=git(root,'--git-dir',remote,'show','main:docs/expired.md')
    expect(restored).toContain('deleted: false')
    git(checkout,'fetch','origin','main')
    git(checkout,'reset','--hard','origin/main')
    expect(existsSync(join(checkout,'docs','expired.md'))).toBe(true)
  } finally {
    rmSync(root,{recursive:true,force:true})
  }
},20000)
