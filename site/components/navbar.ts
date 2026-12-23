import { BookOpen, Moon, Pencil, Search, Settings, Sun } from 'lucide'
import { config,url } from '../config'
import { el,icon,input,link,picture,setTheme,tool } from './ui'
import { api } from '../services/auth'

export function headerSearchInput() {
  return document.querySelector<HTMLInputElement>('#header-search')
}
export function navbar(key:string) {
  const previous=headerSearchInput(), focused=key==='search'&&document.activeElement===previous
  const selection=focused&&previous?[previous.selectionStart,previous.selectionEnd]:null
  const brand=link(config.site.title,'#/','brand'); brand.prepend(picture(url('notebook.svg')))
  const nav=el('nav'); nav.setAttribute('aria-label','主导航')
  for(const item of config.nav) {
    const a=link(item.label,item.route)
    if (item.key===key) a.setAttribute('aria-current','page')
    nav.append(a)
  }
  const dark=document.documentElement.dataset.theme==='dark'
  const settings=link('','#/settings','tool',Settings); settings.title='设置'; settings.setAttribute('aria-label','设置')
  if(key==='settings') settings.classList.add('selected')
  const tools=el('div','tools',tool(dark?Sun:Moon,dark?'切换浅色':'切换深色',()=>setTheme(dark?'light':'dark')),settings)
  const searchField=key==='search' ? previous||input('搜索文章…',(new URLSearchParams(location.hash.split('?')[1]).get('q')||'').slice(0,180),'search') : null
  if(searchField) {searchField.id='header-search';searchField.maxLength=180}
  const searchBox=searchField?el('label','header-search',icon(Search,18),searchField):null
  const writer=Boolean(api())
  const mode=el('small','mode',icon(writer?Pencil:BookOpen,16),writer?'当前为作者模式':'当前为阅读模式')
  document.querySelector('#bar')!.replaceChildren(el('div',`wrap top${searchBox?' searching':''}`,brand,nav,...(searchBox?[searchBox]:[]),mode,tools))
  if(focused&&searchField) {
    searchField.focus()
    if(selection) searchField.setSelectionRange(selection[0]??0,selection[1]??0)
  }
}
