# 纸间杂记

一个由 GitHub Pages 托管的个人文档站。技术笔记、长文、截图教程各有布局；读者不需要登录。正式内容是仓库里的 Markdown 与图片，站点构建后只是 HTML、CSS、JavaScript 和静态数据，不需要 Node 服务、数据库或上传后端。

## 本地运行

使用 Node.js **22.22.2+（22.x LTS）** 与 npm。所有命令都在本项目根目录执行。

```sh
npm ci
npm test
npm run dev
```

`npm run dev` 会先生成一次本地索引。手动改动磁盘上的 `docs/` 或 `assets/` 时，重启开发服务器可刷新快照。生成和预览静态产物：

```sh
npm run build
npm run preview
```

`dist/` 可由任意静态服务器提供。不要直接用 `file://` 打开，因为站点会通过 HTTP 请求索引和正文。开发时如果要验证真实写入，复制 `.env.example` 为 `.env`，填 `VITE_NOTEBOOK_OWNER`、`VITE_NOTEBOOK_REPO`、`VITE_NOTEBOOK_BRANCH`（只填公开坐标，不填令牌），然后重新运行开发服务器。建议用独立的测试仓库。

## 部署到 GitHub Pages

1. 在 GitHub 创建或选择仓库，把本项目内容放到**仓库根目录**。`docs/` 是 Markdown 源目录，并不是 Pages 发布根目录。初次不必复制 `examples/` 到 `docs/`。
2. 打开仓库 **Settings → Pages → Build and deployment → Source → GitHub Actions**。
3. 向默认分支推送项目，或在 **Actions** 中手动运行部署工作流。工作流测试、构建并上传 `dist/`；部署完成后，从 **Settings → Pages** 或 Actions 的部署输出打开站点。工作流在构建任务标明 `contents: write`，部署任务仅授权 `pages: write` / `id-token: write`。
4. **子路径无需手填仓库名。** `vite.config.ts` 使用 `base: './'`，运行时资源相对站点目录解析。项目站点一般形如 `https://<owner>.github.io/<repo>/`，账号站点或自定义域名可直接使用站点根。深链形如 `/#/doc/my-note`，筛选形如 `/#/?type=note&tag=终端`；片段路由不会让 Pages 请求一个不存在的子页面，不需要 404 回写脚本。
5. 构建默认从 Actions 的仓库与默认分支环境变量生成公开 `site-config.json`。若手工发布到 `gh-pages` 或另一个静态目录，先提供上述三个 `VITE_NOTEBOOK_*` 坐标并执行构建，只上传 **`dist/` 内容**；若选择 Pages 的分支发布方式，保留产物内的 `.nojekyll`，以免 Jekyll 忽略 `_app/`。不要把含完整仓库源码的目录当产物发布。

直接写入的目标分支必须允许该用户通过 Contents API 提交。不建议为了本应用关闭已有的组织规则或分支保护；若目标仓库要求所有更改先走 PR，使用草稿出口或迁移至方案 B。无令牌访客看到的是 Pages 发布的内容，仍受 Pages 站点本身的访问权限约束。

## 给自己开启写作

在 GitHub 头像菜单打开 **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**。也可从站内设置进入。用下面的字段位置核对界面（示意，不是真实账号截图）：

```text
Generate new token
├─ Expiration             选择较短有效期
├─ Resource owner         选择目标仓库的所属账号
├─ Repository access      Only select repositories → 只选目标仓库
└─ Permissions
   ├─ Repository permissions → Contents → Read and write
   └─ Metadata → Read-only（GitHub 自动添加，无需改动）
```

不要用 Classic PAT，不要额外授予 Actions、Workflows、Pull requests 或组织权限。如果组织要求批准，请等批准完成再试。只在站点的 **设置** 粘贴令牌。站点不能替你确认 PAT 的权限上限，第一次保存成功才证明它能写目标分支，最小权限仍须在 GitHub 创建时勾选。

**为什么用方案 A：**个人写、朋友读，不需要额外运行时或用户系统。浏览器直接向固定的 `api.github.com` 发 Contents API 请求，令牌只保存在当前浏览器的 `localStorage`，不会写进站点源码、草稿、仓库、URL 或提交记录。Markdown 渲染禁用原始 HTML并使用 DOMPurify；字体无网络依赖。

**风险与撤销：**同一域名下的其他应用、恶意浏览器扩展或站点源码供应链都可能读取令牌，子路径并不是隔离边界。建议只在可信设备上使用，避免与不可信的 Pages 站点共用域名。站内 **一键清除令牌** 会退出本机写作模式，但不会使令牌失效；怀疑泄漏时，立即去 GitHub 的 Fine-grained tokens 页面撤销该令牌，并检查异常提交。截图、待提交记录和软删除正文一旦写进公开仓库，就可能从源码或 Git 历史找到；不要存秘密或私密截图。

