import { useMemo, useState, type ReactNode } from 'react'
import { CalendarDays, Check, CircleAlert, Plus, RefreshCw, Search } from 'lucide-react'
import { Link } from 'react-router-dom'
import type { OverviewSummary, Task, TaskStatus } from '../../home/homeService'

type Props = {
  data?: OverviewSummary
  isLoading: boolean
  isError: boolean
  isRefreshing: boolean
  onRetry: () => void
  tasksError: boolean
  onRetryTasks: () => void
  userName: string
  workspaceName: string
  workspaceRole: string
  renderTask: (task: Task, statuses: TaskStatus[]) => ReactNode
}

export default function OverviewDashboard({ data, isLoading, isError, isRefreshing, onRetry, tasksError, onRetryTasks, userName, workspaceName, workspaceRole, renderTask }: Props) {
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('ALL')
  const [priority, setPriority] = useState('ALL')
  const statusOptions = useMemo(() => {
    const options = new Map<string, string>()
    data?.recent_tasks.forEach(task => {
      task.available_statuses?.forEach(option => options.set(option.code, option.name))
      if (task.status && !options.has(task.status)) options.set(task.status, task.status.replaceAll('_', ' ').toLowerCase().replace(/\b\w/g, character => character.toUpperCase()))
    })
    return [...options]
  }, [data?.recent_tasks])
  const visibleTasks = useMemo(() => (data?.recent_tasks || []).filter(task =>
    task.title.toLowerCase().includes(search.trim().toLowerCase()) &&
    (status === 'ALL' || task.status === status) &&
    (priority === 'ALL' || task.priority === priority),
  ), [data?.recent_tasks, search, status, priority])
  const totalTasks = (data?.counts.open_tasks || 0) + (data?.counts.completed_tasks || 0)
  const completion = totalTasks ? Math.round((data!.counts.completed_tasks / totalTasks) * 100) : 0
  const urgentTasks = (data?.recent_tasks || []).filter(task => task.priority === 'URGENT' || task.priority === 'HIGH').slice(0, 3)

  return <div className="overview-dashboard" aria-busy={isLoading || isRefreshing}>
    <header className="home-welcome">
      <div><div className="home-eyebrow">{workspaceName} · {workspaceRole.toUpperCase()}</div><h1>Good to have you here, {userName.split(' ')[0] || 'there'} <span>✦</span></h1><p>Your workspace for focused work starts here.</p></div>
      <div className="overview-header-actions"><button className="overview-refresh" aria-label="Refresh overview" title="Refresh overview" onClick={onRetry} disabled={isRefreshing}><RefreshCw size={15} className={isRefreshing ? 'spinning' : ''}/><span>Refresh</span></button><div className="home-date"><CalendarDays size={16}/><time>{new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}</time></div></div>
    </header>

    <section className="overview-work-panel" aria-label="Work at a glance">
      <div className="overview-work-copy"><span className="home-pill"><Check size={13}/> WORKSPACE OVERVIEW</span><h2>Your work, at a glance</h2><p>Pick up where you left off, check what needs attention, and keep work moving.</p><Link className="home-primary" to="/workspace/my-tasks?view=all"><Plus size={16}/> Create or browse tasks</Link></div>
      <div className="overview-priority-preview"><header><b>Needs attention</b><Link to="/workspace/my-tasks?view=all&filter=today">Open My Tasks →</Link></header>{isLoading?<span className="overview-inline-loading">Loading tasks…</span>:urgentTasks.length?urgentTasks.map(task=><div className="overview-priority-row" key={task.id}><CircleAlert size={15}/><span>{task.title}</span><small>{task.priority==='URGENT'?'Urgent':'High'}</small></div>):<div className="overview-priority-clear"><Check size={15}/> No urgent or high priority tasks in recent work</div>}</div>
    </section>

    {isError && <div className="overview-error" role="alert"><div><b>Overview data could not be loaded.</b><span>Check your connection and try again.</span></div><button onClick={onRetry} disabled={isRefreshing}><RefreshCw size={14}/> Retry</button></div>}
    {tasksError && <div className="overview-notice" role="status"><span>Some task details could not be loaded. Editing task dependencies may be unavailable.</span><button onClick={onRetryTasks}>Retry task details</button></div>}

    {isLoading ? <section className="metric-grid" aria-label="Workspace metrics">{['Open tasks', 'Overdue', 'Completed', 'Unread updates'].map(label => <article className="metric-card metric-skeleton" key={label}><small>{label}</small><span className="skeleton-line" aria-label="Loading metric"/></article>)}</section> : data && <>
      <section className="metric-grid" aria-label="Workspace metrics">
        {([['Open tasks', data.counts.open_tasks], ['Overdue', data.counts.overdue_tasks], ['Completed', data.counts.completed_tasks], ['Unread updates', data.counts.unread_inbox]] as const).map(([label, count]) => <article className="metric-card" key={label}><small>{label}</small><b>{count.toLocaleString()}</b></article>)}
      </section>
      <section className="overview-progress" aria-label="Task completion progress"><div><b>Workspace task completion</b><span>{completion}%</span></div><progress value={completion} max="100" aria-label={`${completion}% of workspace tasks completed`}/><small>{data.counts.completed_tasks.toLocaleString()} of {totalTasks.toLocaleString()} open and completed tasks</small></section>
    </>}

    <div className="home-columns overview-panels">
      <section className="home-panel" aria-labelledby="overview-recent-heading">
        <header><h3 id="overview-recent-heading">Recent tasks</h3><Link to="/workspace/my-tasks">View all →</Link></header>
        <div className="overview-filters"><label className="overview-search"><Search size={14}/><input aria-label="Search recent tasks" placeholder="Search recent tasks" value={search} onChange={event => setSearch(event.target.value)}/></label><label><span className="sr-only">Filter recent tasks by status</span><select aria-label="Filter recent tasks by status" value={status} onChange={event => setStatus(event.target.value)}><option value="ALL">All statuses</option>{statusOptions.map(([code, name]) => <option key={code} value={code}>{name}</option>)}</select></label><label><span className="sr-only">Filter recent tasks by priority</span><select aria-label="Filter recent tasks by priority" value={priority} onChange={event => setPriority(event.target.value)}><option value="ALL">All priorities</option>{['URGENT', 'HIGH', 'NORMAL', 'LOW'].map(value => <option key={value} value={value}>{value[0] + value.slice(1).toLowerCase()}</option>)}</select></label></div>
        {isLoading ? <OverviewRowsLoading label="Loading recent tasks"/> : isError ? <OverviewPanelMessage title="Recent tasks are unavailable" text="Retry the Overview request to load your workspace tasks."/> : !data?.recent_tasks.length ? <OverviewPanelMessage title="No tasks yet" text="Create a task to start tracking work in this workspace." link="/workspace/my-tasks" linkLabel="Explore tasks"/> : !visibleTasks.length ? <OverviewPanelMessage title="No recent tasks match" text="Try a different search or filter." actionLabel="Clear filters" onAction={() => { setSearch(''); setStatus('ALL'); setPriority('ALL') }}/> : <div className="overview-task-list">{visibleTasks.map(task => <div className="overview-task-item" key={task.id}>{renderTask(task, data.task_statuses)}</div>)}</div>}
      </section>
      <section className="home-panel" aria-labelledby="overview-meetings-heading">
        <header><h3 id="overview-meetings-heading">Upcoming meetings</h3><Link to="/workspace/meetings">View calendar →</Link></header>
        {isLoading ? <OverviewRowsLoading label="Loading upcoming meetings"/> : isError ? <OverviewPanelMessage title="Upcoming meetings are unavailable" text="Retry the Overview request to load your workspace schedule."/> : !data?.upcoming_meetings.length ? <OverviewPanelMessage title="No upcoming meetings" text="Scheduled workspace events will appear here." link="/workspace/meetings" linkLabel="Open meetings"/> : <div className="overview-meeting-list">{data.upcoming_meetings.map(meeting => <article className="agenda-row" key={meeting.id}><CalendarDays size={16}/><span><b>{meeting.title}</b><time dateTime={meeting.starts_at}>{new Date(meeting.starts_at).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</time></span></article>)}</div>}
      </section>
    </div>
  </div>
}

function OverviewRowsLoading({ label }: { label: string }) {
  return <div className="overview-rows-loading" role="status" aria-label={label}><span/><span/><span/></div>
}

function OverviewPanelMessage({ title, text, link, linkLabel, actionLabel, onAction }: { title: string; text: string; link?: string; linkLabel?: string; actionLabel?: string; onAction?: () => void }) {
  return <div className="overview-panel-message"><b>{title}</b><p>{text}</p>{link && linkLabel && <Link to={link}>{linkLabel} →</Link>}{actionLabel && onAction && <button onClick={onAction}>{actionLabel}</button>}</div>
}
