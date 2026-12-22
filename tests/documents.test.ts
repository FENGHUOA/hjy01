import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { assetPath, imagePaths, makeEntry, parse, serialize } from '../site/shared/documents'
import type { Meta, Snapshot } from '../site/types'

const meta: Meta = {
  slug: 'intro', title: 'Git: #1', type: 'note', summary: '陈旧的摘要', category: '常用', tags: ['Git'],
  created: '2026-02-03', updated: '2026-02-04', deleted: false
}
const image = '../assets/2026/example/img-notebook.svg'

describe('documents', () => {
  it('round-trips YAML strings and preserves body separators', () => {
    const body = '正文\n\n---\n\n第二段\n'
    const markdown = serialize(meta, body).replace(/\n/g, '\r\n')
    expect(parse(markdown)).toEqual({ meta, body })
    expect(parse(body)).toEqual({ meta: {}, body })
    expect(() => parse('---\ntitle: !!js/regexp /x/\n---\n')).toThrow()
    expect(() => parse('---\ntitle: unclosed')).toThrow()
  })

  it('lets the editor parse incomplete essays but refuses to index them', () => {
    for (const fields of ['tags: [分类]', 'summary: 简介\ntags: [" "]']) {
      const source = `---\ntype: essay\n${fields}\n---\n正文`
      expect(parse(source).meta.type).toBe('essay')
      expect(() => makeEntry('docs/essay.md', source, 'abc')).toThrow(/摘要.*标签/)
    }
  })

  it('recomputes note summaries on edit without indexing YAML as body text', () => {
    const body = '用 **Git** 查状态\n\n```Bash\ngit status\n```\n\n后记'
    expect(makeEntry('docs/intro.md', serialize(meta, body), 'abc').summary).toBe(meta.summary)
    const entry = makeEntry('docs/renamed.md', serialize({ ...meta, summary: '' }, body), 'abc')
    expect(entry).toMatchObject({ slug: 'renamed', contentSha: 'abc', language: 'bash', summary: '用 Git 查状态', wordCount: 9 })
    expect(entry.searchText).toContain('git status')
    expect(entry.searchText).not.toContain(meta.summary)
    expect(serialize(entry, body)).not.toContain('contentSha')
  })

  it('normalizes and deduplicates inline and reference images in order', () => {
    const body = `![界面](${image} "图注")\n![再次][same]\n![第二张](../assets/2026/demo/two.png)\n\n[same]: ${image}`
    expect(imagePaths(body)).toEqual(['assets/2026/example/img-notebook.svg', 'assets/2026/demo/two.png'])
    expect(makeEntry('docs/demo.md', body, 'abc')).toMatchObject({ cover: assetPath(image), imageCount: 2 })
    expect(imagePaths('`![示例](x.png)`')).toEqual([])
  })

  it.each(['https://example.org/x.png', '/assets/2026/x/y.png', '../assets/2026/../y.png',
    '../assets/2026/x/%2e%2e/y.png', '../assets/2026/x/y.txt', 'data:image/png;base64,AAAA', 'data:text/plain,abc'])
  ('rejects disallowed image %s', src => {
    expect(assetPath(src)).toBe('')
    expect(() => imagePaths(`![图](${src})`)).toThrow()
  })
})

it('builds copied templates and about separately without replacing Vite output', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'notes-index-'))
  const build = (target: string, ...args: string[]): Snapshot => {
    execFileSync(process.execPath, [createRequire(import.meta.url).resolve('tsx/cli'), resolve('scripts/build-index.ts'), ...args],
      { cwd, env: { ...process.env, GITHUB_SHA: 'test-commit' } })
    return JSON.parse(readFileSync(join(cwd, target, 'index.json'), 'utf8'))
  }
  try {
    writeFileSync(join(cwd, 'site.config.json'), JSON.stringify({ aboutPath: 'docs/about.md' }))
    mkdirSync(join(cwd, 'docs'))
    expect(build('.dev-public', '--dev').documents).toEqual([])
    cpSync('templates', join(cwd, 'docs'), { recursive: true })
    writeFileSync(join(cwd, 'docs/about.md'), '## 关于这个测试站点\n')
    cpSync(assetPath(image), join(cwd, assetPath(image)))
    mkdirSync(join(cwd, 'dist'))
    writeFileSync(join(cwd, 'dist/index.html'), 'vite')
    const snapshot = build('dist')
    expect(snapshot.sourceCommit).toBe('test-commit')
    expect(snapshot.documents.map(entry => entry.type).sort()).toEqual(['essay', 'note', 'walkthrough'])
    expect(snapshot.about?.path).toBe('docs/about.md')
    const about = readFileSync(join(cwd, 'dist/docs/about.md'))
    expect(snapshot.about?.contentSha).toBe(execFileSync('git', ['hash-object', '--stdin'], { input: about, encoding: 'utf8' }).trim())
    expect(readFileSync(join(cwd, 'dist', assetPath(image)))).toEqual(readFileSync(assetPath(image)))
    expect(readFileSync(join(cwd, 'dist/index.html'), 'utf8')).toBe('vite')
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}, 15000)
