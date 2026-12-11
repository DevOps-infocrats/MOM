import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { inboxTaskPath } from '../home/InboxPage'
import { workHubHref } from '../hierarchy/workspaceWorkLinks'
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, FolderKanban, GitBranch, LayoutList, Plus } from 'lucide-react'
import type { Workspace } from '../workspaces/workspaceService'
import { getApiError } from '../../core/api/http'
import ProjectDialog from './ProjectDialog'
import { projectApi, type Grant, type Options, type Project, type ProjectStatus, type ProjectTask, type SpaceOption, type WbsRow } from './projectService'
import './ProjectPlanner.css'

const optionsState:ProjectStatus[]=['DRAFT','ACTIVE','ON_HOLD','COMPLETE']
const roleText={ADMIN:'Workspace admin',MANAGER:'Project manager',MEMBER:'Member',VIEWER:'Viewer'}
const statusText=(s:string)=>s.toLowerCase().replaceAll('_',' ').replace(/^./,c=>c.toUpperCase())
const dateText=(value:string|null,zone?:string)=>value?new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',year:'numeric',timeZone:zone}).format(new Date(value.length===10?value+'T12:00:00Z':value)):'Not set'
const showError=(reason:unknown,fallback:string)=>{
  const status=(reason as {response?:{status?:number}})?.response?.status
  return status===412?'This project changed. Close this form and open it again before saving.':getApiError(reason,fallback)
}
type Modal={type:'project';project?:Project;etag?:string}|{type:'task';task?:ProjectTask;parent?:ProjectTask;list?:string}|{type:'access'}|{type:'node';parent?:WbsRow}|{type:'lifecycle'}|{type:'share-reference';taskId:string;title:string}
const val=(f:FormData,key:string)=>String(f.get(key)||'').trim()

function Alert({text}:{text:string}) {return text?<p role="alert" className="pp-alert">{text}</p>:null}

function SavePanel({title,onClose,onSave,children,button='Save'}:{title:string;onClose:()=>void;onSave:(form:FormData,key:string)=>Promise<unknown>;children:ReactNode;button?:string}) {
 const key=useRef(crypto.randomUUID())
 const [error,setError]=useState('')
 const [busy,setBusy]=useState(false)
 async function submit(event:FormEvent<HTMLFormElement>){
  event.preventDefault()
  if(busy)return
  const form=new FormData(event.currentTarget);setError('');setBusy(true)
  try{await onSave(form,key.current);onClose()}
  catch(reason){setError(showError(reason,'Could not save these changes.'))}
  finally{setBusy(false)}
 }
 return <ProjectDialog title={title} busy={busy} close={onClose}><form className="pp-form" onSubmit={submit}>
  <fieldset disabled={busy}>{children}</fieldset><Alert text={error}/>
  <footer><button type="button" disabled={busy} onClick={onClose}>Cancel</button><button type="submit" className="pp-primary" disabled={busy}>{busy?'Saving…':button}</button></footer>
 </form></ProjectDialog>
}

function ReferenceSharing({w,project,taskId,title,close,refreshed}:{w:string;project:string;taskId:string;title:string;close:()=>void;refreshed:()=>void}) {
 const data=useQuery({queryKey:['project-planning',w,project,'reference-sharing',taskId],
  queryFn:()=>projectApi.linkedTaskSharing(w,project,taskId),retry:false})
 if(data.isPending||data.isError)return <ProjectDialog title="Share linked task" busy={false} close={close}>
    {data.isError?<Alert text="Could not load the eligible project members."/>:<p role="status">Loading project members…</p>}
 </ProjectDialog>
 return <SavePanel title="Share linked task" button="Save sharing" onClose={close} onSave={async form=>{
   await projectApi.saveLinkedTaskSharing(w,project,taskId,form.getAll('recipient').map(String))
   refreshed()
 }}>
  <h3>{title}</h3><p>Selected members can read this task in the project and Overview. They won’t get access to the source workspace, comments, or attachments.</p>
  {data.data.recipients.map(row=><label key={row.id} className="pp-share-person"><input type="checkbox" name="recipient" value={row.id} defaultChecked={row.shared}/>{row.name}</label>)}
  {!data.data.recipients.length&&<p>No eligible project members.</p>}
 </SavePanel>
}