**方案 B（未实现）：**开放写入时，把固定仓库的提交权限移到受信的 Worker/Function 或 GitHub App，把认证、角色校验、路径白名单、速率限制和审计移到服务端，浏览器只发文档与图片。也可由认证中转触发 `repository_dispatch`，让 Actions 用专用凭据提交。不要把调度用令牌下发浏览器。保留现有草稿、增量合并与公开发布契约即可迁移。

## 文档、图片与恢复

- 形态字段固定为 `type: note | essay | walkthrough`。`title`、`createdAt`、`updatedAt` 必填，长文另需 `summary` 和非空 `tags`。文件是 `docs/<小写标识>.md`。模板见 [技术笔记](examples/note.md)、[长文](examples/essay.md)、[截图教程](examples/walkthrough.md)；不会自动发布。截图模板中的示意图链接发布前要换成上传后的相对路径。
- 截图支持粘贴或拖拽 PNG、WebP、JPEG；大于 1 MB 的图片在浏览器缩小，宽度不超过 1400 px，保留原格式。编辑器插入 `../assets/<年份>/<标识>/…`，不把图片内容内联到 Markdown。截图教程可用 `::: step 标题`、`::: compare 标题`（内用 `###` 划分）和 `::: figure 标题`（Markdown 图片 title 作为图注）。
- 带附件的提交先写 `.notebook/pending/` 记录，再分别写入图片与 Markdown。中断后优先从原浏览器草稿重试，已写的文件可识别，不重复上传。暂存图片不进 Pages；正文与引用图齐备后才发布。若放弃一笔提交且本机草稿已丢失：先停用原标签页，检查记录中的目标和哈希，再确认对应图片没有被任何正式或回收站文档引用，也没有另一笔提交在复用，最后才手工删除那些未引用文件与待提交记录。不要按文件时间批量删除。
- 内容和截图先写进 IndexedDB。无网络、API 失败时可重试，也能下载 `.md` 和单独下载图片。清除令牌后，仍可在同一浏览器导出已有草稿，但无令牌不能新增或改写。**复制提 PR 链接**不会自动建分支或上传：在 GitHub 建 `docs/<文档标识>` 分支，把导出的文件按原路径添加，再打开复制的对比链接。清除站点数据或更换浏览器不会带走草稿；先导出再清理。离线不是整站预下载，只有浏览器已经缓存的资源可读。
- 更新带文件 SHA。遇到 409 时重取，确认仍是原版本才自动重试一次；真正的正文冲突会中止并保留草稿，可导出后对照最新仓库内容合并。软删除写 `deleted: true`，原文件路径不变；公开列表、搜索和产物都不包含回收站内容，写作者可以恢复。

### 为什么写完立即可见

Contents API 成功后，正文、索引条目、图片和提交标识先写进 IndexedDB 本地增量，列表和搜索立即使用。默认分支的 push 随后触发 Actions 扫描仓库，生成公共 `index.json` 和只包含公开正文与引用图片的静态产物；缺少引用图片的快照会让构建失败，而不是覆盖有效部署。下次取得公共索引时，只有匹配同一文件版本或确认已包含本地提交，才清除那条增量。其他浏览器/访客要等新快照发布，不会读到你浏览器里的草稿。

## 首次运行自检

- [ ] 新仓库 `docs/` 只有占位文件。打开 Pages，看到「第一页，还空着」和阅读模式；没有写操作或空白页面。
- [ ] 建只绑定此仓库的 Fine-grained PAT，保存后出现「随手记」和回收站；不需要访问 IDE。
- [ ] 写一篇技术笔记，带一条 bash 命令。提交成功后在列表里立即看到它，刷新后仍在；从 GitHub 的提交历史确认落库。
- [ ] 新建截图教程，粘贴截图，确认 `assets/` 有图且 Markdown 只有相对链接；打开大图。模拟断网后恢复，草稿仍在，能重试或导出。
- [ ] 等 Actions 部署后，在无痕窗口或另一浏览器（无令牌）打开分享链接；能读正文、搜索命令片段、筛选、放大图片，不能写入。
- [ ] 编辑、软删除、恢复一篇文档，确认公共索引更新；切换暗色和系统模式，在 320px 宽度打开长文目录。

可选项：本地操作审计、RSS/sitemap、快速记一条浮窗 **未实现**。默认全文检索适合个人体量；超过 500 篇时界面会提示可换成 FlexSearch。
