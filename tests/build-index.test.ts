import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildIndex, gitBlobSha } from '../scripts/build-index';
import { serializeMarkdown } from '../site/src/core/documents';
import type { DocMeta } from '../site/src/core/types';

let root: string;
const meta: DocMeta = {
  title: 'Hello 你好', type: 'walkthrough', summary: '', tags: [], category: '',
  createdAt: '2025-01-01', updatedAt: '2025-01-02',
};
const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB6UAAAAASUVORK5CYII=', 'base64');
const env = { GITHUB_SHA: 'commit', GITHUB_REPOSITORY: 'owner/project', GITHUB_REF_NAME: 'trunk', VITE_NOTEBOOK_REPO: 'override' };

async function put(path: string, contents: string | Buffer): Promise<void> {
  const target = join(root, path);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, contents);
}

beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'personal-docs-index-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe('build index', () => {
  it('writes an index, Git byte-level SHAs, config and only active referenced content', async () => {
    const markdown = serializeMarkdown(meta, '\n::: figure Pair\n![cover](../assets/sub/cover.png "Caption")\n:::\n');
    const sha = execFileSync('git', ['hash-object', '--stdin'], { input: Buffer.from(markdown), encoding: 'utf8' }).trim();
    await put('docs/published.md', markdown);
    await put('docs/deleted.md', serializeMarkdown({ ...meta, title: 'Trash', deleted: true }, '![missing](../assets/gone.png)'));
    await put('assets/sub/cover.png', tinyPng);
    await put('assets/staged.png', tinyPng);
    await put('docs/examples/skip.md', 'Not a document');
    await put('.notebook/draft.md', 'Private data');
    await put('dist/_app/app.js', 'Vite app script');
    await put('dist/docs/removed.md', 'Old artifact');
    const index = await buildIndex({ rootDir: root, env });
    expect(index).toMatchObject({ version: 1, commit: 'commit', entries: [{ path: 'docs/published.md', sha, thumbnail: '../assets/sub/cover.png', imageCount: 1 }] });
    expect(gitBlobSha(Buffer.from(markdown))).toBe(sha);
    expect(await readFile(join(root, 'dist/docs/published.md'), 'utf8')).toBe(markdown);
    expect(await readFile(join(root, 'dist/assets/sub/cover.png'))).toEqual(tinyPng);
    expect(await readdir(join(root, 'dist/docs'))).toEqual(['published.md']);
    expect(await readdir(join(root, 'dist/assets'))).toEqual(['sub']);
    expect(await readdir(join(root, 'dist'))).toEqual(['.nojekyll', '_app', 'assets', 'docs', 'index.json', 'site-config.json']);
    expect(JSON.parse(await readFile(join(root, 'dist/index.json'), 'utf8'))).toEqual(index);
    expect(JSON.parse(await readFile(join(root, 'dist/site-config.json'), 'utf8'))).toEqual({ owner: 'owner', repo: 'override', branch: 'trunk' });
  });

  it('does not overwrite the previous generated snapshot if assets are absent or malformed', async () => {
    const previous = serializeMarkdown(meta, 'Published');
    await put('docs/published.md', previous);
    await buildIndex({ rootDir: root, env });
    await put('docs/published.md', serializeMarkdown(meta, '![cover](../assets/cover.png)'));
    await expect(buildIndex({ rootDir: root, env })).rejects.toThrow(/regular file.*assets\/cover\.png/i);
    await put('assets/cover.png', '<html>Not an image</html>');
    await expect(buildIndex({ rootDir: root, env })).rejects.toThrow(/invalid image/i);
    expect(await readFile(join(root, 'dist/docs/published.md'), 'utf8')).toBe(previous);
    await put('docs/published.md', 'Bad frontmatter');
    await expect(buildIndex({ rootDir: root, env })).rejects.toThrow(/frontmatter/i);
  });

  it('rejects linked assets and non-local Markdown images', async () => {
    await put('docs/published.md', serializeMarkdown(meta, '![cover](../assets/cover.png)'));
    await put('secrets/image.png', tinyPng);
    await mkdir(join(root, 'assets'));
    await symlink('../secrets/image.png', join(root, 'assets/cover.png'));
    await expect(buildIndex({ rootDir: root, outDir: '.notebook-dev', env })).rejects.toThrow(/no symlinks/i);
    await put('docs/published.md', serializeMarkdown(meta, '![cover](data:image/png;base64,AAAA)'));
    await expect(buildIndex({ rootDir: root, outDir: '.notebook-dev', env })).rejects.toThrow(/canonical local/i);
    await expect(buildIndex({ rootDir: root, outDir: '.', env })).rejects.toThrow(/separate generated directory/i);
  });
});
