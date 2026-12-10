import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getApiError, http } from '../../core/api/http'
import { workspaceApi } from './workspaceService'
import './WatchersPanel.css'

type Scope = 'TASK' | 'PORTFOLIO' | 'WORKSPACE'
type Mode = 'VIEW' | 'MANAGE'
type Grant = {id:string; scope:Scope; mode:Mode|'EXCLUDE'; member_name:string; target_name:string; granted_by:string|null}
type Target = {id:string; name:string; context:string}
type WatchedTask = {id:string; title:string; status:string; portfolio:string|null}
type Detail = WatchedTask & {description:string; can_manage:boolean; progress_percent:number; status_options:{code:string;name:string}[]; checkpoints:{id:string;title:string;is_completed:boolean;weight_percent:number}[]}
const modeName = {VIEW:'View only',MANAGE:'Manage work',EXCLUDE:'Excluded from this task'}
const scopeName = {TASK:'Task',PORTFOLIO:'Portfolio',WORKSPACE:'Workspace'}

export default function WatchersPanel({workspaceId, canManage=false}:{workspaceId:string;canManage?:boolean}){
  const client=useQueryClient()
  const base='/workspaces/'+workspaceId
  const config={headers:{'X-Workspace-ID':workspaceId}}
  const [adding,setAdding]=useState(false)
  const [member,setMember]=useState('')
  const [scope,setScope]=useState<Scope>('TASK')
  const [mode,setMode]=useState<Mode>('VIEW')
  const [target,setTarget]=useState('')
  const [query,setQuery]=useState('')
  const [grantEdit,setGrantEdit]=useState('')
  const [revoke,setRevoke]=useState('')
  const [offset,setOffset]=useState(0)
  const [task,setTask]=useState('')
  const grantsKey=['watcher-grants',workspaceId]
  const workKey=['watching',workspaceId]
  const grants=useQuery({queryKey:grantsKey,queryFn:async()=> (await http.get<Grant[]>(base+'/watchers/',config)).data,enabled:canManage})
  const members=useQuery({queryKey:['workspace-members',workspaceId],queryFn:()=>workspaceApi.members(workspaceId),enabled:canManage&&adding})
  const targets=useQuery({queryKey:['watcher-targets',workspaceId,scope,query],queryFn:async()=> (await http.get<Target[]>(base+'/watchers/targets/',{...config,params:{scope,q:query}})).data,enabled:canManage&&adding})
  const watching=useQuery({queryKey:[...workKey,offset],queryFn:async()=> (await http.get<{results:WatchedTask[];next_offset:number|null}>(base+'/watching/',{...config,params:{offset}})).data,refetchOnWindowFocus:'always'})
  const detail=useQuery({queryKey:[...workKey,'task',task],queryFn:async()=> (await http.get<Detail>(base+'/watching/'+task+'/',config)).data,enabled:Boolean(task),refetchOnWindowFocus:'always'})
  const saveGrant=useMutation({
    mutationFn:()=>http.post(base+'/watchers/',{member_id:member,target_id:target,scope,mode},config),
    onSuccess:()=>{setAdding(false);setMember('');setTarget('');setQuery('');setMode('VIEW');void client.invalidateQueries({queryKey:grantsKey});void client.invalidateQueries({queryKey:workKey});void client.invalidateQueries({queryKey:['task-watcher-options',workspaceId]})}
  })
  const changeGrant=useMutation({
    mutationFn:({id,mode}:{id:string;mode?:Mode})=> mode ? http.patch(base+'/watchers/'+id+'/',{mode},config) : http.delete(base+'/watchers/'+id+'/',config),
    onSuccess:()=>{setGrantEdit('');setRevoke('');void client.invalidateQueries({queryKey:grantsKey});void client.invalidateQueries({queryKey:workKey});void client.invalidateQueries({queryKey:['task-watcher-options',workspaceId]})}
  })
  const openAdd=()=>{saveGrant.reset();setAdding(true)}
  const formSubmit=(event:FormEvent)=>{event.preventDefault();if(member&&target&&!saveGrant.isPending)saveGrant.mutate()}
  return <div className="watchers-panel">
    {canManage&&<section className="teams-panel" aria-label="Watcher grants">
      <header className="watchers-header"><div><h3>Watcher grants</h3><p>Give an active member access to a workspace, portfolio, or task without changing their assignment.</p></div>{!adding&&<button type="button" className="teams-button primary" onClick={openAdd}>Add watcher</button>}</header>
      {adding&&<form className="watchers-form" aria-label="Add watcher" onSubmit={formSubmit}>
        <label>Member<select required value={member} onChange={e=>setMember(e.target.value)}><option value="">Select a member</option>{members.data?.filter(p=>p.state==='ACTIVE').map(p=><option key={p.id} value={p.id}>{p.full_name||p.email}</option>)}</select></label>
        <label>Scope<select value={scope} onChange={e=>{setScope(e.target.value as Scope);setTarget('');setQuery('')}}><option value="WORKSPACE">Workspace</option><option value="PORTFOLIO">Portfolio</option><option value="TASK">Task</option></select></label>
        {scope!=='WORKSPACE'&&<label>Search {scopeName[scope].toLowerCase()}s<input value={query} onChange={e=>{setQuery(e.target.value);setTarget('')}} placeholder={scope==='TASK'?'Search by task title':'Search by portfolio name'}/></label>}
        <label>{scopeName[scope]}<select required value={target} onChange={e=>setTarget(e.target.value)}><option value="">{targets.isPending?'Loading…':'Select '+scopeName[scope].toLowerCase()}</option>{targets.data?.map(t=><option key={t.id} value={t.id}>{t.context} / {t.name}</option>)}</select></label>
        <label>Access<select value={mode} onChange={e=>setMode(e.target.value as Mode)}><option value="VIEW">View only</option><option value="MANAGE">Manage work</option></select></label>
        <p>{scope==='WORKSPACE'?'Standard work in the selected workspace, including new tasks. Excludes private and Project Planner work.':scope==='TASK'?'Only the selected task, not its subtasks.':'Tasks and subtasks that belong to this portfolio. Private access rules still apply.'} {mode==='MANAGE'?'Can edit task name, description, status and checkpoint completion.':'Can see task details and checkpoints but cannot change them.'}</p>
        {members.isError&&<p role="alert">Members could not load. <button type="button" onClick={()=>void members.refetch()}>Retry</button></p>}
        {targets.isError&&<p role="alert">Targets could not load. <button type="button" onClick={()=>void targets.refetch()}>Retry</button></p>}
        {saveGrant.isError&&<p role="alert">{getApiError(saveGrant.error,'Could not add the watcher.')}</p>}
        <div className="watchers-actions"><button type="button" className="teams-button" disabled={saveGrant.isPending} onClick={()=>setAdding(false)}>Cancel</button><button type="submit" className="teams-button primary" disabled={!member||!target||saveGrant.isPending}>{saveGrant.isPending?'Adding…':'Save watcher'}</button></div>
      </form>}
      {grants.isPending?<p role="status">Loading watcher grants…</p>:grants.isError?<p role="alert">Watcher grants could not load. <button type="button" onClick={()=>void grants.refetch()}>Retry</button></p>:!grants.data.length?<p>No watchers yet.</p>:<ul className="watchers-list">{grants.data.map(g=><li key={g.id}>
        <div><strong>{g.member_name}</strong><span>{scopeName[g.scope]}: {g.target_name} · {modeName[g.mode]}</span>{g.granted_by&&<small>Granted by {g.granted_by}</small>}</div>
        <div className="watchers-actions">{grantEdit===g.id?<><label>New access <select value={g.mode} disabled={changeGrant.isPending} onChange={e=>changeGrant.mutate({id:g.id,mode:e.target.value as Mode})}>{g.mode==='EXCLUDE'&&<option disabled value="EXCLUDE">Excluded from this task</option>}<option value="VIEW">View only</option><option value="MANAGE">Manage work</option></select></label><button className="teams-button" onClick={()=>setGrantEdit('')}>Cancel</button></>:revoke===g.id?<><button className="teams-button danger" disabled={changeGrant.isPending} onClick={()=>changeGrant.mutate({id:g.id})}>{g.mode==='EXCLUDE'?'Confirm restore':'Confirm revoke'}</button><button className="teams-button" onClick={()=>setRevoke('')}>Cancel</button></>:<><button className="teams-button" onClick={()=>{changeGrant.reset();setRevoke('');setGrantEdit(g.id)}}>Edit access</button><button className="teams-button danger" onClick={()=>{changeGrant.reset();setGrantEdit('');setRevoke(g.id)}}>{g.mode==='EXCLUDE'?'Restore inherited access':'Revoke'}</button></>}</div>
      </li>)}</ul>}
      {changeGrant.isError&&<p role="alert">{getApiError(changeGrant.error,'Could not update the watcher grant.')}</p>}
    </section>}
    <section className="teams-panel" aria-label="Watching"><h3>Watching</h3><p>Work shared with you as a watcher. It doesn’t change who owns the task.</p>
      {watching.isPending?<p role="status">Loading watched work…</p>:watching.isError?<p role="alert">Watched work could not load. <button type="button" onClick={()=>void watching.refetch()}>Retry</button></p>:<>
        {watching.data.results.length?<ul className="watchers-list">{watching.data.results.map(t=><li key={t.id}><div><strong>{t.title}</strong><span>{t.portfolio||'Workspace task'} · {t.status.replaceAll('_',' ')}</span></div><button type="button" className="teams-button" aria-label={'Open '+t.title} onClick={()=>setTask(t.id)}>Open task</button></li>)}</ul>:<p>No watched tasks on this page.</p>}
        {(offset>0||watching.data.next_offset!==null)&&<div className="watchers-actions"><button className="teams-button" disabled={!offset} onClick={()=>setOffset(Math.max(0,offset-50))}>Previous</button><button className="teams-button" disabled={watching.data.next_offset===null} onClick={()=>setOffset(watching.data.next_offset??offset)}>Next</button></div>}
      </>}
      {task&&<div className="watched-task" aria-label="Watched task">
        <button className="teams-button" onClick={()=>setTask('')}>Close task</button>
        {detail.isPending?<p role="status">Loading task…</p>:detail.isError?<p role="alert">This task is no longer available or could not be loaded. <button type="button" onClick={()=>void detail.refetch()}>Retry</button></p>:<WatchedTaskDetails key={task} detail={detail.data} save={async(fields,itemId)=>{
          const path=base+'/watching/'+task+'/'
          const response=await http.patch<Detail>(itemId?path+'checkpoints/'+itemId+'/':path,fields,config)
          client.setQueryData([...workKey,'task',task],response.data)
          for(const key of ['home-tasks','hierarchy-tasks','home-overview-all-tasks','home-task-work-items'])void client.invalidateQueries({queryKey:[key]})
          void client.invalidateQueries({queryKey:workKey})
        }}/>}
      </div>}
    </section>
  </div>
}

