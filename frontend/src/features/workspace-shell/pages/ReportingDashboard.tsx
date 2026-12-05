import { useMemo, useState, type CSSProperties } from 'react'
import { useNavigate } from 'react-router-dom'
import { Activity, AlertTriangle, CalendarDays, CheckCircle2, ChevronDown, Clock3, Download, Gauge, ListTodo, RefreshCw, Search, Settings2, Users } from 'lucide-react'
import { type Task, type TaskStatusOption } from '../../home/homeService'
import type { WorkspaceMember } from '../../workspaces/workspaceService'
import { statusCategoryColor, taskStatusColor } from '../../home/taskStatusColors'
import './ReportingDashboard.css'

type Priority = Task['priority']
type Palette = Record<Priority, string>
type Props = {
  workspaceId: string
  workspaceName: string
  userId: string
  tasks: Task[]
  members: WorkspaceMember[]
  priorityColors: Partial<Record<Priority, string>>
  loading: boolean
  error: boolean
  onRetry: () => void
  onOpenTask: (task: Task) => void
}

const priorities: { code: Priority; label: string }[] = [
  { code: 'URGENT', label: 'Urgent' }, { code: 'HIGH', label: 'High' }, { code: 'NORMAL', label: 'Normal' }, { code: 'LOW', label: 'Low' },
]
const defaultPalette: Palette = { URGENT: '#df4357', HIGH: '#ed9b36', NORMAL: '#5f79df', LOW: '#8992a3' }
const statusFallback = '#8b93a3'

function flattenTasks(tasks: Task[]): Task[] {
  const seen = new Set<string>()
  const result: Task[] = []
  const visit = (rows: Task[]) => rows.forEach(task => {
    if (seen.has(task.id)) return
    seen.add(task.id)
    result.push(task)
    visit(task.subtasks || [])
  })
  visit(tasks)
  return result
}

function statusFor(task: Task): TaskStatusOption | undefined {
  return task.available_statuses?.find(status => status.code === task.status)
}

function stateFor(task: Task): 'DONE' | 'STUCK' | 'ACTIVE' | 'OPEN' {
  const status = statusFor(task)
  const label = `${task.status} ${status?.name || ''}`.toLowerCase()
  if (task.completed_at || status?.category === 'DONE' || status?.category === 'CLOSED' || /done|complete|closed/.test(label)) return 'DONE'
  if (task.is_blocked || task.is_waiting_buffer || /stuck|blocked|waiting/.test(label)) return 'STUCK'
  if (status?.category === 'ACTIVE' || /progress|working|active/.test(label)) return 'ACTIVE'
  return 'OPEN'
}

function csvCell(value: string | number): string {
  return `"${String(value).replaceAll('"', '""')}"`
}

