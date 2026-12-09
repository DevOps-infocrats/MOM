import { useState } from 'react'
import { CalendarDays, ChevronDown, MessageCircle, Plus, UserRound } from 'lucide-react'
import type { Task, TaskStatusOption } from '../../home/homeService'
import type { WorkspaceMember } from '../../workspaces/workspaceService'
import { TaskStatusPicker } from './TaskStatusPicker'

type Props = {
  tasks: Task[]
  statuses: TaskStatusOption[]
  members: WorkspaceMember[]
  onOpen: (task: Task) => void
  onUpdate: (task: Task) => void
  onStatusChange?: (task: Task, status: string) => void
  onAssign?: (task: Task) => void
  onAddSubtask: (task: Task) => void
  onComment: (task: Task) => void
  onEditStatuses?: () => void
  readOnly?: boolean
  rootsOnly?: boolean
  expandMatches?: boolean
}

const categoryOrder = { NOT_STARTED: 0, ACTIVE: 1, DONE: 2, CLOSED: 3 }

export function TaskGroupedList({ tasks, statuses, members, onOpen, onUpdate, onStatusChange, onAssign, onAddSubtask, onComment, onEditStatuses, readOnly = false, rootsOnly = false, expandMatches = false }: Props) {
  const [collapsed, setCollapsed] = useState<string[]>([])
  const [expandedTasks, setExpandedTasks] = useState<string[]>([])
  const rootTasks = rootsOnly ? tasks : tasks.filter(task => !task.parent)
  const byCode = new Map(statuses.map(status => [status.code, status]))
  for (const task of rootTasks) {
    if (!byCode.has(task.status)) byCode.set(task.status, task.available_statuses?.find(status => status.code === task.status) || { code: task.status, name: task.status.replaceAll('_', ' '), color: '#87909e', category: 'ACTIVE', position: 99 })
  }
  const groups = [...byCode.values()]
    .sort((a, b) => categoryOrder[a.category] - categoryOrder[b.category] || a.position - b.position || a.name.localeCompare(b.name))
    .map(status => ({ status, items: rootTasks.filter(task => task.status === status.code) }))
    .filter(group => group.items.length)

  const row = (task: Task, nested = false) => {
    const subtaskOpen = expandMatches !== expandedTasks.includes(task.id)
    const assigned = members.filter(member => task.assignee_ids.includes(member.user_id))
    const options = task.available_statuses?.length ? task.available_statuses : statuses
    return <div key={task.id} className={nested ? 'task-list-nested' : undefined}>
      <div className="task-list-grid-row">
        <div className="task-list-name">
          {task.subtasks?.length ? <button type="button" className="task-list-expand" aria-label={`${subtaskOpen ? 'Hide' : 'Show'} subtasks for ${task.title}`} aria-expanded={subtaskOpen} onClick={() => setExpandedTasks(current => current.includes(task.id) ? current.filter(id => id !== task.id) : [...current, task.id])}><ChevronDown size={16}/></button> : <span className="task-list-expand-spacer"/>}
          <button type="button" className="task-list-open" onClick={() => onOpen(task)}>{task.title}</button>
          {!!task.subtasks?.length && <small>{task.subtasks.length}</small>}
          {task.is_blocked && <span className="task-list-blocked">Blocked</span>}
          {task.is_waiting_buffer && <span className="task-list-blocked">Buffer</span>}
        </div>
        <div className="task-list-assignees" title={assigned.map(member => member.full_name || member.email).join(', ') || 'Unassigned'}>{assigned.length ? assigned.slice(0, 3).map(member => <span key={member.user_id} className="task-list-avatar">{(member.full_name || member.email).split(/\s+/).map(part => part[0]).slice(0, 2).join('').toUpperCase()}</span>) : !readOnly && onAssign && !task.assignee_ids.length ? <button type="button" className="task-list-assign-first" aria-label={`Assign a person to ${task.title} before changing status`} onClick={() => onAssign(task)}><UserRound size={14}/> Assign first</button> : <UserRound size={16}/>} {assigned.length > 3 && <small>+{assigned.length - 3}</small>}</div>
        <label className="task-list-date"><CalendarDays size={15}/><input aria-label={`Due date for ${task.title}`} type="date" disabled={readOnly} value={task.due_at?.slice(0, 10) || ''} onInput={event => onUpdate({ ...task, due_at: event.currentTarget.value ? new Date(`${event.currentTarget.value}T12:00:00`).toISOString() : null })}/></label>
        <select className={`task-list-priority ${task.priority.toLowerCase()}`} aria-label={`Priority for ${task.title}`} disabled={readOnly} value={task.priority} onChange={event => onUpdate({ ...task, priority: event.target.value as Task['priority'] })}><option value="URGENT">Urgent</option><option value="HIGH">High</option><option value="NORMAL">Normal</option><option value="LOW">Low</option></select>
        <TaskStatusPicker floating={Boolean(onStatusChange)} disabled={readOnly} requiresAssignee={!task.assignee_ids?.length} label={`Status for ${task.title}`} value={task.status} options={options} blocked={Boolean(task.is_blocked || task.is_waiting_buffer)} onChange={value => onStatusChange ? onStatusChange(task, value) : onUpdate({ ...task, status: value })} onEditStatuses={onEditStatuses}/>
        <div className="task-list-actions"><button type="button" aria-label={`Comment on ${task.title}`} onClick={() => onComment(task)}><MessageCircle size={16}/></button><button type="button" aria-label={`Add subtask to ${task.title}`} disabled={readOnly} onClick={() => onAddSubtask(task)}><Plus size={16}/></button></div>
      </div>
      {subtaskOpen && task.subtasks?.map(child => row(child, true))}
    </div>
  }

  return <div className="task-grouped-list">{groups.map(({ status, items }) => {
    const hidden = collapsed.includes(status.code)
    return <section className="task-list-group" key={status.code}>
      <div className="task-list-group-heading"><button type="button" aria-label={`${hidden ? 'Expand' : 'Collapse'} ${status.name} group`} aria-expanded={!hidden} onClick={() => setCollapsed(current => hidden ? current.filter(code => code !== status.code) : [...current, status.code])}><ChevronDown size={16}/></button><span className="task-list-group-pill" style={{ backgroundColor: status.color }}>{status.name}</span><span className="task-list-count">{items.length}</span></div>
      {!hidden && <><div className="task-list-grid-header"><span>Name</span><span>Assignee</span><span>Due date</span><span>Priority</span><span>Status</span><span>Comments</span></div>{items.map(task => row(task))}</>}
    </section>
  })}</div>
}
