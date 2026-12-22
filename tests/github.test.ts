import { afterEach, expect, it, vi } from 'vitest'
import { GitHub } from '../site/services/github'

const repo = { username: 'writer', repo: 'my.notes', branch: 'feature/notes' }
const root = 'https://api.github.com/repos/writer/my.notes'
const a = 'a'.repeat(40), b = 'b'.repeat(40)
const client = () => new GitHub(repo, crypto.randomUUID())

function mockFetch() {
  const request = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', request)
  return request
}
afterEach(() => vi.unstubAllGlobals())

it('checks repo permissions and branch access, and reads base64 UTF-8 at that ref', async () => {
  const text = '中文笔记 🌿'
  const request = mockFetch()
    .mockResolvedValueOnce(Response.json({ permissions: { push: true } }))
    .mockResolvedValueOnce(Response.json({ object: { sha: a } }))
    .mockResolvedValueOnce(Response.json({ type: 'file', sha: b, encoding: 'base64', content: Buffer.from(text).toString('base64') }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
  const api = client()
  await api.verify()
  expect(await api.read('docs/about.md')).toEqual({ sha: b, markdown: text })
  expect(await api.read('docs/new.md')).toBeNull()
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    root, `${root}/git/ref/heads/feature/notes`, `${root}/contents/docs/about.md?ref=feature%2Fnotes`,
    `${root}/contents/docs/new.md?ref=feature%2Fnotes`,
  ])
  expect(request.mock.calls.every(([, options]) => options?.redirect === 'error')).toBe(true)
})

it('distinguishes access failures from missing files and does not expose arbitrary server error bodies', async () => {
  mockFetch().mockResolvedValueOnce(Response.json({ permissions: { push: false } }))
    .mockResolvedValueOnce(new Response('private details', { status: 403 }))
    .mockResolvedValueOnce(Response.json({ type: 'dir' }))
  const api = client()
  await expect(api.verify()).rejects.toThrow(/权限/)
  const failure = api.read('docs/a.md')
  await expect(failure).rejects.toMatchObject({ status: 403, message: expect.stringContaining('GitHub 请求失败 (403)') })
  await expect(failure).rejects.not.toThrow(/private details/)
  await expect(api.read('docs/a.md')).rejects.toThrow(/文件/)
})

it('shows a bounded GitHub JSON reason when a publish is denied without leaking the token', async () => {
  const token = 'github_pat_test-only-not-real'
  const request = mockFetch().mockResolvedValueOnce(Response.json({
    message: `Resource not accessible by personal access token ${token}`,
    documentation_url: 'https://docs.github.com/rest',
  }, { status: 403 }))
  const api = new GitHub(repo, token)
  const failure = api.put('docs/new.md', '测试正文')
  await expect(failure).rejects.toMatchObject({ status: 403,
    message: expect.stringContaining('GitHub 写入失败 (403) · Resource not accessible by personal access token [令牌已隐藏]') })
  await expect(failure).rejects.not.toThrow(new RegExp(token))
  expect(request.mock.calls[0][0]).toBe(`${root}/contents/docs/new.md`)
  expect(request.mock.calls[0][1]?.method).toBe('PUT')
})

it('falls back to a generic 403 for malformed JSON and never displays HTML', async () => {
  mockFetch().mockResolvedValueOnce(new Response('{not JSON', { status: 403, headers: { 'Content-Type': 'application/json' } }))
    .mockResolvedValueOnce(new Response('<html>secret</html>', { status: 403, headers: { 'Content-Type': 'text/html' } }))
  const api = client()
  for (const body of ['{not JSON', '<html>secret</html>']) {
    const failure = api.put('docs/new.md', '测试正文')
    await expect(failure).rejects.toMatchObject({ status: 403, message: expect.stringContaining('GitHub 写入失败 (403)') })
    await expect(failure).rejects.not.toThrow(new RegExp(body.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  }
})

it('checks commit ancestry in the correct direction', async () => {
  const request = mockFetch().mockResolvedValueOnce(Response.json({ status: 'ahead' }))
    .mockResolvedValueOnce(Response.json({ status: 'behind' }))
    .mockResolvedValueOnce(Response.json({ status: 'diverged' }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
  const api = client()
  expect(await api.isIncluded(a, a)).toBe(true)
  expect(await api.isIncluded(a, b)).toBe(true)
  expect(request.mock.calls[0][0]).toBe(`${root}/compare/${a}...${b}?per_page=1`)
  expect(await api.isIncluded(b, a)).toBe(false)
  expect(await api.isIncluded(a, b)).toBe(false)
  expect(await api.isIncluded(a, b)).toBe(false)
})

it('rejects invalid repositories, refs, SHAs and paths before sending requests', async () => {
  const request = mockFetch()
  for (const branch of ['', '.hidden', '../main', 'a//b', 'bad.lock', 'main?x', 'refs/heads/main', 'a%2fb', 'a@{b', 'a.', `notes-${crypto.randomUUID()}`]) {
    expect(() => new GitHub({ ...repo, branch }, crypto.randomUUID())).toThrow()
  }
  for (const repoName of ['..', 'one/two', 'name#x']) {
    expect(() => new GitHub({ ...repo, repo: repoName }, crypto.randomUUID())).toThrow()
  }
  expect(() => new GitHub(repo, '')).toThrow()
  const api = client()
  await expect(api.isIncluded(a, '../main')).rejects.toThrow()
  await expect(api.removeStage('feature/notes')).rejects.toThrow()
  await expect(api.read('docs/../a.md')).rejects.toThrow()
  await expect(api.read('docs/a.md?ref=main')).rejects.toThrow()
  await expect(api.imageSha('assets/2026/../a.png', a)).rejects.toThrow()
  await expect(api.put('docs/a.md', 'text', 'not-a-sha')).rejects.toThrow()
  await expect(api.put(`assets/2026/a/img-${crypto.randomUUID()}.png`, new Blob())).rejects.toThrow()
  expect(request).not.toHaveBeenCalled()
})
