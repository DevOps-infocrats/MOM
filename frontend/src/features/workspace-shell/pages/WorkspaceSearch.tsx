import { useEffect, useId, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Building2, CheckSquare, ChevronRight, Layers3, Search, X, BriefcaseBusiness } from 'lucide-react'
import { http } from '../../../core/api/http'
import type { Workspace } from '../../workspaces/workspaceService'
import './WorkspaceSearch.css'

export type SearchHit = { kind: 'task'|'space'|'portfolio'; id: string; name: string; context: string }
type Prefix = SearchHit['kind']|'workspace'|'all'
export function parseWorkspaceSearch(raw: string): { kind: Prefix; term: string } {
  const value = raw.trim()
  const match = /^(workspaces?|spaces?|tasks?|taks|portfolios?):(.*)$/i.exec(value)
  if (!match) return {kind:'all',term:value}
  const prefix = match[1].toLowerCase()
  const kind = prefix === 'taks' ? 'task' : prefix.replace(/s$/, '') as Prefix
  return {kind,term:match[2].trim()}
}

const icons = {task:CheckSquare,space:Layers3,portfolio:BriefcaseBusiness,workspace:Building2}
const commands = ['workspace','space','task','portfolio'] as const

export default function WorkspaceSearch({workspaces,workspaceId,userId,onOpen,navigationKey}:{
  workspaces:Workspace[];workspaceId:string;userId?:string;navigationKey:string
  onOpen:(hit:SearchHit,workspaceId:string)=>void
}) {
  const [text,setText] = useState('')
  const [submission,setSubmission] = useState<{value:string; sequence:number}|null>(null)
  const [suggestion,setSuggestion] = useState<string|null>(null)
  const [open,setOpen] = useState(false)
  const [active,setActive] = useState(-1)
  const [workspaceScope,setWorkspaceScope] = useState<Workspace|null>(null)
  const [spaceScope,setSpaceScope] = useState<SearchHit|null>(null)
  const form = useRef<HTMLFormElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const listId = useId()
  const workspace = workspaceScope?.id || workspaceId
  const {kind,term} = parseWorkspaceSearch(text)
  useEffect(()=>{
    setOpen(false);setText('');setSubmission(null);setSuggestion(null)
    setWorkspaceScope(null);setSpaceScope(null);setActive(-1)
  },[workspaceId,navigationKey])
  useEffect(()=>{
    if(!open) return
    const outside = (event:PointerEvent) => {
      if(event.target instanceof Node && !form.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener('pointerdown',outside)
    return ()=>document.removeEventListener('pointerdown',outside)
  },[open])
  useEffect(()=>{
    if(!open || kind==='all' || kind==='workspace') return
    const timer = window.setTimeout(()=>setSuggestion(text),220)
    return ()=>window.clearTimeout(timer)
  },[open,kind,text])

  const submitted = submission?.value===text
  const remote = Boolean(open && workspace && kind!=='workspace' && (submitted || (kind!=='all' && suggestion===text)))
  const results = useQuery({
    queryKey:['workspace-global-search',userId,workspace,kind,term,spaceScope?.id,submitted?submission?.sequence:0],
    enabled:remote, retry:false, gcTime:0,
    queryFn:async({signal})=>(await http.get<{results:SearchHit[]}>('/home/search/',{
      headers:{'X-Workspace-ID':workspace},params:{kind,q:term,...(spaceScope && kind!=='space'?{space:spaceScope.id}:{})},signal,
    })).data.results,
  })
  const workspaceMatches = kind==='workspace' ? workspaces.filter(row=>row.name.toLowerCase().includes(term.toLowerCase())).slice(0,12) : []
  const hits = remote ? results.data || [] : []
  const rows = [
    ...workspaceMatches.map(row=>({key:row.id,kind:'workspace' as const,label:row.name,context:row.id===workspaceId?'Current workspace':'Workspace',select:()=>{
      setWorkspaceScope(row.id===workspaceId?null:row);setSpaceScope(null);setText('space:');setSubmission(null);setSuggestion(null);setActive(-1);input.current?.focus()
    }})),
    ...hits.map(hit=>({key:hit.id,kind:hit.kind,label:hit.name,context:hit.context,select:()=>{
      if(kind==='space'){
        setSpaceScope(hit);setText('task:');setSubmission(null);setSuggestion(null);setActive(-1);input.current?.focus()
      }else{
        setOpen(false);setText('');setSubmission(null);setSuggestion(null);setActive(-1);onOpen(hit,workspace)
      }
    }})),
  ]
  const hints = open && !text.trim() && !submitted
  const loading = remote && results.isFetching
  const ready = remote && results.isSuccess
  const run = () => {
    setOpen(true);setActive(-1)
    if(!text.trim() || kind==='workspace') return
    setSubmission(last=>({value:text,sequence:(last?.sequence||0)+1}))
  }

  return <form ref={form} className="global-search topbar-search workspace-search" role="search" aria-label="Workspace search"
    onBlur={event=>{if(event.relatedTarget&&!event.currentTarget.contains(event.relatedTarget))setOpen(false)}}
    onSubmit={event=>{event.preventDefault();if(active>=0&&rows[active])rows[active].select();else run()}}>
    <input ref={input} id="home-global-search" type="search" role="combobox" aria-autocomplete="list"
      aria-label="Search workspace" placeholder="Search tasks, spaces, portfolios" maxLength={170}
      aria-expanded={open} aria-controls={open?listId:undefined}
      aria-activedescendant={open&&active>=0&&rows[active]?`${listId}-${active}`:undefined}
      value={text} disabled={!workspaceId} onFocus={()=>setOpen(true)}
      onChange={event=>{setText(event.target.value);setSubmission(null);setSuggestion(null);setActive(-1);setOpen(true)}}
      onKeyDown={event=>{
        if(event.key==='Escape'){event.preventDefault();setActive(-1);setOpen(false);return}
        if(event.key==='ArrowDown'||event.key==='ArrowUp'){
          event.preventDefault();setOpen(true)
          if(rows.length)setActive(index=>index<0?(event.key==='ArrowDown'?0:rows.length-1):(index+(event.key==='ArrowDown'?1:rows.length-1))%rows.length)
        }
      }}/>
    <button type="button" className="workspace-search-submit" aria-label="Run search" title="Search" disabled={!workspaceId}
      onClick={()=>{input.current?.focus();run()}}><Search size={17} aria-hidden="true"/></button>
    {open&&<div className="workspace-search-panel">
      {(workspaceScope||spaceScope)&&<div className="workspace-search-scopes">
        {workspaceScope&&<button type="button" onClick={()=>{setWorkspaceScope(null);setSpaceScope(null);setSubmission(null);setActive(-1);input.current?.focus()}} aria-label={`Clear workspace filter: ${workspaceScope.name}`}>{workspaceScope.name}<X size={13}/></button>}
        {spaceScope&&<button type="button" onClick={()=>{setSpaceScope(null);setSubmission(null);setActive(-1);input.current?.focus()}} aria-label={`Clear space filter: ${spaceScope.name}`}>{spaceScope.name}<X size={13}/></button>}
      </div>}
      {hints&&<div className="workspace-search-commands">{commands.map(command=><button type="button" key={command} onClick={()=>{setText(command+':');input.current?.focus()}}>{command}:</button>)}</div>}
      {loading&&<p role="status">Searching…</p>}
      {remote&&results.isError&&<p role="status">Search couldn’t load. Try again.</p>}
      {((kind==='workspace'||ready)&&!rows.length)&&<p role="status">No matches found.</p>}
      {!hints&&!remote&&kind==='all'&&<p>Press Enter or select the search icon.</p>}
      {kind==='space'&&rows.length>0&&<p>Select a space to narrow your task search.</p>}
      <div id={listId} role="listbox" aria-label="Search results">
        {rows.map((row,index)=>{const Icon=icons[row.kind];return <div role="option" id={`${listId}-${index}`} aria-selected={active===index} key={row.kind+row.key}
          onMouseDown={event=>event.preventDefault()} onClick={row.select} className="workspace-search-row">
          <Icon size={17} aria-hidden="true"/><span><strong>{row.label}</strong><small>{row.context}</small></span><span className="workspace-search-kind">{row.kind}</span><ChevronRight size={14} aria-hidden="true"/>
        </div>})}
      </div>
    </div>}
  </form>
}
