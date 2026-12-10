import { useMemo, useState, type CSSProperties } from 'react'
import type { Task, TaskStatusOption } from '../home/homeService'
import { visibleTaskProgress } from '../home/taskProgress'
import { TaskStatusPicker } from '../workspace-shell/pages/TaskStatusPicker'
import './HierarchyListViews.css'

export type ListView = 'List' | 'Board' | 'Calendar' | 'Gantt' | 'Table'
type MemberLabel = { user_id: string; full_name: string; email: string }
type Props = {
  view: Exclude<ListView, 'List'>
  tasks: Task[]
  statuses: TaskStatusOption[]
  members?: MemberLabel[]
  timeZone?: string
  onOpen: (task: Task) => void
  onStatusChange: (task: Task, status: string) => void
  onEditStatuses?: () => void
  readOnly?: boolean
}
type Row = { task: Task; depth: number }
type DateRange = { start: Date; end: Date }

const dayKey = (value: Date) => [value.getFullYear(), String(value.getMonth() + 1).padStart(2, '0'), String(value.getDate()).padStart(2, '0')].join('-')
const parseDay = (value: string) => { const [year, month, day] = value.slice(0, 10).split('-').map(Number); return new Date(year, month - 1, day) }
const dateKey = (value?: string | null, timeZone?: string) => {
  if (!value) return null
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value
  const parsed = new Date(value)
  if (!Number.isFinite(parsed.getTime())) return null
  try {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || undefined, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(parsed)
    const part = (type: string) => parts.find(item => item.type === type)?.value || ''
    return `${part('year')}-${part('month')}-${part('day')}`
  } catch { return dayKey(parsed) }
}
const dateLabel = (value?: string | null, timeZone?: string) => {
  const key = dateKey(value, timeZone)
  return key ? parseDay(key).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '—'
}
const flatten = (tasks: Task[], depth = 0): Row[] => tasks.flatMap(task => [{ task, depth }, ...flatten(task.subtasks || [], depth + 1)])
const visibleTree = (tasks: Task[], collapsed: Set<string>, depth = 0): Row[] => tasks.flatMap(task => [
  { task, depth },
  ...(!collapsed.has(task.id) ? visibleTree(task.subtasks || [], collapsed, depth + 1) : []),
])
const ownRange = (task: Task, timeZone?: string): DateRange | null => {
  const startValue = task.planned_start_at || task.planned_start_date || task.forecast_start_at
  const endValue = task.forecast_end_at || task.due_at
  if (!startValue && !endValue) return null
  const startKey = dateKey(startValue || endValue, timeZone || task.workspace_time_zone)
  const endKey = dateKey(endValue || startValue, timeZone || task.workspace_time_zone)
  if (!startKey || !endKey) return null
  return { start: parseDay(startKey), end: parseDay(endKey) }
}
const taskRange = (task: Task, timeZone?: string, seen = new Set<string>()): DateRange | null => {
  if (seen.has(task.id)) return null
  const nextSeen = new Set(seen); nextSeen.add(task.id)
  const ranges = [ownRange(task, timeZone), ...(task.subtasks || []).map(child => taskRange(child, timeZone, nextSeen))]
    .filter((range): range is DateRange => Boolean(range))
  if (!ranges.length) return null
  return { start: new Date(Math.min(...ranges.map(range => range.start.getTime()))), end: new Date(Math.max(...ranges.map(range => range.end.getTime()))) }
}
const taskColor = (task: Task, statuses: TaskStatusOption[]) => statuses.find(status => status.code === task.status)?.color || (task.completed_at ? '#2aaa7b' : '#6855df')

