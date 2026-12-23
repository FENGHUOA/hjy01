import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { parse } from '../site/shared/documents'
import { trashExpiry, trashRetention } from '../site/shared/retention'

export function expiredMarkdown(path: string, markdown: string, now: number, aboutPath: string): boolean {
  if (!path.startsWith('docs/') || !path.endsWith('.md') || path === aboutPath) return false
  try {
    const { deleted, deletedAt } = parse(markdown).meta
    const expiry = trashExpiry(deletedAt)
    return deleted === true && expiry !== undefined && expiry <= now
  } catch {
    // A malformed document is never a reason to delete it.
    return false
  }
}

function git(...args: string[]) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim()
}

export function pruneTrash(now = Date.now()) {
  if (process.env.GITHUB_ACTIONS !== 'true') throw new Error('只能在 GitHub Actions 中运行到期清理。')
  const { aboutPath, github } = JSON.parse(readFileSync('site.config.json', 'utf8')) as {
    aboutPath: string; github: { branch: string }
  }
  const branch = github.branch || 'main'
  if (process.env.PUBLISH_BRANCH !== branch || git('branch', '--show-current') !== branch) {
    throw new Error(`只允许从 ${branch} 分支清理回收站。`)
  }
  if (git('status', '--porcelain')) throw new Error('工作区不干净，停止清理。')
  const files = git('ls-files', '-z', '--', 'docs').split('\0').filter(Boolean)
  const expired = files.filter(path => {
    if (!path.endsWith('.md') || path === aboutPath || lstatSync(path).isSymbolicLink()) return false
    if (!expiredMarkdown(path, readFileSync(path, 'utf8'), now, aboutPath)) return false
    // The file's latest commit must also be 30 days old: a stale browser clock
    // or a much later retry must not shorten the real recovery window.
    const changed = Date.parse(git('log', '-1', '--format=%cI', '--', path))
    return Number.isFinite(changed) && changed + trashRetention <= now
  })
  if (!expired.length) {
    console.log('没有到期的回收站文档。')
    return 0
  }
  git('rm', '--', ...expired)
  git('config', 'user.name', 'github-actions[bot]')
  git('config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com')
  git('commit', '-m', 'Remove documents expired in trash')
  // A restore or edit that lands on the branch after the fetch rejects this non-force push.
  git('push', 'origin', `HEAD:refs/heads/${branch}`)
  console.log(`已从当前分支删除 ${expired.length} 篇到期的 Markdown 文档。`)
  return expired.length
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) pruneTrash()