export default function ReportingDashboard({ workspaceName, tasks, members, priorityColors, loading, error, onRetry, onOpenTask }: Props) {
  const navigate = useNavigate()
  const palette: Palette = { ...defaultPalette, ...priorityColors }
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('ALL')
  const [priorityFilter, setPriorityFilter] = useState('ALL')
  const [dateRange, setDateRange] = useState('ALL')

  const allTasks = useMemo(() => flattenTasks(tasks), [tasks])
  const statusOptions = useMemo(() => {
    const options = new Map<string, TaskStatusOption>()
    for (const task of allTasks) for (const option of task.available_statuses || []) options.set(option.code, option)
    for (const task of allTasks) if (!options.has(task.status)) options.set(task.status, { code: task.status, name: task.status.replaceAll('_', ' '), category: 'ACTIVE', color: statusFallback, position: options.size })
    return [...options.values()].sort((a, b) => a.position - b.position)
  }, [allTasks])
  const states = useMemo(() => allTasks.map(task => ({ task, state: stateFor(task) })), [allTasks])
  const counts = useMemo(() => ({
    total: allTasks.length,
    active: states.filter(row => row.state === 'ACTIVE').length,
    stuck: states.filter(row => row.state === 'STUCK').length,
    done: states.filter(row => row.state === 'DONE').length,
    overdue: allTasks.filter(task => task.due_at && new Date(task.due_at).getTime() < Date.now() && stateFor(task) !== 'DONE').length,
  }), [allTasks, states])
  const statusRows = useMemo(() => {
    const grouped = new Map<string, { code: string; name: string; color: string; count: number }>()
    for (const task of allTasks) {
      const blocked = stateFor(task) === 'STUCK'
      const status = statusFor(task)
      const code = blocked ? '__BLOCKED__' : task.status
      const row = grouped.get(code) || {
        code,
        name: blocked ? 'Blocked' : status?.name || task.status.replaceAll('_', ' '),
        color: blocked ? statusCategoryColor('BLOCKED', 'Blocked') : statusCategoryColor(status?.category, status?.name || task.status),
        count: 0,
      }
      row.count += 1
      grouped.set(code, row)
    }
    return [...grouped.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
  }, [allTasks])
  const priorityRows = useMemo(() => priorities.map(priority => ({
    ...priority,
    count: allTasks.filter(task => task.priority === priority.code && stateFor(task) !== 'DONE').length,
  })), [allTasks])
  const ownerRows = useMemo(() => {
    const countsByOwner = new Map<string, { id: string; name: string; count: number }>()
    for (const task of allTasks) {
      const assignees = task.assignee_details?.length ? task.assignee_details : []
      if (!assignees.length) {
        const row = countsByOwner.get('unassigned') || { id: 'unassigned', name: 'Unassigned', count: 0 }
        row.count += 1
        countsByOwner.set(row.id, row)
      }
      for (const person of assignees) {
        const row = countsByOwner.get(person.id) || { id: person.id, name: person.name, count: 0 }
        row.count += 1
        countsByOwner.set(row.id, row)
      }
    }
    return [...countsByOwner.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, 6)
  }, [allTasks])
  const visibleTasks = useMemo(() => {
    const term = search.trim().toLowerCase()
    const now = new Date()
    const limit = new Date(now)
    if (dateRange !== 'ALL' && dateRange !== 'OVERDUE') limit.setDate(limit.getDate() + Number(dateRange))
    return allTasks.filter(task => {
      if (term && !task.title.toLowerCase().includes(term)) return false
      if (statusFilter !== 'ALL' && task.status !== statusFilter) return false
      if (priorityFilter !== 'ALL' && task.priority !== priorityFilter) return false
      if (dateRange === 'OVERDUE') return Boolean(task.due_at && new Date(task.due_at).getTime() < now.getTime() && stateFor(task) !== 'DONE')
      if (dateRange !== 'ALL') return Boolean(task.due_at && new Date(task.due_at).getTime() <= limit.getTime() && new Date(task.due_at).getTime() >= new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime())
      return true
    }).sort((a, b) => priorities.findIndex(priority => priority.code === a.priority) - priorities.findIndex(priority => priority.code === b.priority) || a.title.localeCompare(b.title))
  }, [allTasks, dateRange, priorityFilter, search, statusFilter])
  const maxStatus = Math.max(1, ...statusRows.map(row => row.count))
  const maxPriority = Math.max(1, ...priorityRows.map(row => row.count))
  const maxOwner = Math.max(1, ...ownerRows.map(row => row.count))

  const exportCsv = () => {
    const lines = [
      ['Task', 'Status', 'Priority', 'Assignee', 'Due date'].map(csvCell).join(','),
      ...visibleTasks.map(task => [task.title, statusFor(task)?.name || task.status, task.priority, task.assignee_details?.map(person => person.name).join('; ') || 'Unassigned', task.due_at ? new Date(task.due_at).toLocaleDateString() : ''].map(csvCell).join(',')),
    ]
    const url = URL.createObjectURL(new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `${workspaceName.replace(/[^a-z0-9-_]+/gi, '-').toLowerCase()}-task-report.csv`
    link.click()
    URL.revokeObjectURL(url)
  }

  return <main className="reporting-dashboard" aria-busy={loading}>
    <header className="reporting-header">
      <div><span className="reporting-eyebrow">WORKSPACE ANALYTICS · {workspaceName.toUpperCase()}</span><h1>Dashboard &amp; reporting</h1><p>Track delivery, workload, and priority across your tasks.</p></div>
      <div className="reporting-header-actions"><button type="button" onClick={exportCsv} disabled={!visibleTasks.length}><Download size={15}/> Export</button><button type="button" aria-label="Priority color settings" title="Priority color settings" onClick={() => navigate('/workspace/settings?section=priorities')}><Settings2 size={16}/></button></div>
    </header>

    <section className="reporting-toolbar" aria-label="Dashboard filters">
      <label className="reporting-search"><Search size={15}/><input aria-label="Search dashboard tasks" placeholder="Search tasks" value={search} onChange={event => setSearch(event.target.value)}/></label>
      <label>Status<select aria-label="Filter dashboard by status" value={statusFilter} onChange={event => setStatusFilter(event.target.value)}><option value="ALL">All statuses</option>{statusOptions.map(status => <option key={status.code} value={status.code}>{status.name}</option>)}</select></label>
      <label>Priority<select aria-label="Filter dashboard by priority" value={priorityFilter} onChange={event => setPriorityFilter(event.target.value)}><option value="ALL">All priorities</option>{priorities.map(priority => <option key={priority.code} value={priority.code}>{priority.label}</option>)}</select></label>
      <label>Due date<select aria-label="Filter dashboard by due date" value={dateRange} onChange={event => setDateRange(event.target.value)}><option value="ALL">Any date</option><option value="7">Next 7 days</option><option value="30">Next 30 days</option><option value="OVERDUE">Overdue</option></select></label>
      <span className="reporting-result-count">{visibleTasks.length} of {allTasks.length} tasks</span>
    </section>

    {error&&<div className="reporting-error" role="alert"><div><b>Dashboard data could not be loaded.</b><span>Refresh the workspace tasks and try again.</span></div><button type="button" onClick={onRetry}><RefreshCw size={14}/> Retry</button></div>}

    <section className="reporting-metrics" aria-label="Task summary">
      <article className="reporting-metric metric-total"><span><ListTodo size={17}/></span><div><small>All tasks</small><b>{loading ? '—' : counts.total}</b><em>Across this workspace</em></div><i>{counts.total ? Math.round(counts.done / counts.total * 100) : 0}% complete</i></article>
      <article className="reporting-metric metric-active"><span><Activity size={17}/></span><div><small>In progress</small><b>{loading ? '—' : counts.active}</b><em>Currently moving</em></div></article>
      <article className="reporting-metric metric-stuck"><span><AlertTriangle size={17}/></span><div><small>Stuck</small><b>{loading ? '—' : counts.stuck}</b><em>{counts.overdue} overdue</em></div></article>
      <article className="reporting-metric metric-done"><span><CheckCircle2 size={17}/></span><div><small>Done</small><b>{loading ? '—' : counts.done}</b><em>Completed tasks</em></div></article>
    </section>

    {loading ? <div className="reporting-loading" role="status"><span className="reporting-spinner"/>Loading workspace report…</div> : !allTasks.length ? <section className="reporting-empty"><span><Gauge size={24}/></span><h2>No task data yet</h2><p>Create tasks in this workspace and their status, owners, and priority will appear here.</p></section> : <>
      <section className="reporting-chart-grid" aria-label="Task charts">
        <article className="reporting-card reporting-chart-card"><header><div><span className="reporting-card-icon"><Activity size={16}/></span><div><h2>Tasks by status</h2><p>Current workflow distribution</p></div></div><span className="reporting-card-total">{allTasks.length}</span></header><div className="reporting-bar-list">{statusRows.map(row => <div className="reporting-bar-row" key={row.code}><div><i style={{ backgroundColor: row.color }}/><span>{row.name}</span><b>{row.count}</b></div><span className="reporting-track"><i style={{ width: `${row.count / maxStatus * 100}%`, backgroundColor: row.color }}/></span></div>)}{!statusRows.length&&<p className="reporting-muted">No status data available.</p>}</div></article>
        <article className="reporting-card reporting-chart-card"><header><div><span className="reporting-card-icon priority-icon"><Gauge size={16}/></span><div><h2>Open tasks by priority</h2><p>Priority colors also mark tasks in the table</p></div></div><span className="reporting-card-total">{allTasks.filter(task => stateFor(task) !== 'DONE').length}</span></header><div className="reporting-bar-list">{priorityRows.map(row => <div className="reporting-bar-row" key={row.code}><div><i style={{ backgroundColor: palette[row.code] }}/><span>{row.label}</span><b>{row.count}</b></div><span className="reporting-track"><i style={{ width: `${row.count / maxPriority * 100}%`, backgroundColor: palette[row.code] }}/></span></div>)}</div></article>
        <article className="reporting-card reporting-chart-card reporting-owner-card"><header><div><span className="reporting-card-icon owner-icon"><Users size={16}/></span><div><h2>Tasks by owner</h2><p>Assignment distribution</p></div></div><span className="reporting-card-total">{members.filter(member => member.state === 'ACTIVE').length} members</span></header><div className="reporting-bar-list">{ownerRows.map((row, index) => <div className="reporting-bar-row" key={row.id}><div><i className={`reporting-owner-dot owner-${index%5}`}/><span>{row.name}</span><b>{row.count}</b></div><span className="reporting-track"><i className={`reporting-owner-bar owner-${index%5}`} style={{ width: `${row.count / maxOwner * 100}%` }}/></span></div>)}{!ownerRows.length&&<p className="reporting-muted">Assign tasks to see ownership workload.</p>}</div></article>
        <article className="reporting-card reporting-due-card"><header><div><span className="reporting-card-icon due-icon"><CalendarDays size={16}/></span><div><h2>Due date outlook</h2><p>Upcoming and overdue work</p></div></div><span className="reporting-card-total">{counts.overdue} overdue</span></header><div className="reporting-due-summary"><div><b>{allTasks.filter(task => task.due_at && new Date(task.due_at).getTime() >= Date.now() && new Date(task.due_at).getTime() <= Date.now() + 7 * 86400000 && stateFor(task) !== 'DONE').length}</b><span>Due in 7 days</span></div><div><b>{allTasks.filter(task => !task.due_at && stateFor(task) !== 'DONE').length}</b><span>Unscheduled open</span></div></div><button type="button" className="reporting-due-link" onClick={() => setDateRange('OVERDUE')}><Clock3 size={14}/> Review overdue tasks <ChevronDown size={14}/></button></article>
      </section>

      <section className="reporting-card reporting-task-list" aria-label="Dashboard task list"><header><div><span className="reporting-card-icon list-icon"><ListTodo size={16}/></span><div><h2>Task details</h2><p>Open a task to review its full details and activity.</p></div></div><span className="reporting-card-total">Showing {visibleTasks.length}</span></header><div className="reporting-table-scroll"><table><thead><tr><th>Task</th><th>Status</th><th>Owner</th><th>Due date</th><th>Priority</th></tr></thead><tbody>{visibleTasks.slice(0, 100).map(task => <tr key={task.id} style={{ '--priority-color': palette[task.priority] } as CSSProperties}><td><button type="button" className="reporting-task-title" onClick={() => onOpenTask(task)}>{task.title}</button>{task.parent&&<small>Subtask</small>}</td><td><span className="reporting-status-chip"><i style={{ backgroundColor: taskStatusColor(task) }}/>{statusFor(task)?.name || task.status.replaceAll('_', ' ')}</span></td><td>{task.assignee_details?.map(person => person.name).join(', ') || 'Unassigned'}</td><td>{task.due_at ? new Date(task.due_at).toLocaleDateString() : '—'}</td><td><span className="reporting-priority-chip" style={{ color: palette[task.priority], backgroundColor: `${palette[task.priority]}18` }}><i style={{ backgroundColor: palette[task.priority] }}/>{task.priority[0] + task.priority.slice(1).toLowerCase()}</span></td></tr>)}</tbody></table>{!visibleTasks.length&&<p className="reporting-no-results">No tasks match these filters.</p>}</div>{visibleTasks.length>100&&<footer>Showing the first 100 matching tasks. Refine the filters to narrow the report.</footer>}</section>
    </>}

  </main>
}