export default function HierarchyListViews({ view, tasks, statuses, members = [], timeZone, onOpen, onStatusChange, onEditStatuses, readOnly = false }: Props) {
  const [month, setMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1))
  const [ganttAnchor, setGanttAnchor] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate()))
  const [ganttScale, setGanttScale] = useState<'DAY' | 'WEEK' | 'MONTH'>('WEEK')
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
  const rows = useMemo(() => flatten(tasks), [tasks])
  const memberNames = useMemo(() => new Map(members.map(member => [member.user_id, member.full_name || member.email])), [members])
  if (view === 'Board') return <div className="hierarchy-list-board">{statuses.map(status => {
    const cards = tasks.filter(task => task.status === status.code)
    return <section key={status.code}><header><i style={{ background: status.color }}/><b>{status.name}</b><span>{cards.length}</span></header>{cards.map(task => <article key={task.id}><button type="button" className="hierarchy-list-card-title" onClick={() => onOpen(task)}>{task.title}</button><div><span>{dateLabel(task.due_at, timeZone)}</span><TaskStatusPicker floating disabled={readOnly} requiresAssignee={!task.assignee_ids.length} label={`Status for ${task.title}`} value={task.status} options={task.available_statuses?.length ? task.available_statuses : statuses} blocked={Boolean(task.is_blocked || task.is_waiting_buffer)} onChange={code => onStatusChange(task, code)} onEditStatuses={onEditStatuses}/></div>{task.subtasks?.length ? <small className="hierarchy-board-subtask-count">{task.subtasks.length} subtasks</small> : null}</article>)}</section>
  })}</div>

  if (view === 'Calendar') {
    const first = new Date(month.getFullYear(), month.getMonth(), 1)
    const offset = (first.getDay() + 6) % 7
    const cells = Array.from({ length: 42 }, (_, index) => new Date(month.getFullYear(), month.getMonth(), index - offset + 1))
    const events = rows.map(({ task }) => ({
      task,
      start: dateKey(task.planned_start_at || task.planned_start_date || task.forecast_start_at || task.due_at, timeZone || task.workspace_time_zone),
      end: dateKey(task.forecast_end_at || task.due_at || task.completed_at, timeZone || task.workspace_time_zone),
      completed: dateKey(task.completed_at, timeZone || task.workspace_time_zone),
    }))
    const unscheduled = events.filter(event => !event.start && !event.end && !event.completed)
    return <div className="hierarchy-list-calendar"><header><button type="button" aria-label="Previous month" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}>‹</button><b>{month.toLocaleString(undefined, { month: 'long', year: 'numeric' })}</b><button type="button" aria-label="Next month" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}>›</button><button type="button" onClick={() => setMonth(new Date(new Date().getFullYear(), new Date().getMonth(), 1))}>Today</button></header><div className="hierarchy-calendar-grid">{['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(day => <b key={day}>{day}</b>)}{cells.map(day => {
      const key = dayKey(day)
      const items = events.filter(event => Boolean((event.start && key >= event.start && key <= (event.end || event.start)) || event.completed === key))
      return <div key={key} className={`${day.getMonth() === month.getMonth() ? '' : 'outside'} ${key === dayKey(new Date()) ? 'is-today' : ''}`}><time>{day.getDate()}</time>{items.slice(0, 4).map(({ task, completed }) => <button type="button" key={task.id} style={{ '--task-color': taskColor(task, statuses) } as CSSProperties} title={`${task.title}${completed === key ? ' · Completed' : ''}`} onClick={() => onOpen(task)}><span>{completed === key ? '✓ ' : ''}{task.title}</span></button>)}{items.length > 4 && <small className="hierarchy-more-events">+{items.length - 4} more</small>}</div>
    })}</div>{unscheduled.length > 0 && <section className="hierarchy-unscheduled"><b>Unscheduled <span>{unscheduled.length}</span></b><div>{unscheduled.map(({ task }) => <button type="button" key={task.id} onClick={() => onOpen(task)}>{task.title}</button>)}</div></section>}</div>
  }

  if (view === 'Gantt') {
    const start = new Date(ganttAnchor)
    if (ganttScale === 'WEEK') start.setDate(start.getDate() - ((start.getDay() + 6) % 7))
    if (ganttScale === 'MONTH') start.setDate(1)
    const count = 12
    const stepDays = ganttScale === 'DAY' ? 1 : 7
    const end = ganttScale === 'MONTH' ? new Date(start.getFullYear(), start.getMonth() + count, 1) : new Date(start.getFullYear(), start.getMonth(), start.getDate() + count * stepDays)
    const ranges = new Map(rows.map(({ task }) => [task.id, taskRange(task, timeZone)]))
    const dated = rows.filter(({ task }) => ranges.get(task.id))
    const undated = rows.filter(({ task }) => !ranges.get(task.id))
    const totalMs = end.getTime() - start.getTime()
    const percent = (date: Date) => Math.max(0, Math.min(100, (date.getTime() - start.getTime()) / totalMs * 100))
    const ticks = Array.from({ length: count }, (_, index) => ganttScale === 'MONTH' ? new Date(start.getFullYear(), start.getMonth() + index, 1) : new Date(start.getFullYear(), start.getMonth(), start.getDate() + index * stepDays))
    const rowPosition = new Map(dated.map(({ task }, index) => [task.id, index]))
    const links = dated.flatMap(({ task }) => (task.dependency_edges || []).flatMap(edge => {
      const fromRow = rowPosition.get(edge.predecessor_id), toRow = rowPosition.get(task.id)
      const from = ranges.get(edge.predecessor_id), to = ranges.get(task.id)
      if (fromRow === undefined || toRow === undefined || !from || !to) return []
      const x1 = percent(from.end) * 10, x2 = percent(to.start) * 10, y1 = fromRow * 42 + 21, y2 = toRow * 42 + 21
      return [`M ${x1} ${y1} H ${(x1 + x2) / 2} V ${y2} H ${x2}`]
    }))
    const step = (amount: number) => setGanttAnchor(current => ganttScale === 'MONTH' ? new Date(current.getFullYear(), current.getMonth() + amount * count, 1) : new Date(current.getFullYear(), current.getMonth(), current.getDate() + amount * count * stepDays))
    return <div className="hierarchy-list-gantt"><header><button type="button" aria-label="Previous Gantt range" onClick={() => step(-1)}>‹</button><b>{start.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} – {new Date(end.getTime() - 86400000).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}</b><button type="button" aria-label="Next Gantt range" onClick={() => step(1)}>›</button><button type="button" onClick={() => setGanttAnchor(new Date())}>Today</button><label>Scale<select aria-label="Gantt scale" value={ganttScale} onChange={event => setGanttScale(event.target.value as typeof ganttScale)}><option value="DAY">Days</option><option value="WEEK">Weeks</option><option value="MONTH">Months</option></select></label><button type="button" onClick={() => { const dates = dated.flatMap(({ task }) => { const range = ranges.get(task.id); return range ? [range.start] : [] }); if (dates.length) setGanttAnchor(new Date(Math.min(...dates.map(date => date.getTime())))) }}>Auto fit</button><span>{dated.length} scheduled tasks</span></header><div className="hierarchy-gantt-scroll"><div className="hierarchy-gantt-days" style={{ '--gantt-units': count } as CSSProperties}><b>Task</b>{ticks.map((day, index) => <time key={index}>{ganttScale === 'MONTH' ? day.toLocaleDateString(undefined, { month: 'short' }) : ganttScale === 'WEEK' ? `W${index + 1} · ${day.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}` : day.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</time>)}</div><div className="hierarchy-gantt-rows">{dated.map(({ task, depth }) => { const range = ranges.get(task.id)!; const left = percent(range.start), right = Math.max(left + 1, percent(new Date(range.end.getTime() + 86400000))); return <div className="hierarchy-gantt-row" key={task.id}><button type="button" style={{ paddingInlineStart: `${depth * 15 + 12}px` }} onClick={() => onOpen(task)} title={task.title}>{task.title}</button><div><i style={{ left: `${left}%`, width: `${Math.max(.8, Math.min(100, right) - left)}%`, background: taskColor(task, statuses) }}/></div></div>})}{!dated.length && <p>No scheduled tasks in this portfolio.</p>}<svg className="hierarchy-gantt-dependencies" viewBox={`0 0 1000 ${Math.max(1, dated.length) * 42}`} preserveAspectRatio="none" aria-hidden="true">{links.map((path, index) => <path key={index} d={path}/>)}</svg></div></div>{undated.length > 0 && <section className="hierarchy-unscheduled"><b>Unscheduled <span>{undated.length}</span></b><div>{undated.slice(0, 18).map(({ task }) => <button type="button" key={task.id} onClick={() => onOpen(task)}>{task.title}</button>)}</div></section>}</div>
  }

  const tableRows = visibleTree(tasks, collapsed)
  return <div className="hierarchy-list-table hierarchy-table-scroll"><div className="hierarchy-table-row header"><span>Task</span><span>Status</span><span>Assignee</span><span>Target date</span><span>Priority</span><span>Progress</span><span>Last updated</span></div>{tableRows.map(({ task, depth }) => {
    const hasChildren = Boolean(task.subtasks?.length)
    const isCollapsed = collapsed.has(task.id)
    const assignees = task.assignee_details?.map(person => person.name) || task.assignee_ids.map(id => memberNames.get(id)).filter(Boolean)
    return <div className={`hierarchy-table-row ${depth ? 'is-subtask' : ''}`} key={task.id}><div className="hierarchy-task-cell" style={{ paddingInlineStart: `${depth * 18}px` }}><button type="button" className="hierarchy-expand-task" aria-label={`${isCollapsed ? 'Show' : 'Hide'} subtasks for ${task.title}`} aria-expanded={!isCollapsed} disabled={!hasChildren} onClick={() => setCollapsed(current => { const next = new Set(current); isCollapsed ? next.delete(task.id) : next.add(task.id); return next })}>{hasChildren ? `${isCollapsed ? '›' : '⌄'} ${task.subtasks?.length}` : ''}</button><button type="button" className="hierarchy-task-title" onClick={() => onOpen(task)}>{task.title}</button></div><TaskStatusPicker floating disabled={readOnly} requiresAssignee={!task.assignee_ids.length} label={`Status for ${task.title}`} value={task.status} options={task.available_statuses?.length ? task.available_statuses : statuses} blocked={Boolean(task.is_blocked || task.is_waiting_buffer)} onChange={code => onStatusChange(task, code)} onEditStatuses={onEditStatuses}/><span className="hierarchy-assignees">{assignees.length ? assignees.join(', ') : 'Unassigned'}</span><span>{task.completed_at ? `Completed ${dateLabel(task.completed_at, timeZone)}` : dateLabel(task.due_at, timeZone)}</span><span className={`hierarchy-priority priority-${task.priority.toLowerCase()}`}>{task.priority}</span><span className="hierarchy-progress-cell"><progress max={100} value={visibleTaskProgress(task)}/>{visibleTaskProgress(task)}%</span><span>{dateLabel(task.updated_at, timeZone)}</span></div>
  })}{!tableRows.length && <p>No tasks in this portfolio.</p>}</div>
}
