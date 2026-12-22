import { dump } from 'js-yaml';
import { isDocPath, parseMarkdown, serializeMarkdown } from '../core/documents';
import type { NotebookStore } from '../core/drafts';
import { prepareImage } from '../core/images';
import { renderMarkdown } from '../core/markdown';
import { publishDraft } from '../core/publish';
import type { Attachment, DocType, Draft, Overlay, RepoConfig } from '../core/types';
import { action, copy, download, el, errorText, pullRequestLink, slugFromPath, TYPE_LABELS } from './ui';

const templates: Record<DocType, string> = {
  note: '在哪儿遇到的？把后来还想找到的关键信息记在这里。\n\n```bash\n$ \n```\n',
  essay: '## 从哪里说起\n\n先记下这篇文章里最想说明的事。\n\n## 再往前一点\n\n',
  walkthrough: '::: step 准备\n\n在这儿粘贴第一张截图，再写下这一步要做什么。\n\n:::\n\n::: step 验证结果\n\n记下判断成功的方式。\n\n:::\n',
};

export function newDraft(type: DocType): Draft {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  return {
    id, path: `docs/${type}-${now.slice(0, 10)}-${id.slice(0, 8)}.md`,
    meta: { type, title: '', summary: '', category: '', tags: [], createdAt: now, updatedAt: now },
    body: templates[type], attachments: [], savedAt: now,
  };
}

export function exportDraft(draft: Draft): void {
  // Incomplete drafts must be exportable even when release validation rejects their frontmatter.
  let content: string;
  try { content = serializeMarkdown(draft.meta, draft.body); }
  catch { content = `---\n${dump(draft.meta, { lineWidth: -1, noRefs: true })}---\n\n${draft.body}`; }
  download(new Blob([content], { type: 'text/markdown;charset=utf-8' }), `${slugFromPath(draft.path)}.md`);
}

export function draftExits(draft: () => Draft, repo: RepoConfig, notify: (text: string, failure?: boolean) => void): HTMLElement {
  const container = el('div', 'draft-exits');
  const row = el('div', 'button-row');
  row.append(action('下载为 .md', () => exportDraft(draft())));
  if (repo.owner && repo.repo) {
    const manual = el('input');
    manual.readOnly = true;
    manual.hidden = true;
    manual.setAttribute('aria-label', '可手动复制的提 PR 链接');
    const show = action('复制提 PR 链接', () => {
      manual.value = pullRequestLink(repo, draft());
      void copy(manual.value).then(() => notify('提 PR 链接已复制。'), () => {
        manual.hidden = false;
        manual.focus();
        manual.select();
      });
    });
    row.append(show);
    container.append(row, manual, el('p', 'small-hint', '提 PR 前，先在 GitHub 建好 docs/<文档标识> 分支，再把下载的 Markdown 与图片按原路径上传；复制链接不会自动上传。'));
  } else {
    container.append(row, el('p', 'small-hint', '站点配置了目标 GitHub 仓库后，也可以复制提 PR 链接。'));
  }
  return container;
}

function label(text: string, control: HTMLInputElement | HTMLTextAreaElement, hint?: string): HTMLLabelElement {
  const wrap = el('label', 'editor-field');
  wrap.append(el('span', 'field-label', text), control);
  if (hint) wrap.append(el('small', 'small-hint', hint));
  return wrap;
}

interface EditorOptions {
  draft: Draft;
  store: NotebookStore;
  repo: RepoConfig;
  token: string;
  resolveImage(path: string, src: string): string | null;
  notify(text: string, failure?: boolean): void;
  onPublished(result: Overlay, remaining?: Draft): void;
  onDuplicate(draft: Draft): Promise<void>;
}
export interface ActiveEditor {
  element: HTMLElement;
  flush(): Promise<void>;
  shouldWarn(): boolean;
  busy(): boolean;
  dispose(): void;
}

