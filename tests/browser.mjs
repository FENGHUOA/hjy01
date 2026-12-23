import { chromium } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'

// Serve only mocked responses, including the Pages subpath; never contact GitHub.
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined})
const page=await browser.newPage({viewport:{width:1280,height:850}})
page.setDefaultTimeout(6500)
const base='https://reader-fixture.github.io/notes/'
const tokenKey='notes:reader-fixture/notes:main:pat'
const otherTokenKey='notes:other/notes:main:pat'
const errors=[]
page.on('pageerror',e=>errors.push(e.message))
const pathOf=url=>new URL(url).pathname
const hash=data=>createHash('sha1').update(data).digest('hex')
let commit=hash('before'), published, uploads=0
const index=JSON.parse(await readFile('dist/index.json','utf8'))
assert.equal(index.documents.length,0,'Run on the initial empty collection')
const types={js:'text/javascript',css:'text/css',html:'text/html',json:'application/json',svg:'image/svg+xml',md:'text/markdown'}
await page.route('**/*',async r=>{
  const req=r.request(),url=req.url(),path=pathOf(url)
  if(url.startsWith(base)) {
    const file=path.slice('/notes/'.length)||'index.html'
    if(file==='index.json')return r.fulfill({json:index})
    if(file.startsWith('docs/')&&file!=='docs/about.md'&&published)return r.fulfill({body:published.markdown})
    return r.fulfill({path:'dist/'+file,contentType:types[file.split('.').at(-1)]})
  }
  if(url.startsWith('https://github.com/reader-fixture.png'))return r.fulfill({status:404})
  if(!url.startsWith('https://api.github.com/repos/reader-fixture/notes'))return r.abort()
  if(path.endsWith('/notes'))return r.fulfill({json:{permissions:{push:true}}})
  if(path.endsWith('/git/ref/heads/main'))return r.fulfill({json:{object:{sha:commit}}})
  if(path.includes('/contents/')) {
    if(req.method()==='GET')return published ? r.fulfill({json:{sha:published.sha,type:'file',encoding:'base64',content:published.content}}) : r.fulfill({status:404})
    const {content,sha}=req.postDataJSON()
    assert.equal(sha,published?.sha)
    const bytes=Buffer.from(content,'base64'), markdown=bytes.toString()
    published={content,markdown,sha:hash(`blob ${bytes.length}\0${markdown}`)}
    commit=hash(markdown);uploads++
    return r.fulfill({json:{commit:{sha:commit},content:{sha:published.sha}}})
  }
  if(path.includes('/compare/'))return r.fulfill({json:{status:'behind'}})
  return r.fulfill({status:404})
})
const go=async hash=>{await page.goto(base+hash)}
const fit=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),page.url())
try {
  await go('#/');await page.waitForSelector('.home');await page.waitForSelector('.avatar img',{state:'detached'})
  assert.equal(await page.locator('.avatar').innerText(),'R')
  assert.equal(await page.locator('.address').innerText(),'github.com/reader-fixture')
  assert.equal(await page.locator('.mode').innerText(),'当前为阅读模式')
  assert.deepEqual(await page.locator('#bar nav').locator('a,button').allTextContents(),['搜索','首页','文档','关于'])
  for(const width of [320,390,768,900,1150,1151,1280]) {
    await page.setViewportSize({width,height:850})
    for(const [hash,selector] of [['#/','.home'],['#/about','.prose'],['#/docs','.documents'],['#/settings','.manage']]) {
      await go(hash);await page.waitForSelector(selector);await fit()
      assert.equal(await page.locator('[href="#/new"]').count(),0)
      assert.equal(await page.locator('#bar input[type=search]').count(),0)
      assert.equal(await page.locator('.search-dialog').count(),0)
    }
    await page.locator('#search-toggle').click()
    const searchInput=page.locator('#modal-search')
    assert.ok(await searchInput.isVisible())
    assert.equal(await searchInput.getAttribute('placeholder'),'请输入关键字')
    assert.equal(await page.locator('#search-toggle').getAttribute('aria-expanded'),'true')
    assert.match(await page.locator('.search-results').innerText(),/输入关键字/)
    await searchInput.fill('Git')
    assert.equal(new URL(page.url()).hash,'#/settings','Search must not open a separate page')
    assert.equal(await page.locator('#bar input[type=search]').count(),0)
    await fit()
    await page.keyboard.press('Escape')
    await page.locator('.search-dialog').waitFor({state:'detached'})
    assert.equal(await page.locator('#search-toggle').getAttribute('aria-expanded'),'false')
    if(width===320) {
      await page.locator('#search-toggle').click()
      await page.mouse.click(3,830)
      await page.locator('.search-dialog').waitFor({state:'detached'})
    }
  }
  await page.setViewportSize({width:1400,height:850})
  await go('#/');await page.waitForSelector('.home')
  await page.locator('#search-toggle').click()
  assert.equal(await page.locator('input[type=search]').count(),1)
  assert.equal(await page.locator('#bar input[type=search]').count(),0)
  assert.equal(await page.locator('.search-results .search-hit').count(),0)
  const positions=await page.evaluate(()=>{
    const nav=document.querySelector('#bar nav').getBoundingClientRect()
    const last=document.querySelector('#bar nav a:last-child').getBoundingClientRect()
    const mode=document.querySelector('#bar .mode').getBoundingClientRect()
    const modal=document.querySelector('.search-dialog').getBoundingClientRect()
    const backdrop=getComputedStyle(document.querySelector('.search-dialog'),'::backdrop')
    return {navRight:nav.right,lastRight:last.right,modeLeft:mode.left,modalLeft:modal.left,modalTop:modal.top,modalWidth:modal.width,modalHeight:modal.height,blur:backdrop.backdropFilter||backdrop.webkitBackdropFilter}
  })
  assert.ok(positions.lastRight>=positions.navRight-8,'Navigation tabs must align to the right')
  assert.ok(positions.navRight<positions.modeLeft,'Author mode must stay to the right of navigation')
  assert.ok(positions.modalLeft>0&&positions.modalTop>0&&positions.modalWidth<1400&&positions.modalHeight<850,'Search dialog must be floating, not full-screen')
  assert.match(positions.blur,/blur\(/,'The rest of the page must be blurred')
  await page.getByRole('button',{name:'关闭搜索'}).click()
  await page.locator('.search-dialog').waitFor({state:'detached'})
  await go('#/settings');await page.waitForSelector('.manage')
  // A prior release stored the PAT in localStorage. Only this repository's old key is removed.
  await page.evaluate(([current,other])=>{
    localStorage.setItem(current,'github_pat_old')
    localStorage.setItem(other,'github_pat_unrelated')
  },[tokenKey,otherTokenKey])
  await page.reload();await page.waitForSelector('.manage')
  assert.deepEqual(await page.evaluate(([current,other])=>({
    current:localStorage.getItem(current),other:localStorage.getItem(other),session:sessionStorage.getItem(current)
  }),[tokenKey,otherTokenKey]),{current:null,other:'github_pat_unrelated',session:null})
  assert.equal(await page.locator('[href="#/new"]').count(),0)
  await page.evaluate(other=>localStorage.removeItem(other),otherTokenKey)
  // fill() bypasses clipboard events and would miss a blocked paste.
  const pat=page.locator('input[type=password]')
  await page.context().grantPermissions(['clipboard-write'],{origin:new URL(base).origin})
  let submitted
  for(const width of [320,1280]) {
    await page.setViewportSize({width,height:850})
    const sample='github_pat_'+randomUUID()
    submitted=sample
    await page.evaluate(text=>navigator.clipboard.writeText(text),sample)
    await pat.click()
    await pat.press('ControlOrMeta+a')
    await pat.press('ControlOrMeta+v')
    assert.ok(await pat.evaluate((field,text)=>field.value===text,sample),`Native paste failed at ${width}px`)
    assert.match(await page.locator('#pat-hint').innerText(),/已输入 · 尚未验证/)
    assert.equal(await page.locator('.mode').innerText(),'当前为阅读模式')
    assert.deepEqual(await page.evaluate(key=>({local:localStorage.getItem(key),session:sessionStorage.getItem(key)}),tokenKey),{local:null,session:null})
  }
  await page.evaluate(()=>navigator.clipboard.writeText(''))
  console.log('OK: native paste and replace in masked PAT input, 320px and 1280px')
  await page.getByRole('button',{name:'验证并保存',exact:true}).click()
  await page.waitForSelector('a[href="#/drafts"]')
  assert.equal(await page.locator('.mode').innerText(),'当前为作者模式')
  assert.deepEqual(await page.evaluate(key=>({local:localStorage.getItem(key),session:sessionStorage.getItem(key)}),tokenKey),{local:null,session:submitted})
  await page.reload();await page.waitForSelector('a[href="#/drafts"]')
  assert.equal(await page.locator('.mode').innerText(),'当前为作者模式')
  assert.equal(await page.evaluate(key=>sessionStorage.getItem(key),tokenKey),submitted)
  await go('#/new')
  await page.locator('.option').first().click();await page.waitForSelector('.editor')
  await page.locator('.title').fill('终端笔记')
  await page.locator('.work textarea').fill('命令说明

```bash
$ git status --short
```')
  await page.waitForSelector('.terminal');await page.reload();await page.waitForSelector('.terminal')
  assert.equal(await page.locator('.title').inputValue(),'终端笔记')
  await page.locator('.editor-head .primary').click();await page.waitForSelector('.reader')
  const article=page.url();await page.reload();await page.waitForSelector('.reader .terminal')
  await go('#/');await page.waitForSelector('.home')
  await page.locator('#search-toggle').click()
  const searchInput=page.locator('#modal-search')
  await searchInput.fill('--short')
  assert.equal(new URL(page.url()).hash,'#/','Searching must keep the current page')
  await page.waitForSelector('.search-dialog .search-hit mark')
  assert.match(await page.locator('.search-dialog .search-hit').innerText(),/终端笔记/)
  assert.match(await page.locator('.search-dialog .search-results').innerText(),/找到 1 篇/)
  await searchInput.focus()
  await searchInput.evaluate(field=>field.setSelectionRange(2,4))
  await page.evaluate(()=>window.dispatchEvent(new Event('theme')))
  assert.ok(await searchInput.evaluate(field=>document.activeElement===field),'Header redraw must not disturb modal search focus')
  assert.deepEqual(await searchInput.evaluate(field=>[field.selectionStart,field.selectionEnd]),[2,4])
  await searchInput.fill('Git');await page.waitForSelector('.search-dialog .search-hit mark')
  assert.equal(new URL(page.url()).hash,'#/')
  await page.keyboard.press('Escape')
  await page.locator('.search-dialog').waitFor({state:'detached'})
  await page.locator('#bar .tools .tool').first().click()
  await page.locator('#search-toggle').click()
  await searchInput.fill('绝不存在的关键词')
  assert.equal(await page.locator('.search-dialog .search-hit').count(),0)
  assert.match(await page.locator('.search-dialog .search-results').innerText(),/没有找到/)
  await searchInput.fill('   ')
  assert.match(await page.locator('.search-dialog .search-results').innerText(),/输入关键字/)
  await searchInput.fill('--short')
  await page.waitForSelector('.search-dialog .search-hit mark')
  assert.equal(new URL(page.url()).hash,'#/')
  await page.getByRole('button',{name:'关闭搜索'}).click()
  await page.locator('.search-dialog').waitFor({state:'detached'})
  await go('#/');await page.locator('#search-toggle').click()
  await searchInput.fill('终端');await page.waitForSelector('.search-dialog .search-hit mark')
  await page.locator('.search-dialog .search-hit').click();await page.waitForSelector('.reader')
  assert.equal(page.url(),article)
  assert.equal(await page.locator('.search-dialog').count(),0)
  await go('#/search?q=--short');await page.waitForSelector('.documents .card mark')
  assert.equal(new URL(page.url()).hash,'#/docs?q=--short','Old search links must open existing document results')
  await go('#/docs?q=--short&type=note');await page.waitForSelector('.card mark')
  await page.reload();await page.waitForSelector('.card mark');await page.locator('.card').click()
  await page.waitForSelector('.reader');assert.equal(page.url(),article)
  await page.getByText('编辑',{exact:true}).click();await page.waitForSelector('.editor')
  await page.locator('.title').fill('更新的标题');await page.locator('.editor-head .primary').click()
  await page.waitForSelector('.reader');assert.equal(uploads,2)
  page.on('dialog',dialog=>dialog.accept());await page.getByText('移入回收站').click()
  await page.waitForSelector('.documents .empty');await go('#/trash');await page.getByText('恢复',{exact:true}).click()
  await page.waitForSelector('.reader');assert.equal(uploads,4)
  await go('#/new');await page.locator('.option').last().click();await page.waitForSelector('.editor')
  await page.locator('.work textarea').fill('## 截图

')
  await page.locator('.work textarea').evaluate(async body=>{
    const canvas=document.createElement('canvas'); canvas.width=1600;canvas.height=800
    const ctx=canvas.getContext('2d'), image=ctx.createImageData(1600,800)
    for(let i=0;i<image.data.length;i++) image.data[i]=Math.random()*256
    ctx.putImageData(image,0,0)
    const file=await new Promise(resolve=>canvas.toBlob(resolve))
    const data=new DataTransfer(); data.items.add(new File([file],'screenshot.png',{type:file.type}))
    body.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true}))
  })
  await page.waitForSelector('.preview img[src^="blob:"]');await page.reload();await page.waitForSelector('.preview img[src^="blob:"]')
  assert.match(await page.locator('.work textarea').inputValue(),/\.\.\/assets\/\d{4}\//)
  assert.equal(await page.locator('.preview img').evaluate(i=>i.naturalWidth),1400)
  await page.locator('.zoom-image').click();await page.waitForSelector('dialog');await page.keyboard.press('Escape')
  await page.setViewportSize({width:320,height:840});await fit()
  await go('#/settings')
  await page.evaluate(key=>localStorage.setItem(key,'github_pat_old'),tokenKey)
  await page.getByRole('button',{name:'清除本地令牌'}).click()
  await page.locator('.mode').getByText('当前为阅读模式').waitFor()
  assert.deepEqual(await page.evaluate(key=>({local:localStorage.getItem(key),session:sessionStorage.getItem(key)}),tokenKey),{local:null,session:null})
  assert.equal(await page.locator('[href="#/new"]').count(),0)
  await go('#/');await page.waitForSelector('.home')
  await page.locator('#search-toggle').click()
  await page.locator('#modal-search').fill('--short')
  await page.waitForSelector('.search-dialog .search-hit mark');await fit()
  assert.equal(await page.locator('.mode').innerText(),'当前为阅读模式')
  assert.equal(await page.locator('[href="#/new"]').count(),0)
  await go('#/drafts');await page.waitForSelector('.manage .panel')
  assert.equal(await page.getByText('重新提交').count(),0)
  assert.ok(await page.getByRole('button',{name:'下载 .md'}).count(),'Clearing the PAT must retain the IndexedDB draft')
  assert.deepEqual(errors,[])
  console.log('OK: subpath, navigation, 320–1280px, settings, IndexedDB, publish, search, edit, trash/restore, paste/compress, lightbox, read-only fallback')
} catch(error) {console.error(page.url(),await page.locator('body').textContent(),errors);throw error}
finally {await browser.close()}
