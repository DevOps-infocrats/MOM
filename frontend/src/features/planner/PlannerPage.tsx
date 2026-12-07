import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarDays, ChevronLeft, ChevronRight, Clock3, Flag, Pin, Plus } from 'lucide-react'
import { getApiError } from '../../core/api/http'
import type { Task } from '../home/homeService'
import type { Workspace } from '../workspaces/workspaceService'
import PlannerBlockDialog, {type PlannerDraft} from './PlannerBlockDialog'
import { plannerApi, type PlannerDay, type PlanTask, type WorkBlock } from './plannerService'
import { clock, dueLabel, duration, localFormTime, longDay, monday, shiftDay, shortDay } from './plannerDates'
import './PlannerPage.css'

const groups=[
  ['pinned','Pinned'],
  ['overdue','Overdue'],
  ['soon','Due soon'],
  ['ready','Ready'],
  ['blocked','Blocked'],
] as const
type Group=typeof groups[number][0]
const groupOf=(task:PlanTask):Group=>task.readiness!=='READY'?'blocked':task.pinned?'pinned':task.timing==='OVERDUE'?'overdue':task.timing==='DUE_SOON'?'soon':'ready'
const readinessLabel=(state:string)=>state==='WAITING_BUFFER'?'Waiting for buffer':state==='WAITING_DEPENDENCY'?'Waiting on dependency':state==='CONFLICT'?'Dependency conflict':'Blocked'

