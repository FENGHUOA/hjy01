import { authorEntry, github, ready, scope } from '../config'
import { GitHub } from './github'
export const tokenKey = scope + ':pat'
try { localStorage.removeItem(tokenKey) } catch {}
export function api() {
  if (!authorEntry || !ready) return null
  try {
    const token = sessionStorage.getItem(tokenKey)
    return token ? new GitHub(github, token) : null
  } catch { return null }
}
export async function authorize(token:string) {
  if (!authorEntry) throw new Error('当前页面只提供阅读。')
  if (!ready) throw new Error('请先在 site.config.json 填好仓库，或用 GitHub Actions 构建。')
  if (!token.startsWith('github_pat_')) throw new Error('请使用 Fine-grained PAT。')
  await new GitHub(github,token).verify()
  sessionStorage.setItem(tokenKey,token)
}
export function clearToken() {
  try { sessionStorage.removeItem(tokenKey) } catch {}
  try { localStorage.removeItem(tokenKey) } catch {}
}
