import { useId, useLayoutEffect, useRef } from 'react'
import { CalendarDays, Link2, ListChecks, X } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { homeApi, type Task } from '../../home/homeService'
import { visibleTaskProgress } from '../../home/taskProgress'
import { formatWorkspaceDate } from '../../workspaces/teamDateUtils'
import type { Workspace } from '../../workspaces/workspaceService'
import { TaskStatusPicker } from './TaskStatusPicker'
import './DeveloperTasks.css'

const statusOf=(task:Task)=>task.available_statuses?.find(item=>item.code===task.status)?.name||task.status.replaceAll('_',' ')
const completed=(task:Task)=>visibleTaskProgress(task)===100

export function DeveloperTasks({workspace,view,userId,search,onOpen}:{workspace:Workspace;view:'overview'|'my-tasks';userId:string;search:string;onOpen:(task:Task)=>void}){
  const tasks=useQuery({queryKey:['developer-tasks',workspace.id],queryFn:()=>homeApi.tasksForWorkspace(workspace.id)})
  const rows=tasks.data||[]
  const needle=search.trim().toLowerCase()
  const visible=needle?rows.filter(task=>[task.title,task.description,task.team_name,statusOf(task)].some(value=>value?.toLowerCase().includes(needle))):rows
  const shared=rows.filter(task=>Boolean(task.visible_collaboration_team_ids?.length)).length
  return <div className="developer-work">
    <header><div><span>DEVELOPER · WORKSPACE</span><h1>{view==='overview'?'Team work overview':'My Tasks'}</h1><p>Showing team tasks and tasks shared with you in {workspace.name}. Use the top workspace menu to switch workspaces. You can update the status of tasks assigned to you.</p></div><Link to="/workspace/teams">Open my teams</Link></header>
    {view==='overview'&&tasks.isSuccess&&<div className="developer-work-metrics"><section><strong>{rows.length}</strong><span>Visible tasks</span></section><section><strong>{rows.filter(task=>task.assignee_ids.includes(userId)&&!completed(task)).length}</strong><span>Assigned to you</span></section><section><strong>{shared}</strong><span>Shared across teams</span></section></div>}
    <section className="developer-work-list" aria-label="Visible tasks"><h2>Visible tasks</h2>
    {tasks.isPending?<p role="status">Loading tasks.</p>:tasks.isError?<p role="alert">Could not load tasks. <button onClick={()=>void tasks.refetch()}>Retry</button></p>:!visible.length?<p>{needle?'No visible tasks match your search.':'No team or shared tasks yet.'}</p>:<ul>{visible.map(task=><li key={task.id}><button type="button" onClick={()=>onOpen(task)}>
      <ListChecks size={17} aria-hidden="true"/><span><b>{task.title}</b><small>{statusOf(task)}{task.due_at?' · '+formatWorkspaceDate(task.due_at,workspace.time_zone):''}</small></span>{Boolean(task.visible_collaboration_team_ids?.length)&&<i><Link2 size={14} aria-hidden="true"/> Shared</i>}
    </button></li>)}</ul>}
    </section>
  </div>
}

import { TaskBlockerBadge, TaskBlockerPanel, TaskMoreActions, useTaskBlockers } from './TaskBlockers'

function AssignedTaskBlockers({taskId,workspaceId,initialBlockerId,onDateChange}:{taskId:string;workspaceId:string;initialBlockerId?:string;onDateChange?:(due:string|null,days:number)=>void}){
  const controls=useTaskBlockers({taskId,workspaceId,initialBlockerId,onDateChange})
  return <div className="developer-task-blockers"><div className="tb-actions"><TaskBlockerBadge controls={controls}/><TaskMoreActions controls={controls}/></div><TaskBlockerPanel controls={controls}/></div>
}

export function DeveloperTaskDetails({task,dark,onClose,onStatusChange,busy=false,blockerWorkspaceId,initialBlockerId,onBlockerDate}:{task:Task;dark:boolean;onClose:()=>void;onStatusChange?:(status:string)=>void;busy?:boolean;blockerWorkspaceId?:string;initialBlockerId?:string;onBlockerDate?:(due:string|null,days:number)=>void}){
  const dialog=useRef<HTMLDialogElement>(null)
  const title=useId()
  useLayoutEffect(()=>{
    const modal=dialog.current,opener=document.activeElement
    if(modal && typeof modal.showModal === "function")modal.showModal()
    else modal?.setAttribute("open","")
    return ()=>{
      if(modal?.open){if(typeof modal.close==="function")modal.close();else modal.removeAttribute("open")}
      if(opener instanceof HTMLElement&&opener.isConnected)opener.focus({preventScroll:true})
    }
  },[])
  return <dialog ref={dialog} className={dark?"developer-task-dialog dark":"developer-task-dialog"} aria-labelledby={title} onCancel={event=>{event.preventDefault();onClose()}}>
    <header><div><span>{onStatusChange?'ASSIGNED TASK':'READ-ONLY TASK'}</span><h2 id={title}>{task.title}</h2></div><button type="button" aria-label="Close task" onClick={onClose}><X size={19} aria-hidden="true"/></button></header>
    <div><dl><div><dt>Status</dt><dd>{onStatusChange?<TaskStatusPicker label={'Status for '+task.title} value={task.status} options={task.available_statuses||[]} disabled={busy} blocked={Boolean(task.is_blocked||task.is_waiting_buffer)} onChange={onStatusChange}/>:statusOf(task)}</dd></div><div><dt>Priority</dt><dd>{task.priority}</dd></div>{task.due_at&&<div><dt><CalendarDays size={14} aria-hidden="true"/> Due</dt><dd>{formatWorkspaceDate(task.due_at,task.workspace_time_zone)}</dd></div>}</dl>
    <h3>Description</h3><p>{task.description||'No description.'}</p>
    {blockerWorkspaceId&&<AssignedTaskBlockers taskId={task.id} workspaceId={blockerWorkspaceId} initialBlockerId={initialBlockerId} onDateChange={onBlockerDate}/> }
    </div>
  </dialog>
}