function CharterFields({project,spaces,space}:{project?:Project;spaces:SpaceOption[];space:string}) {
 return <>
  {!project&&<label>Space<select name="space_id" required defaultValue={space}><option value="">Choose a Space</option>{spaces.filter(s=>s.can_create).map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>}
  <label>Project name<input name="name" required maxLength={160} defaultValue={project?.name}/></label>
  <label>Description<textarea name="description" rows={2} defaultValue={project?.description}/></label>
  <div className="pp-fields"><label>Start date<input name="start_date" type="date" defaultValue={project?.start_date||''}/></label><label>Target end date<input name="target_end_date" type="date" defaultValue={project?.target_end_date||''}/></label></div>
  <label>Goals<textarea name="goals" rows={2} defaultValue={project?.goals}/></label>
  <label>Success criteria<textarea name="success_criteria" rows={2} defaultValue={project?.success_criteria}/></label>
  {project&&<label>Project status<select name="status" defaultValue={project.status}>{optionsState.map(s=><option key={s} value={s}>{statusText(s)}</option>)}</select></label>}
 </>
}

function TaskFields({task,parent,defaultList,options,zone}:{task?:ProjectTask;parent?:ProjectTask;defaultList?:string;options:Options;zone:string}) {
 const [list,setList]=useState(task?.home_list_id||parent?.home_list_id||defaultList||options.lists[0]?.id||'')
 const status=options.lists.find(l=>l.id===list)?.statuses||[]
 // Date input is intentionally date-only; preserve a saved timestamp until that date is edited.
 const existingDate=task?.deadline_at?new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(task.deadline_at)):''
 return <>
  {parent&&<p className="pp-note">Subtask of {parent.title}</p>}
  <label>Task name<input name="title" required maxLength={240} defaultValue={task?.title}/></label>
  <label>Description<textarea name="description" rows={2} defaultValue={task?.description}/></label>
  <div className="pp-fields">
   <label>Home List<select required name="home_list_id" value={list} disabled={Boolean(task||parent)} onChange={e=>setList(e.target.value)}>{options.lists.map(l=><option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
   <label>Status<select key={list} name="status" defaultValue={task?.status||status[0]?.code}>{status.map(s=><option key={s.code} value={s.code}>{s.name}</option>)}</select></label>
   <label>Priority<select name="priority" defaultValue={task?.priority||'NORMAL'}>{['URGENT','HIGH','NORMAL','LOW'].map(v=><option key={v} value={v}>{statusText(v)}</option>)}</select></label>
   <label>Due date<input name="deadline" type="date" defaultValue={existingDate}/><input type="hidden" name="original_deadline_date" value={existingDate}/></label>
   <label>Estimate (minutes)<input name="estimate" type="number" min={0} max={525600} defaultValue={task?.estimate_minutes??''}/></label>
  </div>
  <label>Assignees<select name="assignee" multiple size={Math.min(4,Math.max(options.members.length,2))} defaultValue={task?.assignee_user_ids||[]}>{options.members.map(m=><option key={m.user_id} value={m.user_id}>{m.name}</option>)}</select><small>Choose one or more project members. Viewers are not assignable.</small></label>
 </>
}

function ScopeTree({w,p,parent,manage,onCreate,refresh,depth=0}:{w:string;p:string;parent?:WbsRow;manage:boolean;onCreate:(parent?:WbsRow)=>void;refresh:()=>Promise<unknown>;depth?:number}) {
 const [open,setOpen]=useState<Record<string,boolean>>({})
 const [limit,setLimit]=useState<string[]>([])
 const [error,setError]=useState('')
 const result=useQuery({queryKey:['project-planning',w,p,'tree',parent?.id],queryFn:()=>projectApi.wbs(w,p,parent)})
 const pages=useQueries({queries:limit.map(cursor=>({queryKey:['project-planning',w,p,'tree',parent?.id,cursor],queryFn:()=>projectApi.wbs(w,p,parent,cursor)}))})
 const rows=[...(result.data?.data.results||[]),...pages.flatMap(page=>page.data?.data.results||[])]
 const next=(pages.at(-1)?.data||result.data)?.data.next_cursor
 async function reorder(row:WbsRow,anchor:WbsRow,dir:'before_id'|'after_id'){
  setError('')
  try{await projectApi.move(w,p,{kind:row.kind,node_id:row.id,new_parent_id:parent?.id||null,[dir]:anchor.id},result.data?.etag||'',crypto.randomUUID());setLimit([]);await refresh()}
  catch(e){setError(showError(e,'Could not change the order.'));void refresh()}
 }
 return <div className={'pp-tree '+(depth?'pp-tree-nested':'')}>
  {result.isLoading&&<p role="status">Loading project structure…</p>}
  {result.isError&&<Alert text={showError(result.error,'Could not load the project structure.')}/>}
  <Alert text={error}/>
  {rows.map((row,index)=>{
   const before=rows.slice(0,index).reverse().find(x=>x.kind===row.kind)
   const after=rows.slice(index+1).find(x=>x.kind===row.kind)
   return <div className="pp-tree-item" key={row.id}><div className="pp-tree-line">
    <button type="button" disabled={!row.has_visible_children} aria-expanded={row.has_visible_children?Boolean(open[row.id]):undefined} onClick={()=>setOpen(c=>({...c,[row.id]:!c[row.id]}))}>{row.has_visible_children?(open[row.id]?'▾ ':'▸ '):''}{row.title}</button>
    <span className="pp-badge">{statusText(row.kind)}</span>
    {manage&&row.kind==='PHASE'&&<button type="button" onClick={()=>onCreate(row)}>Add inside</button>}
    {manage&&(before||after)&&<span className="pp-order-actions">{before&&<button type="button" aria-label={'Move '+row.title+' up'} onClick={()=>void reorder(row,before,'before_id')}>↑</button>}{after&&<button type="button" aria-label={'Move '+row.title+' down'} onClick={()=>void reorder(row,after,'after_id')}>↓</button>}</span>}
   </div>{open[row.id]&&depth<12&&<ScopeTree w={w} p={p} parent={row} manage={manage} onCreate={onCreate} refresh={refresh} depth={depth+1}/>}</div>
  })}
  {next&&!pages.some(x=>x.isFetching)&&<button type="button" onClick={()=>setLimit(c=>c.includes(next)?c:[...c,next])}>Load more items</button>}
 </div>
}

export default function ProjectPlannerPage({workspace}:{workspace:Workspace}) {
 const w=workspace.id, zone=workspace.time_zone||'UTC'
 const [url,setUrl]=useSearchParams()
 const p=url.get('project')||''
 const linkedTaskId=url.get('task')||''
 const sharedTaskId=url.get('shared_task')||''
 const sharedTask=useQuery({queryKey:['project-planning',w,p,'shared-task',sharedTaskId],
   queryFn:()=>projectApi.sharedLinkedTask(w,p,sharedTaskId),enabled:Boolean(p&&sharedTaskId),retry:false})
 const [space,setSpace]=useState(()=>url.get('space')||'')
 const [archive,setArchive]=useState('exclude')
 const [projectCursor,setProjectCursor]=useState('')
 const [view,setView]=useState<'list'|'kanban'|'wbs'>('list')
 const [list,setList]=useState('')
 const [search,setSearch]=useState('')
 const [priority,setPriority]=useState('')
 const [cursor,setCursor]=useState('')
 const [laneCursors,setLaneCursors]=useState<Record<string,string>>({})
 const [modal,setModal]=useState<Modal|null>(null)
 const [message,setMessage]=useState('')
 const [error,setError]=useState('')
 const query=useQueryClient()
 const context=useQuery({queryKey:['project-planning',w,'context'],queryFn:()=>projectApi.context(w)})
 const createSpace=url.get('create')==='1'&&!p?url.get('space'):null
 const createSpaceAllowed=Boolean(createSpace&&context.data?.spaces.some(row=>row.id===createSpace&&row.can_create))
 useEffect(()=>{
   if(!createSpace||!context.isSuccess)return
   if(createSpaceAllowed){setSpace(createSpace);setModal({type:'project'})}
   setUrl(current=>{const next=new URLSearchParams(current);next.delete('create');return next},{replace:true})
 },[createSpace,createSpaceAllowed,context.isSuccess,setUrl])
 const directory=useQuery({queryKey:['project-planning',w,'directory',space,archive,projectCursor],queryFn:()=>projectApi.projects(w,{space_id:space,archived:archive,cursor:projectCursor}),enabled:!p})
 const active=useQuery({queryKey:['project-planning',w,p,'project'],queryFn:()=>projectApi.project(w,p),enabled:!!p})
 const project=active.data?.data
 const linkedTask=useQuery({queryKey:['project-planning',w,p,'linked-task',linkedTaskId],
  queryFn:()=>projectApi.task(w,p,linkedTaskId),enabled:Boolean(project&&!project.archived_at&&linkedTaskId),retry:false})
 const options=useQuery({queryKey:['project-planning',w,p,'options'],queryFn:()=>projectApi.options(w,p),enabled:Boolean(project&&!project.archived_at)})
 const management=project?.capabilities.includes('manage_plan')||false
 const nodeBase=useQuery({queryKey:['project-planning',w,p,'tree',undefined],queryFn:()=>projectApi.wbs(w,p),enabled:modal?.type==='node'})
 const grants=useQuery({queryKey:['project-planning',w,p,'grants'],queryFn:()=>projectApi.grants(w,p),enabled:modal?.type==='access'&&management})
 const defaultList=options.data?.lists.find(x=>x.name==='Tasks')||options.data?.lists[0]
 const listChoice=options.data?.lists.find(x=>x.id===list)||(view==='kanban'?defaultList:undefined)
 const [referenceCursor,setReferenceCursor]=useState<string|undefined>()
 const linked=useQuery({queryKey:['project-planning',w,p,'links',referenceCursor],queryFn:()=>projectApi.references(w,p,referenceCursor),enabled:!!project&&!project.archived_at&&view==='list'})
 useEffect(()=>setReferenceCursor(undefined),[p])
 const tasks=useQuery({queryKey:['project-planning',w,p,'tasks',list,search,priority,cursor],queryFn:()=>projectApi.tasks(w,p,{home_list_id:list,search,priority,cursor}),enabled:!!project&&!project.archived_at&&view==='list'})
 const lanes=useQueries({queries:(view==='kanban'&&project&&!project.archived_at?(listChoice?.statuses||[]):[]).map(status=>({
  queryKey:['project-planning',w,p,'lane',listChoice?.id,status.code,search,priority,laneCursors[status.code]],
  queryFn:()=>projectApi.tasks(w,p,{home_list_id:listChoice?.id,status:status.code,search,priority,limit:'25',cursor:laneCursors[status.code]})
 }))})
 function clearPages(){setCursor('');setLaneCursors({})}
 function open(id:string){setUrl(id?{project:id}:{});setView('list');setList('');setSearch('');setPriority('');setMessage('');setError('');clearPages()}
 async function refresh(){
   // Project-wide revisions also invalidate cached pages for other filters and lanes.
   query.removeQueries({queryKey:['project-planning',w],type:'inactive',predicate:q=>['tasks','lane'].includes(String(q.queryKey[3]))})
   await Promise.all([query.invalidateQueries({queryKey:['project-planning',w]}),query.invalidateQueries({queryKey:['home-tasks',w]}),query.invalidateQueries({queryKey:['hierarchy-tasks',w]}),query.invalidateQueries({queryKey:['home-overview']}),query.invalidateQueries({queryKey:['home-overview-all-tasks']}),query.invalidateQueries({queryKey:['project-overview-links']}),query.invalidateQueries({queryKey:['planner',w]})])
 }
 const setStatus=useMutation({mutationFn:async({task,value}:{task:ProjectTask;value:string})=>{
   try{return await projectApi.patchTask(w,p,task,{status:value})}
   catch(error){
     if((error as {response?:{status?:number}})?.response?.status!==412)throw error
     // An edit elsewhere can advance the project revision. Retry only if the
     // status the user saw is unchanged; otherwise surface the conflict.
     const current=await projectApi.task(w,p,task.id)
     if(current.status!==task.status||!current.can_update_status)throw error
     return projectApi.patchTask(w,p,current,{status:value})
   }
 },
   onSuccess:async()=>{setError('');setMessage('Task status updated.');await refresh()},
   onError:e=>{setMessage('');setError((e as {response?:{status?:number}})?.response?.status===412?'This task changed. Check the latest status before trying again.':showError(e,'Could not update task status.'));void refresh()}})
 function statuses(task:ProjectTask){return options.data?.lists.find(l=>l.id===task.home_list_id)?.statuses||[]}
 function statusControl(task:ProjectTask){return task.can_update_status&&statuses(task).some(s=>s.code===task.status)?
   <select aria-label={'Status for '+task.title} value={task.status} disabled={setStatus.isPending} onChange={e=>setStatus.mutate({task,value:e.target.value})}>{statuses(task).map(s=><option key={s.code} value={s.code}>{s.name}</option>)}</select>:
   <span className="pp-badge">{statuses(task).find(s=>s.code===task.status)?.name||statusText(task.status)}</span>}
 function dueInstant(day:string){
   // Interpret a project due date as its local 17:00; preserve exact legacy
   // timestamps on edits when the date field is unchanged.
   const target=Date.parse(day+'T17:00:00Z')
   let instant=target
   const fmt=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'})
   for(let i=0;i<3;i++){const a=Object.fromEntries(fmt.formatToParts(new Date(instant)).map(x=>[x.type,x.value]));const local=Date.parse(a.year+'-'+a.month+'-'+a.day+'T'+a.hour+':'+a.minute+':'+a.second+'Z');instant+=target-local}
   return new Date(instant).toISOString()
 }
 function taskActions(task:ProjectTask){
  return task.can_edit&&<div className="pp-row-actions"><button type="button" aria-label={'Edit '+task.title} onClick={()=>setModal({type:'task',task})}>Edit</button>
   <button type="button" aria-label={'Add subtask to '+task.title} onClick={()=>setModal({type:'task',parent:task})}>Subtask</button></div>
 }
 const spaces=context.data?.spaces||[]
 if(context.isError&&!p)return <section className="pp-page"><h1>Projects</h1><Alert text={showError(context.error,'Project Planner is unavailable.')}/><button type="button" onClick={()=>void context.refetch()}>Retry</button></section>
 return <div className="pp-page">
  <header className="pp-header"><div>
   {p&&<button type="button" className="pp-back" onClick={()=>open('')}><ArrowLeft size={16}/> All projects</button>}
   <div className="pp-eyebrow">PROJECT PLANNER</div><h1>{p?project?.name||'Project':'Projects'}</h1>
   <p>{p?(project?.description||'Only tasks linked to this project appear here.'):'Give each project its own plan and permissions, within an existing Space.'}</p>
  </div><div className="pp-actions">
   <Link to={workHubHref(w,'projects')}>Spaces hub</Link>{p&&<Link to={workHubHref(w,'tasks')}>All workspace tasks</Link>}
   {!p&&<Link to="/workspace/planner">My plan</Link>}
   {!p&&spaces.some(s=>s.can_create)&&<button type="button" className="pp-primary" onClick={()=>setModal({type:'project'})}><Plus size={16}/> New project</button>}
   {project&&management&&<><button type="button" onClick={()=>setModal({type:'access'})}>Project access</button><button type="button" onClick={()=>setModal({type:'project',project,etag:active.data?.etag})}>Edit project</button></>}
   {project&&(project.capabilities.includes('archive')||project.capabilities.includes('restore'))&&<button type="button" onClick={()=>setModal({type:'lifecycle'})}>{project.archived_at?'Restore':'Archive'}</button>}
   {project&&management&&Boolean(options.data?.lists.length)&&<button type="button" className="pp-primary" onClick={()=>setModal({type:'task',list:listChoice?.id||defaultList?.id})}><Plus size={16}/> New task</button>}
  </div></header>
  <Alert text={error}/>
  {message&&<p role="status" className="pp-message">{message}</p>}
  {!p?<><div className="pp-toolbar">
   <label>Space<select value={space} onChange={e=>{setSpace(e.target.value);setProjectCursor('')}}><option value="">All Spaces</option>{spaces.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
   <label>Projects<select value={archive} onChange={e=>{setArchive(e.target.value);setProjectCursor('')}}><option value="exclude">Active projects</option><option value="only">Archived projects</option><option value="include">All projects</option></select></label>
  </div>
  {directory.isLoading&&<p role="status">Loading projects…</p>}
  {directory.isError&&<Alert text={showError(directory.error,'Could not load projects.')}/>}
  {directory.isSuccess&&!directory.data.results.length&&<div className="pp-empty"><FolderKanban size={24}/><h2>No projects in this view</h2><p>{spaces.some(s=>s.can_create)?'Create a project under a Space to start a shared plan.':'Projects appear here when a manager gives you access.'}</p></div>}
  <div className="pp-project-grid">{directory.data?.results.map(row=><button type="button" className="pp-card" key={row.id} onClick={()=>open(row.id)}>
    <div><span className="pp-space-label">{spaces.find(s=>s.id===row.space_id)?.name||'Space'}</span><span className="pp-badge">{row.archived_at?'Archived':statusText(row.status)}</span></div>
    <h2>{row.name}</h2><p>{row.description||'Open the project plan'}</p><small>{row.target_end_date?'Target '+dateText(row.target_end_date,'UTC'):roleText[row.effective_role]}</small>
  </button>)}</div>
  {(projectCursor||directory.data?.next_cursor)&&<div className="pp-actions">{projectCursor&&<button onClick={()=>setProjectCursor('')}>First page</button>}{directory.data?.next_cursor&&<button onClick={()=>setProjectCursor(directory.data.next_cursor!)}>Next projects</button>}</div>}
  </>:<>
  {active.isLoading&&<p role="status">Loading project…</p>}
  {active.isError&&<Alert text={showError(active.error,'This project is not available.')}/>}
  {project&&<><div className="pp-overview"><div><span className="pp-badge">{project.archived_at?'Archived':statusText(project.status)}</span> <span className="pp-badge">{roleText[project.effective_role]}</span></div>
   <div><b>Start</b><span>{dateText(project.start_date,'UTC')}</span></div><div><b>Target</b><span>{dateText(project.target_end_date,'UTC')}</span></div>
   {(project.goals||project.success_criteria)&&<details><summary>Goals and success criteria</summary>{project.goals&&<p><b>Goals:</b> {project.goals}</p>}{project.success_criteria&&<p><b>Success criteria:</b> {project.success_criteria}</p>}</details>}</div>
   {project.archived_at?<p className="pp-empty">This project is archived. Its records are preserved. Restore it to resume planning.</p>:<>
   {sharedTaskId&&<section aria-label="Shared project task" className="pp-card">
     <button type="button" onClick={()=>setUrl({workspace:w,project:p},{replace:true})}>Close shared task</button>
     {sharedTask.isPending?<p role="status">Loading shared task…</p>:sharedTask.isError?<Alert text="This task is no longer shared with you."/>:sharedTask.data&&<>
       <h2>{sharedTask.data.title}</h2><small>{sharedTask.data.workspace_name} · Shared read-only</small>
       <p>{statusText(sharedTask.data.status)} · {statusText(sharedTask.data.priority)} · Due {dateText(sharedTask.data.due_at,zone)}</p>
       {sharedTask.data.description&&<p className="pp-shared-description">{sharedTask.data.description}</p>}
     </>}
   </section>}
   {linkedTaskId&&<section aria-label="Selected project task" className="pp-card">
     <div className="pp-actions"><button type="button" onClick={()=>setUrl({project:p},{replace:true})}>Close selected task</button><Link to="/workspace/">Back to Overview</Link></div>
     {linkedTask.isPending&&<p role="status">Opening task…</p>}
     {linkedTask.isError&&<Alert text={showError(linkedTask.error,'This task is not available.')}/>}
     {linkedTask.data&&<><h2>{linkedTask.data.title}</h2><p>{linkedTask.data.description}</p>{statusControl(linkedTask.data)}{taskActions(linkedTask.data)}</>}
   </section>}
   <div className="pp-toolbar"><div className="pp-views" aria-label="Project views">
    <button type="button" aria-pressed={view==='list'} onClick={()=>setView('list')}><LayoutList size={15}/> List</button>
    <button type="button" aria-pressed={view==='kanban'} onClick={()=>setView('kanban')}><FolderKanban size={15}/> Kanban</button>
    <button type="button" aria-pressed={view==='wbs'} onClick={()=>setView('wbs')}><GitBranch size={15}/> Work breakdown</button>
   </div>{view==='wbs'?management&&<button type="button" onClick={()=>setModal({type:'node'})}>Add phase or List</button>:<>
    <label>List<select value={view==='kanban'?listChoice?.id||'':list} onChange={e=>{setList(e.target.value);clearPages()}}>{view==='list'&&<option value="">All Lists</option>}{options.data?.lists.map(l=><option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
    <label>Priority<select value={priority} onChange={e=>{setPriority(e.target.value);clearPages()}}><option value="">All priorities</option>{['URGENT','HIGH','NORMAL','LOW'].map(v=><option key={v} value={v}>{statusText(v)}</option>)}</select></label>
    <label className="pp-search">Search<input type="search" value={search} placeholder="Search project tasks" onChange={e=>{setSearch(e.target.value);clearPages()}}/></label></>}</div>
   {options.isError&&<Alert text="Could not load project Lists and statuses."/>}
   {view==='wbs'&&<ScopeTree w={w} p={p} manage={management} onCreate={parent=>setModal({type:'node',parent})} refresh={refresh}/>}
   {view==='list'&&(linked.isError||linked.data?.results.length||referenceCursor)?<section aria-label="Linked tasks" className="pp-table-wrap">
    <h3>Linked tasks in other workspaces</h3>
    <Alert text={linked.isError?'Could not load linked tasks.':''}/>
    <ul>{linked.data?.results.map(task=><li key={task.id}>
      <Link to={task.shared_read_only?'?'+new URLSearchParams({workspace:w,project:p,shared_task:task.id}):inboxTaskPath(task.id,task.workspace_id)}>{task.title}</Link>
      {' '}<small>{task.workspace_name} · {statusText(task.status)}{task.shared_read_only?' · Shared read-only':''}</small>
      {task.can_share&&<button type="button" onClick={()=>setModal({type:'share-reference',taskId:task.id,title:task.title})}
        aria-label={'Share linked task '+task.title}>Share task</button>}
    </li>)}</ul>
    {referenceCursor&&<button type="button" onClick={()=>setReferenceCursor(undefined)}>First page</button>}
    {linked.data?.next_cursor&&<button type="button" onClick={()=>setReferenceCursor(linked.data?.next_cursor||undefined)}>More linked tasks</button>}
   </section>:null}
   {view==='list'&&<section aria-label="Project task list" className="pp-table-wrap">
    {tasks.isLoading&&<p role="status">Loading tasks…</p>}
    {tasks.isError&&<Alert text={showError(tasks.error,'Could not load tasks.')}/>}
    {tasks.isSuccess&&(!tasks.data.results.length?<p className="pp-empty">No tasks match this view.</p>:<table className="pp-table"><thead><tr><th>Task</th><th>Status</th><th>Priority</th><th>Assignees</th><th>Due date</th><th>Actions</th></tr></thead><tbody>
    {tasks.data.results.map(task=><tr key={task.id}><td><b>{task.parent_task_id&&'↳ '}{task.title}</b>{task.parent_task_id&&<small>Subtask</small>}{task.description&&<small>{task.description}</small>}</td>
    <td>{statusControl(task)}</td><td>{statusText(task.priority)}</td><td>{task.assignees?.map(a=>a.name).join(', ')||'Unassigned'}</td><td>{dateText(task.deadline_at,zone)}</td><td>{taskActions(task)}</td></tr>)}</tbody></table>)}
    {(cursor||tasks.data?.next_cursor)&&<div className="pp-actions">{cursor&&<button type="button" onClick={()=>setCursor('')}>First page</button>}{tasks.data?.next_cursor&&<button type="button" onClick={()=>setCursor(tasks.data.next_cursor!)}>Next tasks</button>}</div>}
   </section>}
   {view==='kanban'&&<section className="pp-board" aria-label="Project Kanban board">
    {!listChoice&&<p role="status">No Lists are available for this board.</p>}
    {listChoice?.statuses.map((status,index)=>{const lane=lanes[index];return <section key={status.code} className="pp-lane" aria-label={status.name}
       onDragOver={event=>event.preventDefault()} onDrop={event=>{event.preventDefault();const id=event.dataTransfer.getData('text/plain');const task=lanes.flatMap(x=>x.data?.results||[]).find(x=>x.id===id);if(task?.can_update_status&&task.status!==status.code&&!setStatus.isPending)setStatus.mutate({task,value:status.code})}}>
      <header><h3>{status.name}</h3><span className="pp-badge">{lane?.data?.results.length??0}{lane?.data?.next_cursor?'+':''}</span></header>
      {lane?.isLoading&&<p role="status">Loading…</p>}{lane?.isError&&<Alert text={showError(lane.error,'Could not load this column.')}/>}
      {lane?.data?.results.map(task=><article className="pp-kanban-card" key={task.id} draggable={task.can_update_status} onDragStart={event=>event.dataTransfer.setData('text/plain',task.id)}>
        <b>{task.title}</b>{task.parent_task_id&&<small>Subtask</small>}<small>{task.assignees?.map(a=>a.name).join(', ')||'Unassigned'}</small><small>{statusText(task.priority)} · {task.deadline_at?dateText(task.deadline_at,zone):'No due date'}</small>{statusControl(task)}{taskActions(task)}</article>)}
      {lane?.isSuccess&&!lane.data.results.length&&<p className="pp-note">No tasks</p>}
      {laneCursors[status.code]&&<button type="button" onClick={()=>setLaneCursors(c=>({...c,[status.code]:''}))}>First page</button>}
      {lane?.data?.next_cursor&&<button type="button" onClick={()=>setLaneCursors(c=>({...c,[status.code]:lane.data.next_cursor!}))}>Next cards</button>}
    </section>})}
   </section>}
   </>}</>}
  </>}
  {modal?.type==='share-reference'&&<ReferenceSharing key={modal.taskId} w={w} project={p} taskId={modal.taskId} title={modal.title}
    close={()=>setModal(null)} refreshed={()=>void refresh()}/>}
  {modal?.type==='project'&&<SavePanel title={modal.project?'Edit project':'New project'} button={modal.project?'Save project':'Create project'} onClose={()=>setModal(null)} onSave={async (f,key)=>{
    const data={name:val(f,'name'),description:val(f,'description'),goals:val(f,'goals'),success_criteria:val(f,'success_criteria'),start_date:val(f,'start_date')||null,target_end_date:val(f,'target_end_date')||null}
    if(modal.project)await projectApi.patchProject(w,p,{...data,status:val(f,'status')},modal.etag||'')
    else {const created=await projectApi.createProject(w,{...data,space_id:val(f,'space_id')},key);open(created.id)}
    await refresh();setMessage(modal.project?'Project updated.':'Project created.')
  }}><CharterFields project={modal.project} spaces={spaces} space={space}/></SavePanel>}
  {modal?.type==='task'&&options.data&&<SavePanel title={modal.task?'Edit task':modal.parent?'New subtask':'New task'} button={modal.task?'Save task':modal.parent?'Create subtask':'Create task'} onClose={()=>setModal(null)} onSave={async(f,key)=>{
    const day=val(f,'deadline')
    const data={title:val(f,'title'),description:val(f,'description'),priority:val(f,'priority'),...(val(f,'status')?{status:val(f,'status')}:{}),
      assignee_user_ids:f.getAll('assignee').map(String),estimate_minutes:val(f,'estimate')?Number(val(f,'estimate')):null,
      ...(day===val(f,'original_deadline_date')&&modal.task?{}:{deadline_at:day?dueInstant(day):null})}
    if(modal.task)await projectApi.patchTask(w,p,modal.task,data)
    else await projectApi.createTask(w,p,{...data,home_list_id:modal.parent?.home_list_id||val(f,'home_list_id'),parent_task_id:modal.parent?.id||null},key)
    await refresh();setMessage(modal.task?'Task updated.':modal.parent?'Subtask created.':'Task created.')
  }}><TaskFields task={modal.task} parent={modal.parent} defaultList={modal.list} options={options.data} zone={zone}/></SavePanel>}
  {modal?.type==='access'&&project&&<SavePanel title="Project access" button="Save access" onClose={()=>setModal(null)} onSave={async (f,key)=>{
     const person=val(f,'person'),role=val(f,'role')
     if(!person)throw new Error('Choose a person.')
     if(role==='OWNER')await projectApi.transferOwner(w,p,person,active.data?.etag||'',key)
     else await projectApi.grant(w,p,person,role as Grant['role']|'',active.data?.etag||'')
     await refresh();setMessage('Project access updated.')
  }}>
    <p className="pp-note">Project grants do not bypass private Space access. Workspace admins already administer projects.</p>
    {grants.isError&&<Alert text="Could not load the current grants."/>}
    {grants.data?.results.length?<ul className="pp-grants">{grants.data.results.map(g=><li key={g.membership_id}>{options.data?.grant_candidates.find(m=>m.membership_id===g.membership_id)?.name||'Workspace member'} <span className="pp-badge">{roleText[g.role]}</span></li>)}</ul>:<p>No separate grants.</p>}
    <label>Workspace member<select name="person" required><option value="">Choose a member</option>{options.data?.grant_candidates.map(m=><option key={m.membership_id} value={m.membership_id}>{m.name}</option>)}</select></label>
    <label>Access level<select name="role" defaultValue="MEMBER"><option value="MEMBER">Member</option><option value="VIEWER">Viewer (read only)</option>{project.effective_role==='ADMIN'&&<><option value="MANAGER">Project manager</option><option value="OWNER">Transfer project ownership</option></>}<option value="">Remove project grant</option></select></label>
  </SavePanel>}
  {modal?.type==='node'&&<SavePanel title="Add to work breakdown" button="Add item" onClose={()=>setModal(null)} onSave={async (f,key)=>{
    const current=await projectApi.wbs(w,p); await projectApi.node(w,p,{kind:val(f,'kind'),title:val(f,'title'),parent_id:modal.parent?.id||null},current.etag,key);await refresh();setMessage('Work breakdown updated.')
  }}><label>Type<select name="kind"><option value="PHASE">Phase</option><option value="LIST">List</option></select></label>
  <label>Name<input name="title" required maxLength={120}/></label>{nodeBase.isError&&<Alert text="The current structure could not be loaded."/>}</SavePanel>}
  {modal?.type==='lifecycle'&&project&&<SavePanel title={project.archived_at?'Restore project?':'Archive project?'} button={project.archived_at?'Restore project':'Archive project'} onClose={()=>setModal(null)} onSave={async(_f,key)=>{
     await projectApi.lifecycle(w,p,!!project.archived_at,active.data?.etag||'',key);await refresh();setMessage(project.archived_at?'Project restored.':'Project archived. Its history was kept.')
  }}><p>{project.archived_at?'The project becomes available in active views again.':'This removes the project from active views. Tasks and history are kept.'}</p></SavePanel>}
 </div>
}
