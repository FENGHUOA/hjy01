import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const workspace = fileURLToPath(new URL('.', import.meta.url));
const fromRoot = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig(({ command, isPreview }) => ({
  root: fromRoot('site'),
  envDir: workspace,
  base: './',
  publicDir: command === 'serve' && !isPreview ? fromRoot('.notebook-dev') : false,
  plugins: [{
    name: 'notebook-content-security-policy',
    apply: 'build',
    transformIndexHtml() {
      return [{ tag: 'meta', injectTo: 'head-prepend', attrs: {
        'http-equiv': 'Content-Security-Policy',
        content: "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self' https://api.github.com; img-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'",
      } }];
    },
  }],
  build: { outDir: fromRoot('dist'), emptyOutDir: true, assetsDir: '_app' },
}));
