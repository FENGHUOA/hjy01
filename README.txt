慢写 / SLOW NOTES
=================
一个原生 HTML、CSS、JavaScript 个人博客。无构建步骤，无后端，无在线字体或前端库。

本地预览
--------
在 personal-blog 目录内运行：
  python3 -m http.server 8000 --bind 127.0.0.1
在浏览器打开 http://127.0.0.1:8000/ 。按 Ctrl+C 停止服务。
也可以直接双击 index.html；建议使用本地服务器预览，效果与 GitHub Pages 一致。

开始写作
--------
1. 用自己的名字和介绍替换 index.html 中的「关于慢写」。
2. 复制 posts/morning-walk.html，换个文件名，并修改 title、日期、分类、标题、正文和文末链接。
3. 在 index.html 的 .posts-grid 中复制一张 .post-card，更新链接、日期、标题和摘要。
   data-category 可用 life、travel、making；添加新分类时，在 .filters 中增加对应的 data-filter 按钮。
4. 封面在 assets/cover.webp，替换时也请更新 index.html 里的图片 alt 文本。

发布到 GitHub Pages
-------------------
1. 将 personal-blog 目录里的内容推送到公开 GitHub 仓库的 main 分支；确保 index.html 在仓库根目录。
2. 打开仓库的 Settings → Pages → Source，选择 Deploy from a branch。
3. Branch 选 main，目录选 / (root)，点击 Save。
4. 等 GitHub 部署完成，在 Settings → Pages 打开网站链接：
   https://你的用户名.github.io/仓库名/
   如果仓库名正好是「你的用户名.github.io」，网址为 https://你的用户名.github.io/ 。

所有站内链接都是相对路径；仓库名变更时无需修改页面里的资源路径。
