import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadEnv } from 'vite';
import { createEntry, extractImageSources, isDocPath, parseMarkdown, resolveAssetPath } from '../site/src/core/documents';
import { byUpdatedAt } from '../site/src/core/index-merge';
import type { DocEntry, PublicIndex, RepoConfig } from '../site/src/core/types';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export function gitBlobSha(bytes: Uint8Array): string {
  return createHash('sha1').update(`blob ${bytes.byteLength}\0`).update(bytes).digest('hex');
}

function repoConfig(settings: NodeJS.ProcessEnv): RepoConfig {
  const [owner = '', repo = ''] = (settings.GITHUB_REPOSITORY ?? '').split('/');
  return {
    owner: settings.VITE_NOTEBOOK_OWNER?.trim() || owner,
    repo: settings.VITE_NOTEBOOK_REPO?.trim() || repo,
    branch: settings.VITE_NOTEBOOK_BRANCH?.trim() || settings.GITHUB_REF_NAME || 'main',
  };
}

function indexCommit(root: string, settings: NodeJS.ProcessEnv): string {
  if (settings.GITHUB_SHA) return settings.GITHUB_SHA;
  const git = spawnSync('git', ['rev-parse', '--verify', 'HEAD'], { cwd: root, encoding: 'utf-8' });
  return git.status === 0 ? git.stdout.trim() : '';
}

async function statIfPresent(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

// Source paths are canonical already. Do not follow even an intermediate
// symlink, which could otherwise bring unrelated repository files into Pages.
async function readSource(root: string, path: string): Promise<Buffer> {
  const segments = path.split('/');
  let current = root;
  for (const [i, segment] of segments.entries()) {
    current = join(current, segment);
    const stat = await statIfPresent(current);
    if (i === segments.length - 1 ? !stat?.isFile() : !stat?.isDirectory()) {
      throw new Error(`Expected a regular file at ${path} (no symlinks).`);
    }
  }
  return readFile(current);
}

function checkImage(path: string, bytes: Buffer): void {
  const text = (start: number, end: number) => bytes.toString('latin1', start, end);
  let valid = false;
  switch (path.split('.').at(-1)?.toLowerCase()) {
    case 'png':
      valid = bytes.length >= 33 && text(0, 8) === '\x89PNG\r\n\x1a\n' && text(12, 16) === 'IHDR';
      break;
    case 'jpg':
    case 'jpeg':
      valid = bytes.length >= 4 && text(0, 3) === '\xff\xd8\xff';
      break;
    case 'gif':
      valid = bytes.length >= 14 && ['GIF87a', 'GIF89a'].includes(text(0, 6));
      break;
    case 'webp':
      valid = bytes.length >= 16 && text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP'
        && ['VP8 ', 'VP8L', 'VP8X'].includes(text(12, 16));
      break;
    case 'avif': {
      if (bytes.length < 16 || text(4, 8) !== 'ftyp') break;
      const end = bytes.readUInt32BE(0);
      if (end < 16 || end > bytes.length) break;
      const avifBrand = (at: number) => ['avif', 'avis'].includes(text(at, at + 4));
      valid = avifBrand(8);
      for (let i = 16; !valid && i + 4 <= end; i += 4) valid = avifBrand(i);
      break;
    }
  }
  if (!valid) throw new Error(`Invalid image at ${path}; expected matching PNG, JPEG, GIF, WebP or AVIF content.`);
}

async function collect(root: string): Promise<{ entries: DocEntry[]; files: Map<string, Buffer> }> {
  const entries: DocEntry[] = [];
  const files = new Map<string, Buffer>();
  const sourceDir = join(root, 'docs');
  const stat = await statIfPresent(sourceDir);
  if (!stat) return { entries, files };
  if (!stat.isDirectory()) throw new Error('docs/ must be a directory (not a symlink).');
  const items = await readdir(sourceDir, { withFileTypes: true });
  for (const item of items.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
    if (item.isDirectory() || !/\.md$/iu.test(item.name)) continue;
    const path = `docs/${item.name}`;
    try {
      if (!isDocPath(path)) throw new Error('Expected docs/<lowercase-ascii-slug>.md.');
      const bytes = await readSource(root, path);
      const markdown = utf8.decode(bytes);
      const { meta, body } = parseMarkdown(markdown);
      if (meta.deleted) continue;
      const entry = createEntry(path, gitBlobSha(bytes), markdown);
      for (const src of extractImageSources(body)) {
        const asset = resolveAssetPath(path, src);
        if (!asset) throw new Error(`Image must reference a canonical local assets/ path: ${src}`);
        if (files.has(asset)) continue;
        const image = await readSource(root, asset);
        checkImage(asset, image);
        files.set(asset, image);
      }
      entries.push(entry);
      files.set(path, bytes);
    } catch (error) {
      throw new Error(`${path}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  }
  return { entries: entries.sort(byUpdatedAt), files };
}

function contains(parent: string, path: string): boolean {
  const rel = relative(parent, path);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`));
}

async function outputDirectory(root: string, outDir: string): Promise<string> {
  const output = resolve(root, outDir);
  if (output === root || !contains(root, output) || ['docs', 'assets', 'site', '.git', '.github', 'node_modules', '.notebook'].some((name) => contains(join(root, name), output))) {
    throw new Error('Index output must be a separate generated directory inside the repository.');
  }
  let current = root;
  for (const segment of relative(root, output).split(sep)) {
    current = join(current, segment);
    const stat = await statIfPresent(current);
    if (stat && !stat.isDirectory()) throw new Error(`Index output path must not contain symlinks or files: ${current}`);
  }
  return output;
}

interface BuildOptions {
  rootDir?: string;
  outDir?: string;
  mode?: string;
  env?: NodeJS.ProcessEnv;
}

export async function buildIndex({ rootDir = repoRoot, outDir = 'dist', mode = 'production', env }: BuildOptions = {}): Promise<PublicIndex> {
  const root = await realpath(rootDir);
  const output = await outputDirectory(root, outDir);
  const settings = env ?? { ...process.env, ...loadEnv(mode, root, 'VITE_NOTEBOOK_') };
  // Validate everything before touching the previous generated snapshot.
  const { entries, files } = await collect(root);
  const index: PublicIndex = { version: 1, commit: indexCommit(root, settings), entries };
  const config = repoConfig(settings);
  await mkdir(output, { recursive: true });
  for (const name of ['docs', 'assets']) await rm(join(output, name), { recursive: true, force: true });
  for (const [path, bytes] of files) {
    const target = join(output, path);
    await mkdir(resolve(target, '..'), { recursive: true });
    await writeFile(target, bytes);
  }
  const noJekyll = join(output, '.nojekyll');
  await rm(noJekyll, { force: true });
  await writeFile(noJekyll, '');
  for (const [name, contents] of [['index.json', index], ['site-config.json', config]] as const) {
    const target = join(output, name);
    await rm(target, { force: true });
    await writeFile(target, `${JSON.stringify(contents, null, 2)}\n`);
  }
  return index;
}

async function main(args: string[]): Promise<void> {
  const options: BuildOptions = {};
  for (let i = 0; i < args.length; i += 2) {
    const [flag, value] = args.slice(i, i + 2);
    if (!value || value.startsWith('--')) throw new Error('Usage: build-index.ts [--out <dir>] [--mode <mode>]');
    if (flag === '--out') options.outDir = value;
    else if (flag === '--mode') options.mode = value;
    else throw new Error(`Unknown argument: ${flag}`);
  }
  const index = await buildIndex(options);
  console.log(`Indexed ${index.entries.length} documents in ${options.outDir ?? 'dist'}.`);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