function WatchedTaskDetails({detail,save}:{detail:Detail;save:(fields:Record<string,string|boolean>,itemId?:string)=>Promise<void>}){
  const [editing,setEditing]=useState(false)
  const [title,setTitle]=useState('')
  const [description,setDescription]=useState('')
  const [status,setStatus]=useState('')
  const update=useMutation({mutationFn:({fields,itemId}:{fields:Record<string,string|boolean>;itemId?:string})=>save(fields,itemId),onSuccess:(_,args)=>{if(!args.itemId)setEditing(false)}})
  const onSubmit=(event:FormEvent)=>{
    event.preventDefault()
    const fields:Record<string,string>={}
    if(title.trim()!==detail.title)fields.title=title.trim()
    if(description!==detail.description)fields.description=description
    if(status!==detail.status)fields.status=status
    if(Object.keys(fields).length)update.mutate({fields})
    else setEditing(false)
  }
  return <><header className="watchers-header"><div><h4>{detail.title}</h4><p>{detail.portfolio||'Workspace task'} · {detail.can_manage?'Manage work':'View only'} · {detail.status_options.find(s=>s.code===detail.status)?.name||detail.status}</p></div>{detail.can_manage&&!editing&&<button className="teams-button" onClick={()=>{update.reset();setTitle(detail.title);setDescription(detail.description);setStatus(detail.status);setEditing(true)}}>Edit task</button>}</header>
    {editing&&detail.can_manage?<form className="watchers-form" aria-label="Edit watched task" onSubmit={onSubmit}><label>Task name<input value={title} maxLength={240} required onChange={e=>setTitle(e.target.value)}/></label><label>Description<textarea value={description} onChange={e=>setDescription(e.target.value)}/></label><label>Status<select value={status} onChange={e=>setStatus(e.target.value)}>{detail.status_options.map(s=><option key={s.code} value={s.code}>{s.name}</option>)}</select></label><div className="watchers-actions"><button className="teams-button" type="button" disabled={update.isPending} onClick={()=>setEditing(false)}>Cancel</button><button className="teams-button primary" disabled={!title.trim()||update.isPending}>Save changes</button></div></form>:<p>{detail.description||'No description.'}</p>}
    <h5>Checkpoints</h5>
    {detail.checkpoints.length?<ul className="watchers-list">{detail.checkpoints.map(item=><li key={item.id}><label><input type="checkbox" checked={item.is_completed} disabled={!detail.can_manage||update.isPending} onChange={e=>update.mutate({fields:{is_completed:e.target.checked},itemId:item.id})}/> {item.title} ({item.weight_percent}%)</label></li>)}</ul>:<p>No checkpoints.</p>}
    {update.isError&&<p role="alert">{getApiError(update.error,'Could not save the change.')}</p>}
  </>
}
