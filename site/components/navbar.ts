import { BookOpen, Moon, Pencil, Search, Settings, Sun } from 'lucide'
import { config,url } from '../config'
import { el,icon,input,link,picture,setTheme,tool } from './ui'
import { api } from '../services/auth'
import { articles } from '../services/repository'
import { search } from '../services/search'

let open=false, currentKey='home'

function highlight(text:string,q:string) {
  const fragment=document.createDocumentFragment()
  const terms=q.split(/\s+/).filter(Boolean).map(t=>t.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'))
  if(!terms.length) {fragment.append(text);return fragment}
  text.split(new RegExp(`(${terms.join('|')})`,'ig')).forEach((part,i)=>fragment.append(i%2?el('mark','',part):part))
  return fragment
}

export function navbar(key:string,resetSearch=false) {
  currentKey=key
  const previous=document.querySelector<HTMLInputElement>('#header-search')
  const focused=document.activeElement===previous
  const selection=focused&&previous?[previous.selectionStart,previous.selectionEnd]:null
  if(resetSearch)open=false
  const brand=link(config.site.title,'#/','brand'); brand.prepend(picture(url('notebook.svg')))
  const nav=el('nav'); nav.setAttribute('aria-label','主导航')
  for(const item of config.nav) {
    if(item.key==='search') {
      const toggle=el('button','search-toggle',item.label)
      toggle.type='button'; toggle.id='search-toggle'; toggle.setAttribute('aria-expanded',String(open))
      toggle.onclick=event=>{event.stopPropagation();open=!open;navbar(key);document.querySelector<HTMLInputElement>('#header-search')?.focus()}
      nav.append(toggle)
    } else {
      const a=link(item.label,item.route)
      if(item.key===key)a.setAttribute('aria-current','page')
      nav.append(a)
    }
  }
  const dark=document.documentElement.dataset.theme==='dark'
  const settings=link('','#/settings','tool',Settings); settings.title='设置'; settings.setAttribute('aria-label','设置')
  if(key==='settings')settings.classList.add('selected')
  const tools=el('div','tools',tool(dark?Sun:Moon,dark?'切换浅色':'切换深色',()=>setTheme(dark?'light':'dark')),settings)
  const field=open ? previous||input('搜索文章…','','search') : null
  let searchBox:HTMLElement|null=null
  if(field) {
    field.id='header-search';field.maxLength=180
    const results=el('div','search-results sheet')
    results.id='header-search-results';results.setAttribute('role','region');results.setAttribute('aria-label','搜索结果')
    field.setAttribute('aria-controls',results.id)
    function draw() {
      const q=field!.value.trim()
      if(!q) {results.replaceChildren(el('p','muted','输入关键词，搜索标题、标签、正文或命令。'));return}
      const hits=search(articles(),new URLSearchParams({q}))
      const count=el('small','muted',`找到 ${hits.length} 篇`);count.setAttribute('aria-live','polite')
      results.replaceChildren(count)
      if(!hits.length)results.append(el('p','muted','没有找到匹配的文章，试试别的关键词。'))
      for(const {entry,snippet} of hits.slice(0,6)) {
        const hit=link('',`#/docs/${encodeURIComponent(entry.slug)}`,'search-hit')
        hit.append(el('strong','',highlight(entry.title,q)),el('span','muted',highlight(snippet||entry.summary,q)))
        results.append(hit)
      }
      if(hits.length)results.append(link('在文档中查看全部结果 →',`#/docs?${new URLSearchParams({q})}`,'ink'))
    }
    field.oninput=draw;draw()
    searchBox=el('div','header-search',el('label','header-search-field',icon(Search,18),field),results)
  }
  const writer=Boolean(api())
  const mode=el('small','mode',icon(writer?Pencil:BookOpen,16),writer?'当前为作者模式':'当前为阅读模式')
  document.querySelector('#bar')!.replaceChildren(el('div',`wrap top${open?' searching':''}`,brand,...(searchBox?[searchBox]:[]),nav,mode,tools))
  if(focused&&field) {
    field.focus()
    if(selection)field.setSelectionRange(selection[0]??0,selection[1]??0)
  }
}

document.addEventListener('click',event=>{
  if(!open||document.querySelector('#bar')?.contains(event.target as Node))return
  open=false;navbar(currentKey)
},true)
document.addEventListener('keydown',event=>{
  if(event.key!=='Escape'||!open)return
  open=false;navbar(currentKey)
  document.querySelector<HTMLButtonElement>('#search-toggle')?.focus()
})