export function renderEditor(opts: EditorOptions): ActiveEditor {
  let draft = opts.draft;
  let dirty = false;
  let warn = Boolean(draft.job);
  let disposed = false;
  let working = false;
  let acceptingImages = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let queue = Promise.resolve();
  const urls = new Map<Blob, string>();
  const root = el('section', 'editor-page');
  const top = el('header', 'page-heading');
  top.append(el('p', 'eyebrow', TYPE_LABELS[draft.meta.type]), el('h1', '', draft.baseSha ? '接着写这一篇' : '这一篇，先写下来'));
  root.append(top);
  const form = el('form', 'editor-form');
  const metadata = el('div', 'editor-metadata');
  const title = el('input'); title.value = draft.meta.title; title.required = true; title.maxLength = 160;
  const slug = el('input'); slug.value = slugFromPath(draft.path); slug.pattern = '[a-z0-9]+(?:-[a-z0-9]+)*'; slug.maxLength = 100; slug.required = true;
  const summary = el('textarea'); summary.value = draft.meta.summary; summary.rows = 2; summary.required = draft.meta.type === 'essay'; summary.maxLength = 1000;
  const tags = el('input'); tags.value = draft.meta.tags.join('，'); tags.required = draft.meta.type === 'essay';
  const category = el('input'); category.value = draft.meta.category; category.maxLength = 80;
  const body = el('textarea', 'editor-source'); body.value = draft.body; body.spellcheck = false; body.rows = 18;
  metadata.append(label('标题', title), label('文档标识', slug, '小写字母、数字与短横线；决定分享链接。'),
    label(draft.meta.type === 'essay' ? '摘要（必填）' : '摘要', summary, draft.meta.type === 'note' ? '留空就从第一个代码块前取。' : undefined),
    label(draft.meta.type === 'essay' ? '标签（必填）' : '标签', tags, '用逗号分开，如终端，排查'), label('分类', category));
  form.append(metadata);
  const tools = el('div', 'editor-tools button-row');
  const upload = el('input'); upload.type = 'file'; upload.accept = 'image/png,image/webp,image/jpeg'; upload.multiple = true; upload.hidden = true;
  const importFile = el('input'); importFile.type = 'file'; importFile.accept = '.md,.markdown,text/markdown,text/plain'; importFile.hidden = true;
  const importButton = action('选 Markdown 文件', () => importFile.click());
  const imageButton = action('加截图', () => upload.click());
  const preview = el('div', 'editor-preview'); preview.hidden = true;
  const switchPreview = action('预览', () => {
    preview.hidden = !preview.hidden;
    switchPreview.setAttribute('aria-expanded', String(!preview.hidden));
    switchPreview.textContent = preview.hidden ? '预览' : '收起预览';
    if (!preview.hidden) updatePreview();
  });
  switchPreview.setAttribute('aria-expanded', 'false');
  const attachments = el('ul', 'attachment-list');
  const pad = el('div', 'editor-pad');
  tools.append(imageButton, importButton, switchPreview, upload, importFile);
  pad.append(label('正文（Markdown）', body), el('p', 'small-hint', '可以把 Markdown 拖进来；把截图粘贴或拖到这里，就会插入相对路径。'), attachments, preview);
  form.append(tools, pad);
  const controls = el('div', 'button-row publish-row');
  const send = el('button', 'button primary', draft.job ? '重试提交' : '这篇写好了，提交'); send.type = 'submit';
  const duplicate = action('把当前内容另存草稿', () => {
    if (working || acceptingImages) return;
    void flush().then(async () => {
      const { job: _frozen, ...copy } = draft;
      await opts.onDuplicate({ ...copy, id: crypto.randomUUID(), savedAt: new Date().toISOString() });
    }).catch((error) => opts.notify(errorText(error), true));
  });
  duplicate.hidden = !draft.job;
  const status = el('p', 'small-hint', draft.job ? '有一次未完成的提交；会先重试当时的版本。另存可修改内容，原提交进度会保留。' : '更改会自动存为本机草稿。');
  status.setAttribute('role', 'status');
  controls.append(send, action('只存草稿', () => { void flush().then(() => opts.notify('草稿已留在此浏览器。'), (err) => opts.notify(errorText(err), true)); }), duplicate);
  form.append(controls, status);
  root.append(form, draftExits(() => draft, opts.repo, opts.notify));
  updateAttachments();

  function readControls(bump: boolean): Draft {
    const candidate = `docs/${slug.value}.md`;
    const next = bump ? new Date(Math.max(Date.now(), new Date(draft.savedAt).getTime() + 1)).toISOString() : draft.savedAt;
    return { ...draft, path: !draft.baseSha && !draft.job && isDocPath(candidate) ? candidate : draft.path, savedAt: next,
      meta: { ...draft.meta, title: title.value.trim(), summary: summary.value.trim(), category: category.value.trim(),
        tags: [...new Set(tags.value.split(/[,，、]/u).map((tag) => tag.trim()).filter(Boolean))] }, body: body.value };
  }

  function changed(): void {
    draft = readControls(true);
    dirty = warn = true;
    clearTimeout(timer);
    status.textContent = '正在记下草稿…';
    timer = setTimeout(() => { void flush().catch(() => {}); }, 200);
    updatePreview();
  }

  function flush(): Promise<void> {
    clearTimeout(timer);
    if (!dirty) return queue;
    const saved = draft;
    dirty = false;
    queue = queue.catch(() => {}).then(() => opts.store.saveDraft(saved)).then(() => {
      if (!disposed && !dirty && !working) status.textContent = saved.job ? '草稿已保存；重试会先发出上一次的版本。' : '草稿已留在此浏览器。';
    }, (error) => {
      dirty = true;
      if (!disposed) status.textContent = `草稿没存好：${errorText(error)} 请先下载一份。`;
      throw error;
    });
    return queue;
  }

  function updateAttachments(): void {
    slug.disabled = Boolean(draft.job || draft.baseSha || draft.attachments.length) || working || acceptingImages;
    attachments.replaceChildren();
    for (const image of draft.attachments) {
      const item = el('li');
      item.append(el('span', '', image.path), action('下载图片', () => download(image.blob, image.path.split('/').pop() ?? image.name), 'button quiet'));
      attachments.append(item);
    }
  }

  function updatePreview(): void {
    if (preview.hidden) return;
    preview.replaceChildren(renderMarkdown(body.value, (src) => {
      const image = draft.attachments.find((item) => src === `../${item.path}`);
      if (!image) return opts.resolveImage(draft.path, src);
      let url = urls.get(image.blob);
      if (!url) { url = URL.createObjectURL(image.blob); urls.set(image.blob, url); }
      return url;
    }));
  }

  async function addImages(files: File[]): Promise<void> {
    if (working || acceptingImages || !files.length) return;
    acceptingImages = true;
    send.disabled = imageButton.disabled = true;
    slug.disabled = true;
    status.textContent = '正在把截图收进草稿…';
    try {
      for (const file of files) {
        const assetPath = `assets/${new Date().getFullYear()}/${slugFromPath(draft.path)}/${crypto.randomUUID()}-img-${draft.attachments.length + 1}`;
        const image: Attachment = await prepareImage(file, assetPath);
        if (disposed) break;
        draft = { ...draft, attachments: [...draft.attachments, image] };
        const start = body.selectionStart;
        const name = image.name.replace(/[\r\n\[\]\\]/gu, ' ');
        body.setRangeText(`\n\n![${name}](../${image.path})\n\n`, start, body.selectionEnd, 'end');
        changed();
        await flush();
      }
      updateAttachments();
      if (!disposed) opts.notify('截图已放进草稿。');
    } catch (error) {
      if (!disposed) opts.notify(errorText(error), true);
    } finally {
      acceptingImages = false;
      send.disabled = imageButton.disabled = false;
      updateAttachments();
    }
  }

  async function importMarkdown(file: File): Promise<void> {
    if (working || acceptingImages) return;
    if (file.size > 2_000_000) { opts.notify('Markdown 文件太大，先拆成小一点的文档。', true); return; }
    if (!confirm('用导入的 Markdown 替换当前正文？')) return;
    try {
      const source = await file.text();
      if (disposed) return;
      try {
        const data = parseMarkdown(source);
        body.value = data.body;
        title.value = data.meta.title;
        summary.value = data.meta.summary;
        category.value = data.meta.category;
        tags.value = data.meta.tags.join('，');
      } catch {
        body.value = source;
        if (!title.value) title.value = file.name.replace(/\.(md|markdown)$/iu, '');
      }
      changed();
      await flush();
      opts.notify('Markdown 已放进草稿。');
    } catch (error) { opts.notify(errorText(error), true); }
  }

  form.addEventListener('input', (event) => {
    if (event.target !== upload && event.target !== importFile) changed();
  });
  upload.addEventListener('change', () => { void addImages([...upload.files ?? []]); upload.value = ''; });
  importFile.addEventListener('change', () => { if (importFile.files?.[0]) void importMarkdown(importFile.files[0]); importFile.value = ''; });
  body.addEventListener('paste', (event) => {
    const items = event.clipboardData;
    let files = [...items?.files ?? []].filter((file) => file.type.startsWith('image/'));
    if (!files.length) files = [...items?.items ?? []].flatMap((item) => {
      const file = item.kind === 'file' && item.type.startsWith('image/') ? item.getAsFile() : null;
      return file ? [file] : [];
    });
    if (files.length) { event.preventDefault(); void addImages(files); }
  });
  root.addEventListener('dragover', (event) => {
    if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
  });
  root.addEventListener('drop', (event) => {
    const files = [...event.dataTransfer?.files ?? []];
    if (!files.length) return;
    event.preventDefault();
    const markdown = files.find((file) => /\.(md|markdown)$/iu.test(file.name));
    if (markdown) void importMarkdown(markdown);
    else void addImages(files);
  });
  form.noValidate = true;
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (working || acceptingImages) return;
    // A frozen job remains retryable even if the user has since made incomplete changes.
    if (!draft.job && !form.reportValidity()) return;
    void publish();
  });

  async function publish(): Promise<void> {
    working = true;
    send.disabled = imageButton.disabled = importButton.disabled = true;
    for (const control of [title, summary, tags, category, body, slug]) control.readOnly = true;
    status.textContent = '正在把这一篇交给 GitHub…';
    try {
      await flush();
      const current = draft;
      const result = await publishDraft(current, opts.repo, opts.token, opts.store);
      const remaining = await opts.store.getDraft(current.id);
      warn = false;
      opts.onPublished(result, remaining);
    } catch (error) {
      let saved: Draft | undefined;
      try { saved = await opts.store.getDraft(draft.id); } catch { /* Keep the editor text if storage is unavailable. */ }
      if (saved?.job) draft = { ...draft, job: saved.job };
      duplicate.hidden = !draft.job;
      warn = true;
      send.textContent = '重试提交';
      status.textContent = `${errorText(error)} 可以重试，或先下载一份。`;
      opts.notify(errorText(error), true);
    } finally {
      working = false;
      for (const control of [title, summary, tags, category, body, slug]) control.readOnly = false;
      send.disabled = imageButton.disabled = importButton.disabled = false;
      updateAttachments();
    }
  }

  return { element: root, flush, shouldWarn: () => warn, busy: () => working || acceptingImages, dispose: () => {
    disposed = true;
    clearTimeout(timer);
    for (const url of urls.values()) URL.revokeObjectURL(url);
  } };
}
