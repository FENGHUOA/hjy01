import { ArrowRight, ArrowUpRight, CalendarDays, CodeXml, Feather, Images, Plus, Search, Settings, Trash2, Files, Leaf, FileText, Github } from 'lucide'
import { config, github, profile, url } from '../config'
import { button,date,el,icon,input,link,picture, type Page } from '../components/ui'
import { headerSearchInput } from '../components/navbar'
import { api } from '../services/auth'
import { articles, imageResolver } from '../services/repository'
import { search } from '../services/search'
import { kinds,type Entry } from '../types'

function mark(text:string,q:string) {
  const fragment=document.createDocumentFragment()
  if(!q) {fragment.append(text); return fragment}
  const terms=q.split(/\s+/).filter(Boolean).map(t=>t.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'))
  const parts=text.split(new RegExp(`(${terms.join('|')})`,'ig'))
  parts.forEach((part,i)=>fragment.append(i%2?el('mark','',part):part))
  return fragment
}
export function sticker(e:Entry) {
  return el('span',`sticker ${e.type}`,icon({note:CodeXml,essay:Feather,walkthrough:Images}[e.type],16),kinds[e.type])
}
function card(e:Entry,src:(path:string)=>string,q='',snippet='') {
  const a=link('',`#/docs/${encodeURIComponent(e.slug)}`,'sheet card')
  const head=el('div','row',sticker(e))
  if(e.language) head.append(el('code','language',e.language))
  if(e.category) head.append(el('small','muted',e.category))
  const footer=el('div','row meta')
  for(const tag of e.tags) footer.append(el('span','tag','#',mark(tag,q)))
  const amount=e.type==='walkthrough'?`${e.imageCount} 张图`:`${e.wordCount.toLocaleString()} 字`
  footer.append(el('small','push row',icon(CalendarDays,14),date(e.updated),`· ${amount}`))
  if(e.type==='walkthrough' && e.cover) {
    const cover=picture(src(e.cover),'','cover'); cover.onerror=()=>cover.remove(); a.append(cover)
  }
  a.append(head,el('h2','',mark(e.title,q)),el('p','',mark(snippet||e.summary,q)),footer)
  return a
}
function identity() {
  const username=github.username
  const handle=username?profile:'#/settings'
  const avatar=link('',handle,'avatar')
  const img=picture(username?`${profile}.png?size=240`:url('hills.svg'),username||'山间落日')
  img.onerror=()=>avatar.replaceChildren(username.slice(0,1).toUpperCase()||'闲')
  avatar.append(img)
  const address=link(username?`github.com/${username}`:'配置 GitHub 身份',handle,'address',Github)
  address.append(icon(ArrowUpRight,14))
  const text=el('div','profile-info',el('h2','',username||config.site.title),address)
  if(github.bio) text.append(el('p','',github.bio))
  return el('aside','sheet profile',avatar,text,el('div','sprig',icon(Leaf,19)))
}
function empty() {
  const writer=api()
  const paper=el('section','sheet empty ruled',picture(url('desk.svg'),'','desk'),
    el('h2','',writer?'这里还什么都没有 —— 随手记第一篇':'笔记本刚刚翻开'),
    el('p','',writer?'选个模板，写两行说明，贴一段命令，就可以发布了。':'这里还什么都没有，第一篇笔记还在路上。'))
  if(writer) paper.append(link('记一篇','#/new','btn primary',Plus),el('small','','也可以拖一个 .md 文件到这里'))
  else paper.append(link('先去看看关于','#/about','btn primary',ArrowRight),el('small','','如果你是站主，去',link('设置','#/settings','ink',Settings),'填入 GitHub 令牌即可开始写作。'))
  return paper
}
export function home():Page {
  const all=articles(), images=imageResolver()
  const title=el('div','heading row',icon(Feather,26),el('h1','','最近写的'),el('span','count',`共 ${all.length} 篇`))
  const more=link('全部文档','#/docs','ink more'); more.append(icon(ArrowRight))
  const feed=el('section','feed',title,...(all.length?all.slice(0,config.homeRecentCount).map(e=>card(e,images.src)):[empty()]),more)
  return {node:el('div','home',feed,identity()),dispose:images.release}
}
export function searchPage(params:URLSearchParams):Page {
  const all=articles(), images=imageResolver()
  const count=el('span','count')
  const title=el('div','row heading',icon(Search,25),el('h1','','搜索文章'),count)
  const query=headerSearchInput()!
  query.value=(params.get('q')||'').slice(0,180)
  const results=el('div','results')
  const node=el('section','documents search-page',title)
  if(all.length>500) node.append(el('p','muted','已有 500 多篇笔记，检索变慢时可考虑 FlexSearch。'))
  node.append(results)
  function draw() {
    const q=query.value.trim()
    if(!q) {
      count.textContent=''
      results.replaceChildren(el('p','sheet empty','输入关键词，搜索标题、标签、正文或命令。'))
      return
    }
    const hits=search(all,new URLSearchParams({q}))
    count.textContent=`找到 ${hits.length} 篇`
    results.replaceChildren(...hits.map(h=>card(h.entry,images.src,q,h.snippet)))
    if(!hits.length) results.append(el('p','sheet empty',all.length?'没有找到匹配的文章，试试别的关键词。':'这里还没有文章可以搜索。'))
  }
  function onInput() {
    const q=query.value.trim()
    history.replaceState(null,'',`#/search${q?'?'+new URLSearchParams({q}):''}`)
    draw()
  }
  query.oninput=onInput
  draw()
  return {node,dispose:()=>{if(query.oninput===onInput)query.oninput=null;images.release()}}
}
export function documents(params:URLSearchParams):Page {
  const all=articles(), images=imageResolver()
  const title=el('div','row heading',icon(FileText,25),el('h1','','文档'),el('span','count',`共 ${all.length} 篇`))
  if(api()) title.append(link('草稿箱','#/drafts','push ink',Files),link('回收站','#/trash','ink',Trash2),link('记一篇','#/new','btn primary',Plus))
  const node=el('section','documents',title)
  const query=input('搜标题、命令，或者一行报错…',params.get('q')||'','search'); query.maxLength=180
  const filters=el('div','filters row')
  const results=el('div','results')
  const form=el('div','filterBox',el('label','lookup',icon(Search,21),query),filters)
  const options=(values:string[])=>Object.fromEntries([...new Set(values.filter(Boolean))].sort().map(x=>[x,x]))
  function select(name:string,placeholder:string,values:Record<string,string>) {
    const control=el('select'); control.setAttribute('aria-label',placeholder)
    control.add(new Option(placeholder,''))
    for(const [key,text] of Object.entries(values)) if(key) control.add(new Option(text,key))
    const initial=params.get(name)||''
    if(initial&&!Object.hasOwn(values,initial)) control.add(new Option(initial,initial))
    control.value=initial
    control.onchange=()=>update(name,control.value)
    filters.append(control)
  }
  select('type','全部形态',kinds); select('category','全部分类',options(all.map(e=>e.category)))
  select('tag','全部标签',options(all.flatMap(e=>e.tags))); select('sort','最近更新',{words:'字数最多'})
  filters.append(button('清空筛选',()=>{params=new URLSearchParams(); query.value=''; filters.querySelectorAll('select').forEach(s=>s.value=''); update('q','')},'ink'))
  function update(name:string,value:string) {
    if(value) params.set(name,value); else params.delete(name)
    history.replaceState(null,'',`#/docs${params.size?'?'+params:''}`)
    draw()
  }
  function draw() {
    const q=params.get('q')?.trim()||''
    const hits=search(all,params)
    results.replaceChildren(...hits.map(h=>card(h.entry,images.src,q,h.snippet)))
    if(!hits.length) results.append(all.length?el('p','sheet empty','没翻到这篇，换个关键词或清空筛选试试。'):empty())
  }
  query.oninput=()=>update('q',query.value.trim())
  if(all.length>500) node.append(el('p','muted','已有 500 多篇笔记，检索变慢时可考虑 FlexSearch。'))
  node.append(form,results); draw()
  return {node,dispose:images.release}
}
