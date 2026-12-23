import config from '../site.config.json'

const githubHost = location.hostname.match(/^([\w-]+)\.github\.io$/i)?.[1]
const [owner, name] = String(import.meta.env.BUILD_REPOSITORY || '').split('/')
export const authorEntry = document.querySelector<HTMLMetaElement>('meta[name="notes-entry"]')?.content === 'author'
  && /\/mxy\/(?:index\.html)?$/.test(location.pathname)
const siteRoot = new URL(authorEntry ? '../' : './', location.href)
const github = config.github
github.username ||= owner || githubHost || ''
github.repo ||= name || (githubHost && (siteRoot.pathname.split('/')[1] || location.hostname)) || ''
export const ready = /^[a-z\d-]+$/i.test(github.username) && /^[\w.-]+$/.test(github.repo) && !/^\.+$/.test(github.repo)
export const scope = `notes:${github.username}/${github.repo}:${github.branch}`
export const url = (path: string) => new URL(path.split('/').map(encodeURIComponent).join('/'), siteRoot).href
export const profile = `https://github.com/${github.username}`
export const repoURL = `${profile}/${github.repo}`
export { github, config }
