import { useState } from 'react'
import { ChevronDown } from 'lucide-react'

export type TaskWatcherMode = 'VIEW'|'MANAGE'|'EXCLUDE'
type Choice = {member_id:string; name:string; mode:'VIEW'|'MANAGE'|null; sources:('Workspace'|'Portfolio')[]; parent_mode?:'VIEW'|'MANAGE'|null}
export type TaskWatcherOptions = {available:boolean; options:Choice[]}
const labels = {VIEW:'View only',MANAGE:'Manage work',EXCLUDE:'Excluded from this task'}

export default function TaskWatcherPicker({data, overrides, onChange, loading, error, retry}:{
  data?:TaskWatcherOptions; overrides:Record<string,TaskWatcherMode>;
  onChange:(changes:Record<string,TaskWatcherMode>)=>void; loading:boolean; error:boolean; retry:()=>void
}){
  const [search,setSearch]=useState('')
  const [selected,setSelected]=useState('')
  const rows=data?.options||[]
  const shown=rows.filter(row=>row.mode||row.parent_mode||overrides[row.member_id])
  const active=shown.filter(row=>['VIEW','MANAGE'].includes(overrides[row.member_id]??row.mode??''))
  const parentOnly=shown.filter(row=>row.parent_mode&&!row.mode&&!overrides[row.member_id])
  const choices=rows.filter(row=>!shown.some(shownRow=>shownRow.member_id===row.member_id)&&row.name.toLowerCase().includes(search.trim().toLowerCase()))
  const change=(id:string,value:string)=>{
    const next={...overrides}
    if(value==='INHERIT')delete next[id]
    else next[id]=value as TaskWatcherMode
    onChange(next)
  }
  const names=active.slice(0,2).map(row=>row.name).join(', ')
  return <details className="task-create-options task-create-wide task-create-watchers">
    <summary><span>Watchers · {names||'None'}{active.length>2?' +'+(active.length-2):''}{parentOnly.length?' · '+parentOnly.length+' on parent':''}</span><ChevronDown size={15} aria-hidden="true"/></summary>
    <div className="task-create-watchers-body">
      {loading?<p role="status">Loading watchers…</p>:error?<p role="alert">Could not load watchers. <button type="button" onClick={retry}>Retry</button></p>:!data?.available?<p>Watchers aren’t available for this task location.</p>:<>
        {shown.map(row=><label className="task-create-field task-create-watcher-row" key={row.member_id}>
          <span>{row.name} <small>{row.sources.length?'From '+row.sources.join(' and '):row.parent_mode?'On parent task ('+labels[row.parent_mode]+')':'Task only'}</small></span>
          <select aria-label={'Watcher access for '+row.name} value={overrides[row.member_id]||'INHERIT'} onChange={event=>change(row.member_id,event.target.value)}>
            <option value="INHERIT">{row.mode?'Use inherited access ('+labels[row.mode]+')':row.parent_mode?'Keep on parent only':'Remove task watcher'}</option>
            <option value="VIEW">View only</option><option value="MANAGE">Manage work</option>
            {row.mode&&<option value="EXCLUDE">Exclude from this task</option>}
          </select>
        </label>)}
        <label className="task-create-field"><span>Find a member</span><input value={search} placeholder="Search member names" onChange={e=>{setSearch(e.target.value);setSelected('')}}/></label>
        <div className="task-create-watcher-row">
          <select aria-label="Member to add as watcher" value={selected} onChange={e=>setSelected(e.target.value)}>
            <option value="">{choices.length?'Select a member':'No matching members'}</option>
            {choices.map(row=><option key={row.member_id} value={row.member_id}>{row.name}</option>)}
          </select>
          <button type="button" disabled={!selected} onClick={()=>{change(selected,'VIEW');setSelected('');setSearch('')}}>Add watcher</button>
        </div>
      </>}
    </div>
  </details>
}
