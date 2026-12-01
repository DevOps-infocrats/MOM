import { useMemo, useState } from 'react'
import { CalendarDays, Check, ChevronLeft, ChevronRight, Circle, List, Plus, Search, Settings2, X } from 'lucide-react'
import { Link } from 'react-router-dom'
import type { Meeting, Task } from '../../home/homeService'
import type { Space, WorkList } from '../../hierarchy/hierarchyService'
import type { WorkspaceMember } from '../../workspaces/workspaceService'
import { AgendaTaskPopover } from './AgendaTaskPopover'
import './MyTasksDashboard.css'

type CardKey = 'recents'|'agenda'|'myWork'|'assigned'
type WorkTab = 'TODO'|'DONE'|'DELEGATED'
type AgendaMode = 'LIST'|'CALENDAR'
type Props = {
  userId: string
  userName: string
  tasks: Task[]
  meetings: Meeting[]
  spaces: Space[]
  lists: WorkList[]
  members?: WorkspaceMember[]
  loading: boolean
  error: boolean
  meetingsLoading: boolean
  meetingsError: boolean
  hierarchyError: boolean
  onRetry: () => void
  onRetryMeetings: () => void
  onRetryHierarchy: () => void
  onEdit: (task: Task) => void
  onChange: (task: Task) => void
  onArchive: (id: string) => void
  onShowAllTasks: () => void
}

