import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CalendarDays, Clock3, Flag, Maximize2, Tag, UserRound, X } from 'lucide-react'
import type { Task } from '../../home/homeService'
import type { WorkspaceMember } from '../../workspaces/workspaceService'
import { TaskStatusPicker } from './TaskStatusPicker'

const priorityOptions = [
  { value: 'URGENT', label: 'Urgent', color: '#df3a43' },
  { value: 'HIGH', label: 'High', color: '#f2ae31' },
  { value: 'NORMAL', label: 'Normal', color: '#4f6fe2' },
  { value: 'LOW', label: 'Low', color: '#a4a9b1' },
] as const

export function AgendaTaskPopover({ task, members, x, y, onChange, onOpen, onClose }: {
  task: Task
  members: WorkspaceMember[]
  x: number
  y: number
  onChange: (task: Task) => void
  onOpen: (task: Task) => void
  onClose: () => void
}) {
  const [priorityOpen, setPriorityOpen] = useState(false)
  const [search, setSearch] = useState('')
  const assigned = members.filter(member => task.assignee_ids.includes(member.user_id))
  const options = task.available_statuses || []
  const top = Math.max(12, Math.min(y, window.innerHeight - 580))
  const left = Math.max(12, Math.min(x, window.innerWidth - 420))
  const latest = useRef(task)
  useEffect(() => { latest.current = task }, [task])
  const apply = (change: Partial<Task>) => { if (Object.entries(change).every(([key, value]) => latest.current[key as keyof Task] === value)) return; latest.current = { ...latest.current, ...change }; onChange(latest.current) }
  return createPortal(<>
    <div className="agenda-popover-dismiss" onClick={onClose}/>
    <section className="agenda-task-popover" role="dialog" aria-label={`Quick edit ${task.title}`} style={{ top, left }}>
      <header><span>◉ Task</span><span>{task.work_list ? 'List' : 'Personal List'}</span><button aria-label="Open full task" onClick={() => { onClose(); onOpen(task) }}><Maximize2 size={16}/></button><button aria-label="Close quick edit" onClick={onClose}><X size={17}/></button></header>
      <button className="agenda-popover-title" onClick={() => { onClose(); onOpen(task) }}>{task.title}</button>
      <div className="agenda-popover-dates"><label><CalendarDays size={15}/> Start <input type="date" aria-label="Quick task start" value={task.planned_start_date || task.planned_start_at?.slice(0,10) || ''} onInput={event => apply({ planned_start_date: event.currentTarget.value || null })} onChange={event => apply({ planned_start_date: event.target.value || null })}/></label><label>→ Due <input type="date" aria-label="Quick task due" value={task.due_at?.slice(0,10) || ''} onInput={event => apply({ due_at: event.currentTarget.value ? new Date(`${event.currentTarget.value}T12:00:00`).toISOString() : null })} onChange={event => apply({ due_at: event.target.value ? new Date(`${event.target.value}T12:00:00`).toISOString() : null })}/></label></div>
      <div className="agenda-popover-grid">
        <div className="agenda-popover-field"><span>Status</span>{options.length ? <TaskStatusPicker label="Quick task status" requiresAssignee={!task.assignee_ids?.length} value={task.status} options={options} blocked={Boolean(task.is_blocked || task.is_waiting_buffer)} onChange={value => apply({ status: value })}/> : <b>{task.status.replaceAll('_', ' ')}</b>}</div>
        <div className="agenda-popover-field"><span><UserRound size={15}/> Assignees</span><details className="agenda-popover-people"><summary>{assigned.length ? assigned.map(member => member.full_name || member.email).join(', ') : 'Add assignees'}</summary><div>{members.map(member => <label key={member.user_id}><input type="checkbox" checked={task.assignee_ids.includes(member.user_id)} onChange={() => apply({ assignee_ids: task.assignee_ids.includes(member.user_id) ? task.assignee_ids.filter(id => id !== member.user_id) : [...task.assignee_ids, member.user_id] })}/>{member.full_name || member.email}</label>)}</div></details></div>
        <div className="agenda-popover-field agenda-popover-priority"><span><Flag size={15}/> Priority</span><button aria-expanded={priorityOpen} onClick={() => { setPriorityOpen(value => !value); setSearch('') }}><i className={`priority-dot ${task.priority.toLowerCase()}`}/>{priorityOptions.find(option => option.value === task.priority)?.label}</button>{priorityOpen && <div className="agenda-priority-menu"><input autoFocus aria-label="Search priorities" placeholder="Search…" value={search} onChange={event => setSearch(event.target.value)} onKeyDown={event => { if (event.ctrlKey && /^[1-4]$/.test(event.key)) { event.preventDefault(); apply({ priority: priorityOptions[Number(event.key)-1].value }); setPriorityOpen(false) } }}/><small>Priority</small>{priorityOptions.filter(option => option.label.toLowerCase().includes(search.toLowerCase())).map(option => <button key={option.value} onClick={() => { apply({ priority: option.value }); setPriorityOpen(false) }}><Flag size={15} fill={option.color} color={option.color}/>{option.label}<kbd>Ctrl {priorityOptions.indexOf(option) + 1}</kbd></button>)}</div>}</div>
        <label className="agenda-popover-field"><span><Tag size={15}/> Tags</span><input aria-label="Quick task tags" defaultValue={(task.tags || []).join(', ')} placeholder="Add a tag" onBlur={event => { const tags = event.target.value.split(',').map(value => value.trim()).filter(Boolean); if (tags.join('|') !== (task.tags || []).join('|')) apply({ tags }) }}/></label>
        <label className="agenda-popover-field"><span><Clock3 size={15}/> Time estimate</span><input aria-label="Quick task estimate in minutes" type="number" min="0" defaultValue={task.time_estimate_minutes ?? ''} placeholder="Add time estimate" onBlur={event => { const value = event.target.value ? Math.max(0, Number(event.target.value)) : null; if (value !== task.time_estimate_minutes) apply({ time_estimate_minutes: value }) }}/></label>
        <div className="agenda-popover-field"><span>Progress</span><b>{task.progress_percent || 0}% complete</b></div>
      </div>
      <label className="agenda-popover-description"><span>Description</span><textarea aria-label="Quick task description" defaultValue={task.description || ''} placeholder="Add description" onBlur={event => { if (event.target.value !== task.description) apply({ description: event.target.value }) }}/></label>
      <footer><button onClick={() => { onClose(); onOpen(task) }}>Open task details</button></footer>
    </section>
  </>, document.querySelector('.workboard-app') || document.body)
}