export default function PlannerPage({workspace,userId,onOpenTask}:{workspace:Workspace;userId:string;onOpenTask:(task:Task)=>void}) {
  const zone=workspace.time_zone||'UTC'
  const today=localFormTime(new Date().toISOString(),zone).slice(0,10)
  const [selected,setSelected]=useState(today)
  const [mode,setMode]=useState<'day'|'week'>('day')
  const [filter,setFilter]=useState('all')
  const [query,setQuery]=useState('')
  const [draft,setDraft]=useState<PlannerDraft|null>(null)
  const [cancel,setCancel]=useState<WorkBlock|null>(null)
  const [pending,setPending]=useState(false)
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const cache=useQueryClient()
  const prefix=['planner',workspace.id,userId]
  const agenda=useQuery({queryKey:[...prefix,'agenda',mode,selected],queryFn:()=>plannerApi.agenda(workspace.id,mode==='week'?monday(selected):selected,mode==='week'?7:1)})
  const queue=useQuery({queryKey:[...prefix,'queue'],queryFn:()=>plannerApi.queue(workspace.id)})
  const days=agenda.data?.days||[]
  const tasks=queue.data?.tasks||[]
  const matching=tasks.filter(task=>task.title.toLowerCase().includes(query.toLowerCase().trim())&&(filter==='all'||groupOf(task)===filter))
  const refresh=()=>cache.invalidateQueries({queryKey:prefix})
  const daySelected=days.find(day=>day.date===selected)
  const capacity=days.reduce((total,day)=>total+day.capacity_minutes,0)
  const free=days.reduce((total,day)=>total+day.free_minutes,0)
  const work=days.reduce((total,day)=>total+day.planned_minutes,0)
  const collisions=days.reduce((total,day)=>total+day.blocks.filter(block=>block.conflict).length,0)

  function deadlineRisk(task:PlanTask) {
    if(!task.due_at||task.timing==='OVERDUE'||task.readiness!=='READY'||task.remaining_minutes===0||!days.length)return false
    const now=Date.now(), deadline=Date.parse(task.due_at)
    const first=days[0].date,last=days[days.length-1].date
    const dueDay=localFormTime(task.due_at,zone).slice(0,10)
    if(first>today||last<dueDay)return false
    const freeMinutes=days.reduce((total,day)=>total+day.free_slots.reduce((value,slot)=>value+Math.max(0,Math.min(Date.parse(slot.ends_at),deadline)-Math.max(Date.parse(slot.starts_at),now))/60000,0),0)
    return freeMinutes<(task.remaining_minutes??15)
  }

  function create(task?:PlanTask,day=daySelected, start?:string) {
    setError('');setNotice('')
    const opening=day?.free_slots[0]?.starts_at||day?.work_start
    setDraft({task,date:day?.date||selected,initialStart:start||(opening?localFormTime(opening,zone).slice(11):'09:00')})
  }
  function edit(block:WorkBlock) {
    setError('');setNotice('')
    const local=localFormTime(block.starts_at,zone)
    setDraft({block,task:tasks.find(task=>task.id===block.task_id),date:local.slice(0,10),initialStart:local.slice(11)})
  }
  async function run(action:()=>Promise<unknown>,message:string) {
    if(pending)return
    setPending(true);setError('');setNotice('')
    try {await action();setNotice(message);await refresh()}
    catch(reason){setError(getApiError(reason,'Could not update your plan.'));void refresh()}
    finally{setPending(false)}
  }
  async function openTask(id:string) {
    setError('')
    try {onOpenTask(await plannerApi.task(workspace.id,id))}
    catch(reason){setError(getApiError(reason,'This task is no longer accessible.'))}
  }
  function renderDay(day:PlannerDay) {
    const events=[...day.blocks.map(block=>({type:'block' as const,data:block})),...day.meetings.map(meeting=>({type:'meeting' as const,data:meeting}))].sort((a,b)=>Date.parse(a.data.starts_at)-Date.parse(b.data.starts_at))
    return <section className="planner-day" key={day.date} aria-label={longDay(day.date)}>
      <header><div><h3>{shortDay(day.date)} {day.date===today&&<small>Today</small>}</h3><p>{day.time_off?'Time off':day.capacity_minutes?duration(day.free_minutes)+' free of '+duration(day.capacity_minutes):'Nonworking day'}</p></div>
        {mode==='week'&&<button type="button" aria-label={'View '+longDay(day.date)} onClick={()=>{setSelected(day.date);setMode('day')}}>Open day</button>}</header>
      {day.capacity_minutes>0&&<meter min={0} max={day.capacity_minutes} value={day.capacity_minutes-day.free_minutes} aria-label={'Reserved working time on '+longDay(day.date)}/>}
      {events.length>0?<ol aria-label="Scheduled items">{events.map(({type,data})=><li key={type+data.id} className={'planner-event planner-event-'+type}>
        <span className="planner-event-time">{clock(data.starts_at,zone)}–{clock(data.ends_at,zone)}</span>
        <div><b>{data.title}</b><small>{type==='meeting'?'Meeting':data.kind==='TASK'?'Task block':'Private focus'}</small>
          {type==='block'&&data.conflict&&<small className="planner-collision">Conflicts with your availability</small>}</div>
        {type==='block'&&mode==='day'&&<div className="planner-event-actions">
          {data.task_id&&<button type="button" onClick={()=>void openTask(data.task_id!)}>Open task</button>}
          {!data.unavailable&&<button type="button" onClick={()=>edit(data)}>Move</button>}
          <button type="button" disabled={pending} onClick={()=>setCancel(data)}>Cancel block</button>
        </div>}
      </li>)}</ol>:<p className="planner-empty">{day.time_off?'No work planned during your time off.':'Nothing scheduled.'}</p>}
      {mode==='day'&&day.free_slots.length>0&&<div className="planner-day-slots"><small>Free slots</small>{day.free_slots.slice(0,5).map(slot=><button type="button" key={slot.starts_at} onClick={()=>create(undefined,day,localFormTime(slot.starts_at,zone).slice(11))}>{clock(slot.starts_at,zone)}–{clock(slot.ends_at,zone)}</button>)}</div>}
    </section>
  }
  return <div className="planner-page">
    <header className="planner-page-header">
      <div><div className="planner-eyebrow">PERSONAL WORK PLAN</div><h1>Planner</h1><p>Decide what to work on and make time for it. Your task deadlines stay as they are.</p></div>
      <div className="planner-header-actions"><Link to="/workspace/my-tasks?view=all">My Tasks</Link><Link to="/workspace/meetings">Meetings</Link>
        <button type="button" className="planner-primary" onClick={()=>create()}><Plus size={16}/> New focus block</button></div>
    </header>
    <div className="planner-toolbar">
      <div className="planner-switch" aria-label="Planner view">
        <button type="button" aria-pressed={mode==='day'} onClick={()=>{setSelected(today);setMode('day')}}>Today</button>
        <button type="button" aria-pressed={mode==='week'} onClick={()=>setMode('week')}>This Week</button>
      </div>
      <div className="planner-date-steps"><button type="button" aria-label={mode==='day'?'Previous day':'Previous week'} onClick={()=>setSelected(value=>shiftDay(value,mode==='day'?-1:-7))}><ChevronLeft size={16}/></button>
        <strong>{mode==='day'?longDay(selected):shortDay(monday(selected))+' – '+shortDay(shiftDay(monday(selected),6))}</strong>
        <button type="button" aria-label={mode==='day'?'Next day':'Next week'} onClick={()=>setSelected(value=>shiftDay(value,mode==='day'?1:7))}><ChevronRight size={16}/></button>
        <label className="planner-jump"><span>Jump to date</span><input type="date" value={selected} onChange={event=>{if(event.target.value)setSelected(event.target.value)}}/></label>
      </div>
      <small>{zone}</small>
    </div>
    {notice&&<p role="status" className="planner-notice">{notice}</p>}
    {error&&<p role="alert" className="planner-alert">{error}</p>}
    {agenda.isLoading&&<p role="status" className="planner-empty">Loading your plan…</p>}
    {agenda.isError&&<p role="alert" className="planner-alert">{getApiError(agenda.error,'Could not load your plan.')} <button type="button" onClick={()=>void agenda.refetch()}>Retry agenda</button></p>}
    {days.length>0&&<div className="planner-stats">
      <div><small>Available hours</small><strong>{duration(capacity)}</strong><span>Work hours less time off</span></div>
      <div><small>Free to plan</small><strong>{duration(free)}</strong><span>After meetings and blocks</span></div>
      <div><small>Work scheduled</small><strong>{duration(work)}</strong><span>{collisions?collisions+' availability conflict'+(collisions===1?'':'s'):'Personal work blocks'}</span></div>
    </div>}
    <div className={'planner-columns'+(mode==='week'?' planner-columns-week':'')}>
      <section className="planner-agenda" aria-label="Agenda">
        <div className="planner-section-heading"><h2><CalendarDays size={18}/> {mode==='week'?'Week at a glance':'Daily agenda'}</h2><p>Workboard meetings only. External calendars are not included.</p></div>
        <div className={mode==='week'?'planner-week':'planner-daily'}>{days.map(renderDay)}</div>
      </section>
      <section className="planner-queue" aria-label="Task queue">
        <div className="planner-section-heading"><h2><Flag size={18}/> Task queue</h2><p>Assigned to you. Planning a block does not change your task.</p></div>
        <div className="planner-queue-tools"><input type="search" aria-label="Search planner tasks" placeholder="Search assigned tasks" value={query} onChange={event=>setQuery(event.target.value)}/>
          <select aria-label="Filter planner tasks" value={filter} onChange={event=>setFilter(event.target.value)}><option value="all">All groups</option>{groups.map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></div>
        {queue.isLoading&&<p role="status" className="planner-empty">Loading assigned tasks…</p>}
        {queue.isError&&<p role="alert" className="planner-alert">Could not load assigned tasks. <button type="button" onClick={()=>void queue.refetch()}>Retry tasks</button></p>}
        {queue.data?.limited&&<p className="planner-empty">Showing up to 300 assigned tasks; use My Tasks to see the full list.</p>}
        {queue.isSuccess&&!matching.length&&<p className="planner-empty">{tasks.length?'No tasks match these filters.':'No open tasks assigned to you in this workspace.'}</p>}
        {groups.map(([key,label])=>{
          const rows=matching.filter(task=>groupOf(task)===key)
          return rows.length>0&&<div className="planner-task-group" key={key}><h3>{label} <small>{rows.length}</small></h3>
            {rows.map(task=><article className="planner-task" key={task.id}>
              <div><button type="button" className="planner-task-title" onClick={()=>void openTask(task.id)}>{task.title}</button>
                <p>{task.due_at?'Due '+dueLabel(task.due_at,zone):'No deadline'} · {task.priority.toLowerCase()} priority</p>
                <small>{task.readiness==='READY'?(task.estimate_minutes===null?'No estimate':task.remaining_minutes===0?'Estimate covered':duration(task.remaining_minutes!)+' not yet planned'):readinessLabel(task.readiness)}
                  {task.planned_minutes>0?' · '+duration(task.planned_minutes)+' scheduled':''}</small>{deadlineRisk(task)&&<p className="planner-collision">Not enough free time before the deadline</p>}</div>
              <div className="planner-task-actions"><button type="button" className="planner-icon" aria-label={(task.pinned?'Unpin ':'Pin ')+task.title} aria-pressed={task.pinned} disabled={pending}
                  onClick={()=>void run(()=>plannerApi.pin(workspace.id,task.id,!task.pinned),task.pinned?'Priority unpinned.':'Priority pinned.')}><Pin size={16}/></button>
                {task.readiness==='READY'&&<button type="button" aria-label={'Schedule '+task.title} onClick={()=>create(task)}><Clock3 size={14}/> Schedule</button>}</div>
            </article>)}
          </div>
        })}
      </section>
    </div>
    {draft&&<PlannerBlockDialog draft={draft} workspace={workspace.id} zone={zone} days={days} onClose={()=>setDraft(null)} onStale={()=>void refresh()}
      onSaved={date=>{setSelected(date);setNotice('Work block saved. Task deadlines are unchanged.');setDraft(null);void refresh()}}/>}
    {cancel&&<section className="planner-cancel" role="alert" aria-label="Confirm cancellation">
      <div><b>Cancel {cancel.title}?</b><p>This removes the work block, not the task.</p></div>
      <button type="button" disabled={pending} onClick={()=>setCancel(null)}>Keep block</button>
      <button type="button" className="planner-primary" disabled={pending} onClick={()=>void run(async()=>{await plannerApi.cancel(workspace.id,cancel.id,cancel.version);setCancel(null)},'Work block cancelled.')}>Confirm cancellation</button>
    </section>}
  </div>
}
