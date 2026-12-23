import { defineConfig } from 'vite'
import { cpSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'

export default defineConfig(({ command }) => {
  if (command === 'serve') {
    mkdirSync('.dev-public', { recursive: true })
    cpSync('public', '.dev-public', { recursive: true })
  }
  return {
    base: './', publicDir: command === 'serve' ? '.dev-public' : 'public',
    build: { assetsDir: 'static', rollupOptions: { input: { reader: resolve('index.html'), author: resolve('mxy/index.html') } } },
    define: { 'import.meta.env.BUILD_REPOSITORY': JSON.stringify(process.env.GITHUB_REPOSITORY || '') }
  }
})