const defaultCards: Record<CardKey, boolean> = { recents: true, agenda: true, myWork: true, assigned: true }
const cardLabels: Record<CardKey, string> = { recents: 'Recents', agenda: 'Agenda', myWork: 'My Work', assigned: 'Assigned to me' }
const priorities = ['URGENT', 'HIGH', 'NORMAL', 'LOW'] as const
const shortDate = (date: Date) => date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
const dayKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`
const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate())

function readCards(): Record<CardKey, boolean> {
  try {
    const saved = JSON.parse(localStorage.getItem('my-tasks-dashboard-cards') || '{}') as Partial<Record<CardKey, boolean>>
    return { ...defaultCards, ...saved }
  } catch { return defaultCards }
}

function isComplete(task: Task) {
  const category = task.available_statuses?.find(option => option.code === task.status)?.category
  return !!task.completed_at || category === 'DONE' || category === 'CLOSED' || task.status === 'DONE'
}

function formatPriority(priority: string) { return priority[0] + priority.slice(1).toLowerCase() }

export default function MyTasksDashboard({ userId, userName, tasks, meetings, spaces, lists, members = [], loading, error, meetingsLoading, meetingsError, hierarchyError, onRetry, onRetryMeetings, onRetryHierarchy, onEdit, onChange, onArchive, onShowAllTasks }: Props) {
  const [cards, setCards] = useState(readCards)
  const [manageCards, setManageCards] = useState(false)
  const [workTab, setWorkTab] = useState<WorkTab>('TODO')
  const [agendaDay, setAgendaDay] = useState(() => startOfDay(new Date()))
  const [agendaMode, setAgendaMode] = useState<AgendaMode>('CALENDAR')
  const [assignedSearch, setAssignedSearch] = useState('')
  const [assignedPriority, setAssignedPriority] = useState('ALL')
  const [includeClosed, setIncludeClosed] = useState(false)
  const [agendaPopover, setAgendaPopover] = useState<{ id:string; x:number; y:number } | null>(null)
  const popoverTask = tasks.find(task => task.id === agendaPopover?.id)
  const listById = useMemo(() => new Map(lists.map(list => [list.id, list])), [lists])
  const spaceById = useMemo(() => new Map(spaces.map(space => [space.id, space])), [spaces])
  const recentTasks = useMemo(() => [...tasks].sort((a,b) => (b.updated_at || b.created_at || '').localeCompare(a.updated_at || a.created_at || '')).slice(0, 8), [tasks])
  const myWorkTasks = useMemo(() => tasks.filter(task => {
    if (workTab === 'DONE') return isComplete(task) && (task.owner_id === userId || task.assignee_ids.includes(userId))
    if (workTab === 'DELEGATED') return task.owner_id === userId && task.assignee_ids.some(id => id !== userId) && !isComplete(task)
    return !isComplete(task) && (task.owner_id === userId || task.assignee_ids.includes(userId))
  }), [tasks, workTab, userId])
  const groupedWork = useMemo(() => {
    const today = startOfDay(new Date()).getTime()
    const groups: Record<string, Task[]> = { Today: [], Overdue: [], Next: [], Unscheduled: [] }
    for (const task of myWorkTasks) {
      if (!task.due_at) groups.Unscheduled.push(task)
      else {
        const due = startOfDay(new Date(task.due_at)).getTime()
        groups[due < today ? 'Overdue' : due === today ? 'Today' : 'Next'].push(task)
      }
    }
    return Object.entries(groups).filter(([, rows]) => rows.length)
  }, [myWorkTasks])
  const assignedTasks = useMemo(() => tasks.filter(task => task.assignee_ids.includes(userId) && (includeClosed || !isComplete(task)) && task.title.toLowerCase().includes(assignedSearch.trim().toLowerCase()) && (assignedPriority === 'ALL' || task.priority === assignedPriority)).sort((a,b) => (a.due_at || '9999').localeCompare(b.due_at || '9999')), [tasks,userId,includeClosed,assignedSearch,assignedPriority])
  const taskDay = useMemo(() => tasks.filter(task => task.due_at && dayKey(new Date(task.due_at)) === dayKey(agendaDay)).sort((a,b) => (a.due_at||'').localeCompare(b.due_at||'')), [tasks,agendaDay])
  const dayStart = agendaDay.getTime(), dayEnd = dayStart + 24*60*60*1000
  const meetingDay = useMemo(() => meetings.filter(meeting => Date.parse(meeting.starts_at) < dayEnd && Date.parse(meeting.ends_at) > dayStart).sort((a,b) => a.starts_at.localeCompare(b.starts_at)), [meetings,dayStart,dayEnd])
  const toggleCard = (key: CardKey) => setCards(current => {
    const next = { ...current, [key]: !current[key] }
    localStorage.setItem('my-tasks-dashboard-cards', JSON.stringify(next))
    return next
  })
  const stepDay = (amount: number) => setAgendaDay(current => new Date(current.getFullYear(), current.getMonth(), current.getDate()+amount))
  const setToday = () => setAgendaDay(startOfDay(new Date()))
  const contextFor = (task: Task) => {
    const list = task.work_list ? listById.get(task.work_list) : undefined
    const space = list ? spaceById.get(list.space) : undefined
    return list ? `${list.name}${space ? ` · in ${space.name}` : ''}` : task.work_list ? 'List' : 'Personal List'
  }
  const retryAll = () => { onRetry(); if (meetingsError) onRetryMeetings(); if (hierarchyError) onRetryHierarchy() }

  return <main className="mytasks-dashboard">
    <header className="mytasks-header"><div><h1>My Tasks</h1><p>Plan your day, track your assignments, and update progress.</p></div><div><Link className="dashboard-create-task" to="/workspace/my-tasks?view=all"><Plus size={15}/> New task</Link><button className="dashboard-manage" onClick={() => setManageCards(true)}>Manage cards</button><button className="dashboard-settings" aria-label="Manage dashboard cards" title="Manage dashboard cards" onClick={() => setManageCards(true)}><Settings2 size={17}/></button></div></header>
    <h2 className="mytasks-greeting">Good {new Date().getHours()<12?'morning':new Date().getHours()<18?'afternoon':'evening'}, {userName.split(' ')[0] || 'there'}</h2>
    {error && <div className="dashboard-error" role="alert"><span>Tasks could not be loaded.</span><button onClick={retryAll}>Retry</button></div>}
    {meetingsError && cards.agenda && <div className="dashboard-notice" role="alert"><span>Agenda events could not be loaded.</span><button onClick={onRetryMeetings}>Retry agenda</button></div>}
    {hierarchyError && cards.recents && <div className="dashboard-notice" role="status"><span>List and Space names are unavailable. Task data is still shown.</span><button onClick={onRetryHierarchy}>Retry locations</button></div>}

    {!Object.values(cards).some(Boolean) && <section className="dashboard-no-cards"><b>No dashboard cards are visible.</b><p>Choose which cards to show in Manage cards.</p><button onClick={() => setManageCards(true)}>Manage cards</button></section>}
    {loading && !error ? <div className="mytasks-card-grid" aria-label="My Tasks dashboard" aria-busy="true">{Object.values(cards).filter(Boolean).map((_,index)=><div key={index} className="dashboard-card dashboard-card-skeleton"><span/><span/><span/></div>)}</div> : !error && <div className="mytasks-card-grid">
      {cards.recents && <section className="dashboard-card recent-card" aria-labelledby="recent-heading"><header><h2 id="recent-heading">Recents</h2><button onClick={onShowAllTasks}>View all</button></header>{recentTasks.length ? <div className="recent-list">{recentTasks.map(task => <button className="recent-item" key={task.id} onClick={() => onEdit(task)}><span className="recent-type">{task.task_type === 'MILESTONE' ? '◆' : <Circle size={15}/>}</span><span className="recent-copy"><b>{task.title}</b><small>• {contextFor(task)}</small></span></button>)}</div> : <DashboardEmpty title="Nothing recent yet" text="Tasks you work on will show here." action="Open all tasks" onAction={onShowAllTasks}/>}</section>}

      {cards.agenda && <section className="dashboard-card agenda-card" aria-labelledby="agenda-heading"><header><h2 id="agenda-heading">Agenda</h2><div className="agenda-view-switch"><button aria-label="Agenda list view" aria-pressed={agendaMode==='LIST'} onClick={()=>setAgendaMode('LIST')}><List size={17}/></button><button aria-label="Agenda calendar view" aria-pressed={agendaMode==='CALENDAR'} onClick={()=>setAgendaMode('CALENDAR')}><CalendarDays size={17}/></button></div></header><div className="agenda-toolbar"><button aria-label="Previous day" onClick={()=>stepDay(-1)}><ChevronLeft size={16}/></button><button aria-label="Next day" onClick={()=>stepDay(1)}><ChevronRight size={16}/></button><button className="agenda-today" onClick={setToday}>Today</button><time dateTime={dayKey(agendaDay)}>{shortDate(agendaDay)}</time></div>{meetingsLoading ? <p className="dashboard-inline-loading" role="status">Loading agenda…</p> : agendaMode==='LIST' ? <AgendaList tasks={taskDay} meetings={meetingDay} onEdit={onEdit}/> : <AgendaCalendar day={agendaDay} tasks={taskDay} meetings={meetingDay} onInspect={(task,rect)=>setAgendaPopover({id:task.id,x:rect.left,y:rect.bottom+6})}/>}</section>}

      {cards.myWork && <section className="dashboard-card my-work-card" aria-labelledby="my-work-heading"><header><h2 id="my-work-heading">My Work</h2><button className="dashboard-quiet-action" onClick={onShowAllTasks}>View all tasks</button></header><div className="work-tabs" role="tablist" aria-label="My work views">{([['TODO','To Do'],['DONE','Done'],['DELEGATED','Delegated']] as const).map(([key,label])=><button role="tab" aria-selected={workTab===key} className={workTab===key?'selected':''} key={key} onClick={()=>setWorkTab(key)}>{label}</button>)}</div>{groupedWork.length ? <div className="work-groups">{groupedWork.map(([group,rows])=><section className="work-group" key={group}><h3><span>⌄</span>{group}<small>{rows.length}</small></h3>{rows.map(task=><DashboardTaskRow key={task.id} task={task} context={contextFor(task)} onEdit={onEdit} onChange={onChange} onArchive={onArchive}/>)}</section>)}</div> : <DashboardEmpty title={workTab==='TODO'?'No tasks to do':workTab==='DONE'?'No completed tasks':'Nothing delegated'} text={workTab==='TODO'?'Tasks assigned to you or created by you appear here.':workTab==='DONE'?'Completed work will appear here.':'Tasks you assigned to others appear here.'} action="Open all tasks" onAction={onShowAllTasks}/>}</section>}

      {cards.assigned && <section className="dashboard-card assigned-card" aria-labelledby="assigned-heading"><header><h2 id="assigned-heading">Assigned to me</h2><button className="assigned-add" aria-label="Add a task" onClick={onShowAllTasks}><Plus size={19}/></button><button className="dashboard-settings" aria-label="Assigned task filters" title="Assigned task filters" onClick={()=>document.getElementById('assigned-task-search')?.focus()}>···</button></header><div className="assigned-toolbar"><label className="assigned-search"><Search size={15}/><input id="assigned-task-search" aria-label="Search assigned tasks" placeholder="Search" value={assignedSearch} onChange={event=>setAssignedSearch(event.target.value)}/></label><label className="assigned-filter-label"><span className="sr-only">Filter assigned tasks by priority</span><select aria-label="Filter assigned tasks by priority" value={assignedPriority} onChange={event=>setAssignedPriority(event.target.value)}><option value="ALL">All priorities</option>{priorities.map(value=><option key={value} value={value}>{formatPriority(value)}</option>)}</select></label><label className="assigned-closed"><input type="checkbox" checked={includeClosed} onChange={event=>setIncludeClosed(event.target.checked)}/> Closed</label></div><div className="assigned-table"><div className="assigned-table-head"><b>Name</b><b>Priority</b></div>{assignedTasks.length ? assignedTasks.map(task=><DashboardTaskRow key={task.id} task={task} context={contextFor(task)} onEdit={onEdit} onChange={onChange} onArchive={onArchive} table/>) : <DashboardEmpty title="No assigned tasks" text={assignedSearch || assignedPriority!=='ALL' ? 'Change the filters to see more work.' : 'Tasks assigned to you will appear here.'} action="Create a task" onAction={onShowAllTasks}/>}</div></section>}
    </div>}

    <button className="dashboard-all-tasks" onClick={onShowAllTasks}>Open all tasks and views</button>

    {agendaPopover && popoverTask && <AgendaTaskPopover key={popoverTask.id} task={popoverTask} members={members} x={agendaPopover.x} y={agendaPopover.y} onChange={onChange} onOpen={onEdit} onClose={()=>setAgendaPopover(null)}/>}

    {manageCards && <div className="dashboard-modal-backdrop" role="presentation" onMouseDown={event=>{if(event.target===event.currentTarget)setManageCards(false)}}><section className="dashboard-modal" role="dialog" aria-modal="true" aria-labelledby="manage-cards-heading"><header><h2 id="manage-cards-heading">Manage cards</h2><button aria-label="Close manage cards" onClick={()=>setManageCards(false)}><X size={18}/></button></header><p>Choose the cards shown on your My Tasks dashboard.</p>{(Object.keys(cardLabels) as CardKey[]).map(key=><label className="dashboard-card-toggle" key={key}><input type="checkbox" checked={cards[key]} onChange={()=>toggleCard(key)}/><span>{cardLabels[key]}</span></label>)}<footer><button onClick={()=>{localStorage.setItem('my-tasks-dashboard-cards',JSON.stringify(defaultCards));setCards(defaultCards)}}>Reset cards</button><button className="dashboard-manage" onClick={()=>setManageCards(false)}>Done</button></footer></section></div>}
  </main>
}

function DashboardTaskRow({task,context,onEdit,onChange,onArchive,table=false}:{task:Task;context:string;onEdit:(task:Task)=>void;onChange:(task:Task)=>void;onArchive:(id:string)=>void;table?:boolean}) {
  const complete = isComplete(task)
  const choices = task.available_statuses?.length ? task.available_statuses : [
    {code:'TODO',name:'To do',category:'NOT_STARTED' as const,color:'#888888',position:0},
    {code:'IN_PROGRESS',name:'In progress',category:'ACTIVE' as const,color:'#888888',position:1},
    {code:'DONE',name:'Done',category:'DONE' as const,color:'#888888',position:2},
  ]
  const next = complete ? choices.find(option=>option.category==='NOT_STARTED') : choices.find(option=>option.category==='DONE'||option.category==='CLOSED')
  return <article className={`dashboard-task-row ${table?'assigned-task-row':''}`}><button className={`dashboard-task-check ${complete?'done':''}`} aria-label={`${complete?'Reopen':'Complete'} ${task.title}`} disabled={!next} onClick={()=>next&&onChange({...task,status:next.code})}>{complete?<Check size={12}/>:null}</button><div className="dashboard-task-main"><button className="dashboard-task-title" onClick={()=>onEdit(task)}>{task.title}</button><small>{context}{task.due_at?` · ${new Date(task.due_at).toLocaleDateString()}`:''}</small></div>{table&&<span className={`priority ${task.priority.toLowerCase()}`}>{formatPriority(task.priority)}</span>}{!table&&<span className={`dashboard-priority ${task.priority.toLowerCase()}`}>{formatPriority(task.priority)}</span>}<button className="dashboard-row-action" aria-label={`Archive ${task.title}`} title="Archive task" onClick={()=>onArchive(task.id)}>×</button></article>
}

function AgendaList({tasks,meetings,onEdit}:{tasks:Task[];meetings:Meeting[];onEdit:(task:Task)=>void}) {
  if(!tasks.length&&!meetings.length)return <DashboardEmpty title="Nothing scheduled" text="Tasks with due dates and workspace meetings appear here."/>
  return <div className="agenda-list">{tasks.map(task=><button key={task.id} className="agenda-list-row" onClick={()=>onEdit(task)}><span>All day</span><b>{task.title}</b><small>Task</small></button>)}{meetings.map(meeting=><article key={meeting.id} className="agenda-list-row"><time>{new Date(meeting.starts_at).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'})}</time><b>{meeting.title}</b><small>Meeting</small></article>)}</div>
}

function AgendaCalendar({day,tasks,meetings,onInspect}:{day:Date;tasks:Task[];meetings:Meeting[];onInspect:(task:Task,rect:DOMRect)=>void}) {
  if(!tasks.length&&!meetings.length)return <DashboardEmpty title="Nothing scheduled" text="Tasks with due dates and workspace meetings appear here."/>
  const start = startOfDay(day).getTime(), end = start+24*60*60*1000
  const position = (time:number) => Math.max(0,Math.min(24*60,(time-start)/60000))
  return <div className="agenda-calendar"><div className="agenda-all-day"><span>All day</span><div>{tasks.map(task=><button key={task.id} onClick={event=>onInspect(task,event.currentTarget.getBoundingClientRect())}>{task.title}</button>)}</div></div><div className="agenda-time-grid">{Array.from({length:24},(_,hour)=><div className="agenda-hour" key={hour}><time>{new Date(2000,0,1,hour).toLocaleTimeString(undefined,{hour:'numeric'})}</time><span/></div>)}{meetings.map(meeting=>{const startTime=Math.max(Date.parse(meeting.starts_at),start),endTime=Math.min(Date.parse(meeting.ends_at),end);const top=position(startTime),height=Math.max(28,position(endTime)-top);return <article className="agenda-meeting-block" key={meeting.id} style={{top:`${top/60*34}px`,height:`${height/60*34}px`}}><b>{meeting.title}</b><small>{new Date(meeting.starts_at).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'})}</small></article>})}</div></div>
}

function DashboardEmpty({title,text,action,onAction}:{title:string;text:string;action?:string;onAction?:()=>void}) {
  return <div className="dashboard-empty"><b>{title}</b><p>{text}</p>{action&&onAction&&<button onClick={onAction}>{action} →</button>}</div>
}
