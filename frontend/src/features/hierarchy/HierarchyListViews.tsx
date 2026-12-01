import { useState } from 'react'
import type { Task, TaskStatusOption } from '../home/homeService'
import { TaskStatusPicker } from '../workspace-shell/pages/TaskStatusPicker'

export type ListView = 'List' | 'Board' | 'Calendar' | 'Gantt' | 'Table'
type Props = {
  view: Exclude<ListView, 'List'>
  tasks: Task[]
  statuses: TaskStatusOption[]
  onOpen: (task: Task) => void
  onUpdate: (task: Task) => void
  onEditStatuses?: () => void
}
const dateKey = (value: Date) => [value.getFullYear(), String(value.getMonth() + 1).padStart(2, '0'), String(value.getDate()).padStart(2, '0')].join('-')
const dateLabel = (value?: string | null) => value ? new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '—'

export default function HierarchyListViews({ view, tasks, statuses, onOpen, onUpdate, onEditStatuses }: Props) {
  const [month, setMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1))
  const roots = tasks.filter(task => !task.parent)
  if (view === 'Board') return <div className="hierarchy-list-board">{statuses.map(status => {
    const cards = roots.filter(task => task.status === status.code)
    return <section key={status.code}><header><i style={{ background: status.color }}/><b>{status.name}</b><span>{cards.length}</span></header>{cards.map(task => <article key={task.id}><button type="button" className="hierarchy-list-card-title" onClick={() => onOpen(task)}>{task.title}</button><div><span>{dateLabel(task.due_at)}</span><TaskStatusPicker label={`Status for ${task.title}`} value={task.status} options={statuses} blocked={Boolean(task.is_blocked || task.is_waiting_buffer)} onChange={code => onUpdate({ ...task, status: code })} onEditStatuses={onEditStatuses}/></div></article>)}</section>
  })}</div>
  if (view === 'Calendar') {
    const offset = new Date(month.getFullYear(), month.getMonth(), 1).getDay()
    const days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate()
    const cells = Array.from({ length: Math.ceil((offset + days) / 7) * 7 }, (_, index) => new Date(month.getFullYear(), month.getMonth(), index - offset + 1))
    return <div className="hierarchy-list-calendar"><header><button type="button" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}>‹</button><b>{month.toLocaleString(undefined, { month: 'long', year: 'numeric' })}</b><button type="button" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}>›</button><button type="button" onClick={() => setMonth(new Date(new Date().getFullYear(), new Date().getMonth(), 1))}>Today</button></header><div className="hierarchy-calendar-grid">{['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(day => <b key={day}>{day}</b>)}{cells.map(day => <div key={dateKey(day)} className={day.getMonth() === month.getMonth() ? '' : 'outside'}><time>{day.getDate()}</time>{roots.filter(task => task.due_at?.slice(0, 10) === dateKey(day)).map(task => <button type="button" key={task.id} onClick={() => onOpen(task)}>{task.title}</button>)}</div>)}</div><p>{roots.filter(task => !task.due_at).length} unscheduled tasks</p></div>
  }
  if (view === 'Gantt') {
    const today = new Date()
    today.setHours(0, 0, 0, 0)
    const days = Array.from({ length: 14 }, (_, index) => new Date(today.getTime() + index * 86400000))
    const dated = roots.filter(task => {
      const end = task.forecast_end_at || task.due_at
      const start = task.planned_start_at || task.planned_start_date || task.created_at || task.due_at
      return !!end && !!start && new Date(end).getTime() >= days[0].getTime() && new Date(start).getTime() < days[13].getTime() + 86400000
    })
    return <div className="hierarchy-list-gantt"><header><b>Next 14 days</b><span>{dated.length} scheduled tasks</span></header><div className="hierarchy-gantt-days"><span>Task</span>{days.map(day => <time key={dateKey(day)}>{day.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</time>)}</div>{dated.map(task => {
      const start = task.planned_start_at || task.planned_start_date || task.created_at || task.due_at!
      const end = task.forecast_end_at || task.due_at!
      const first = Math.max(0, Math.min(13, Math.floor((new Date(start).getTime() - days[0].getTime()) / 86400000)))
      const last = Math.max(first, Math.min(13, Math.floor((new Date(end).getTime() - days[0].getTime()) / 86400000)))
      return <div className="hierarchy-gantt-row" key={task.id}><button type="button" onClick={() => onOpen(task)}>{task.title}</button><div><i style={{ left: `${first / 14 * 100}%`, width: `${(last - first + 1) / 14 * 100}%` }}/></div></div>
    })}{!dated.length && <p>No scheduled tasks in this portfolio.</p>}</div>
  }
  return <div className="hierarchy-list-table"><div className="hierarchy-table-row header"><span>Name</span><span>Status</span><span>Assignee</span><span>Due date</span><span>Priority</span><span>Progress</span></div>{roots.map(task => <div className="hierarchy-table-row" key={task.id}><button type="button" onClick={() => onOpen(task)}>{task.title}</button><TaskStatusPicker label={`Status for ${task.title}`} value={task.status} options={statuses} blocked={Boolean(task.is_blocked || task.is_waiting_buffer)} onChange={code => onUpdate({ ...task, status: code })} onEditStatuses={onEditStatuses}/><span>{task.assignee_ids.length || '—'}</span><span>{dateLabel(task.due_at)}</span><span>{task.priority.toLowerCase()}</span><span>{task.progress_percent || 0}%</span></div>)}{!roots.length && <p>No tasks in this portfolio.</p>}</div>
}
