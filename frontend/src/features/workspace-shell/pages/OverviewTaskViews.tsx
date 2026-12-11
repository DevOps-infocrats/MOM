import { taskLocationLabel } from '../../hierarchy/workspaceWorkLinks'
import { visibleTaskProgress } from '../../home/taskProgress'
import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { CalendarDays, Check, Diamond, Expand, GitBranch, Columns3, ChevronDown, CircleHelp, Ellipsis, CalendarClock, ChevronLeft, ChevronRight, Clock3, Plus, Search, SlidersHorizontal, Table2 } from 'lucide-react'
import { toast } from 'sonner'
import { homeApi, type OverviewTaskPage, type OverviewTaskViewConfiguration, type OverviewWorkspace, type Task } from '../../home/homeService'
import { TaskStatusPicker } from './TaskStatusPicker'
import { TASK_STATUS_COLORS, statusCategoryColor, taskStatusColor } from '../../home/taskStatusColors'
import './OverviewTaskViews.css'
import './OverviewTaskViewsPolish.css'
import './OverviewKanban.css'
import './OverviewCalendar.css'
import './OverviewGantt.css'

type Props = {
  embedded?: { view: OverviewTaskViewConfiguration['view']; filtered: boolean; onClearFilters: () => void; statuses?: NonNullable<Task['available_statuses']> }
  workspaceId: string
  userId: string
  workspaces: OverviewWorkspace[]
  tasks: Task[]
  sharedTasks?: Task[]
  loading: boolean
  error: boolean
  nextOffset: number | null
  onLoadMore: () => void
  onOpenTask: (task: Task) => void
  onUpdateTask: (task: Task) => void
  onCreateTask: (workspaceId: string, status?: string) => void
}

const parseKey = (key: string) => { const [year, month, day] = key.slice(0, 10).split('-').map(Number); return new Date(year || 2000, (month || 1) - 1, day || 1) }
const keyOf = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
const defaults: OverviewTaskViewConfiguration = { view: 'TABLE', workspace_filter: 'ALL', search: '', status: 'ALL', priority: 'ALL', assignee: 'ALL', sort: 'UPDATED', calendar_date: keyOf(new Date()), gantt_scale: 'WEEK' }
const addDays = (date: Date, count: number) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + count)
const dayNumber = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000
type GanttScale = NonNullable<OverviewTaskViewConfiguration['gantt_scale']>
const GANTT_DEFAULT_DAYS = 7
const GANTT_MAX_CUSTOM_DAYS = 366
const ganttPeriod = (anchor: Date, scale: GanttScale, days = GANTT_DEFAULT_DAYS) => {
  const start = scale === 'MONTH' ? new Date(anchor.getFullYear(), anchor.getMonth(), 1) : scale === 'WEEK' ? addDays(anchor, -((anchor.getDay() + 6) % 7)) : anchor
  const intervals = scale === 'DAY' ? days : 12
  const dateAt = (index: number) => scale === 'MONTH' ? new Date(start.getFullYear(), start.getMonth() + index, 1) : addDays(start, index * (scale === 'WEEK' ? 7 : 1))
  return { start, end: dateAt(intervals), ticks: Array.from({ length: intervals }, (_, index) => dateAt(index)) }
}
const dateKey = (value: string | null | undefined, timeZone?: string) => {
  if (!value) return null
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value
  const parsed = new Date(value)
  if (!Number.isFinite(parsed.getTime())) return null
  try {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || undefined, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(parsed)
    const part = (type: string) => parts.find(item => item.type === type)?.value || ''
    return `${part('year')}-${part('month')}-${part('day')}`
  } catch { return keyOf(parsed) }
}
const labelDate = (value: string | null | undefined, timeZone?: string) => {
  const key = dateKey(value, timeZone)
  return key ? parseKey(key).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '—'
}
const flatten = (tasks: Task[], depth = 0): { task: Task; depth: number }[] => tasks.flatMap(task => [{ task, depth }, ...flatten(task.subtasks || [], depth + 1)])
const sortTasks = (tasks: Task[], sort: OverviewTaskViewConfiguration['sort']): Task[] => {
  const compare = (left: Task, right: Task) => {
    if (sort === 'TITLE') return left.title.localeCompare(right.title)
    if (sort === 'TARGET_DATE') return (left.due_at || '9999').localeCompare(right.due_at || '9999')
    if (sort === 'PRIORITY') return ['URGENT', 'HIGH', 'NORMAL', 'LOW'].indexOf(left.priority) - ['URGENT', 'HIGH', 'NORMAL', 'LOW'].indexOf(right.priority)
    return (right.updated_at || '').localeCompare(left.updated_at || '')
  }
  return tasks.map(task => ({ ...task, subtasks: sortTasks(task.subtasks || [], sort) })).sort(compare)
}
const flattenVisible = (tasks: Task[], collapsed: Set<string>, depth = 0): { task: Task; depth: number }[] => tasks.flatMap(task => [
  { task, depth },
  ...(!collapsed.has(task.id) ? flattenVisible(task.subtasks || [], collapsed, depth + 1) : []),
])
const loadAllTaskPages = async (params: Record<string, string | number | undefined>) => {
  let page: OverviewTaskPage = await homeApi.overviewAllTasks({ ...params, limit: 200, offset: 0 })
  const results = [...page.results]
  while (page.next_offset !== null) {
    page = await homeApi.overviewAllTasks({ ...params, limit: 200, offset: page.next_offset })
    results.push(...page.results)
  }
  return { ...page, results }
}
const taskMatches = (task: Task, config: OverviewTaskViewConfiguration) => {
  const query = (config.search || '').trim().toLowerCase()
  const matchesSelf = (!query || `${task.title} ${task.description || ''}`.toLowerCase().includes(query))
    && (config.status === 'ALL' || task.status === config.status)
    && (config.priority === 'ALL' || task.priority === config.priority)
    && (config.assignee === 'ALL' || task.assignee_ids?.includes(config.assignee || '') || task.assignee_details?.some(person => person.id === config.assignee))
    && (config.workspace_filter === 'ALL' || task.workspace_id === config.workspace_filter)
  return matchesSelf
}
const filterTree = (tasks: Task[], config: OverviewTaskViewConfiguration): Task[] => tasks.flatMap(task => {
  const subtasks = filterTree(task.subtasks || [], config)
  return taskMatches(task, config) || subtasks.length ? [{ ...task, subtasks }] : []
})
const colorFor = (task: Task) => {
  return taskStatusColor(task)
}
const statusLabel = (task: Task) => task.available_statuses?.find(option => option.code === task.status)?.name || task.status.replaceAll('_', ' ')
const scheduledRange = (task: Task, includeCompletion = true) => {
  const startValue = task.planned_start_at || task.planned_start_date || task.forecast_start_at
  const endValue = task.forecast_end_at || task.due_at
  if (!startValue && !endValue && includeCompletion && task.completed_at) {
    const completed = dateKey(task.completed_at, task.workspace_time_zone)
    return completed ? { start: parseKey(completed), end: parseKey(completed) } : null
  }
  if (!startValue && !endValue) return null
  const startKey = dateKey(startValue || endValue, task.workspace_time_zone)
  const endKey = dateKey(endValue || startValue, task.workspace_time_zone)
  if (!startKey || !endKey) return null
  return { start: parseKey(startKey), end: parseKey(endKey < startKey ? startKey : endKey) }
}
const rangeFor = (task: Task, seen = new Set<string>()): { start: Date; end: Date } | null => {
  if (seen.has(task.id)) return null
  const nextSeen = new Set(seen); nextSeen.add(task.id)
  const own = scheduledRange(task)
  const ranges = [own, ...(task.subtasks || []).map(child => rangeFor(child, nextSeen))].filter((range): range is { start: Date; end: Date } => Boolean(range))
  if (!ranges.length) return null
  return { start: new Date(Math.min(...ranges.map(range => range.start.getTime()))), end: new Date(Math.max(...ranges.map(range => range.end.getTime()))) }
}
const statusOptions = (task: Task) => {
  if (task.available_statuses?.length) return task.available_statuses
  const done = /done|complete|closed/i.test(task.status)
  return [{ code: task.status, name: statusLabel(task), category: done ? 'DONE' as const : 'ACTIVE' as const, color: colorFor(task), position: 0 }]
}

export default function OverviewTaskViews({ embedded, workspaceId, userId, workspaces, tasks, sharedTasks, loading, error, nextOffset, onLoadMore, onOpenTask, onUpdateTask, onCreateTask }: Props) {
  const [config, setConfig] = useState<OverviewTaskViewConfiguration>(defaults)
  const [readyScope, setReadyScope] = useState('')
  const savedConfig = useRef('')
  const [searchedText, setSearchedText] = useState('')
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [calendarMode, setCalendarMode] = useState<'MONTH' | 'AGENDA'>('MONTH')
  const [draggedTask, setDraggedTask] = useState<Task | null>(null)
  const boardDrag = useRef<Task|null>(null)
  const suppressDraggedClick = useRef(false)
  const clearDrag = () => {
    boardDrag.current=null
    setDraggedTask(null)
    setOverLane(null)
  }
  const [overLane, setOverLane] = useState<string | null>(null)
  const [hideEmptyLanes, setHideEmptyLanes] = useState(false)
  const [compactBoard, setCompactBoard] = useState(true)
  const [boardGroup, setBoardGroup] = useState<'NONE'|'WORKSPACE'|'ASSIGNEE'|'PRIORITY'>('NONE')
  const [boardDue, setBoardDue] = useState<'ALL'|'OVERDUE'|'TODAY'|'UNSCHEDULED'>('ALL')
  const [boardBlocked, setBoardBlocked] = useState(false)
  const [laneLimits, setLaneLimits] = useState<Record<string, number>>({})
  const [expandedDay, setExpandedDay] = useState<string | null>(null)
  const ganttScroll = useRef<HTMLDivElement>(null)
  const ganttRangeButton = useRef<HTMLButtonElement>(null)
  const [ganttCustomDays, setGanttCustomDays] = useState<number | null>(null)
  const [ganttDraft, setGanttDraft] = useState<{ from: string; to: string; error?: string } | null>(null)
  const ganttRangeId = useId()
  const [ganttFit, setGanttFit] = useState<{ anchor: string; scale: GanttScale; count: number } | null>(null)
  const [showGanttDependencies, setShowGanttDependencies] = useState(true)
  const calendarGridRef = useRef<HTMLDivElement>(null)
  const dayDialogRef = useRef<HTMLDialogElement>(null)
  const dayDialogId = useId()
  const [monthFit, setMonthFit] = useState({ rowHeight: 104, visibleEvents: 4, compact: false })
  useEffect(() => {
    const dialog = dayDialogRef.current
    if (!expandedDay || !dialog) return
    if (typeof dialog.showModal === 'function') dialog.showModal()
    else dialog.setAttribute('open', '')
    return () => { if (dialog.open && typeof dialog.close === 'function') dialog.close() }
  }, [expandedDay])
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
  const [collapsedStatusGroups, setCollapsedStatusGroups] = useState<Set<string>>(() => new Set())
  const workspaceFilter = workspaceId
  const view = embedded?.view || config.view
  const preferenceScope = 'WORKSPACE'
  const preferenceWorkspaceId = workspaceId
  const scopeKey = `${preferenceScope}:${preferenceWorkspaceId || 'all'}`
  const preference = useQuery({
    queryKey: ['home-overview-task-view-preference', userId, scopeKey],
    queryFn: () => homeApi.overviewTaskViewPreference(preferenceScope, preferenceWorkspaceId),
    enabled: !embedded && Boolean(userId && preferenceWorkspaceId),
  })
  const savePreference = useMutation({
    mutationFn: (configuration: OverviewTaskViewConfiguration) => homeApi.saveOverviewTaskViewPreference(preferenceScope, configuration, preferenceWorkspaceId),
    onError: () => toast.error('The task view preference could not be saved.'),
  })
  useEffect(() => {
    if (embedded) return
    setReadyScope('')
    if (preference.isLoading || !preference.data) return
    const loaded = { ...defaults, ...preference.data.configuration, workspace_filter: workspaceFilter }
    savedConfig.current = JSON.stringify(loaded)
    setConfig(loaded)
    setReadyScope(scopeKey)
  }, [preference.data, preference.isLoading, scopeKey])
  useEffect(() => {
    const serialized = JSON.stringify(config)
    if (embedded || readyScope !== scopeKey || serialized === savedConfig.current) return
    const timer = window.setTimeout(() => savePreference.mutate(config, { onSuccess: () => { savedConfig.current = serialized } }), 350)
    return () => window.clearTimeout(timer)
  }, [config, readyScope, scopeKey])
  const typedSearch = (config.search || '').trim()
  useEffect(() => {
    const timer = window.setTimeout(() => setSearchedText(typedSearch), 260)
    return () => window.clearTimeout(timer)
  }, [typedSearch])
  const statusFilter = config.status || 'ALL'
  const priorityFilter = config.priority || 'ALL'
  const assigneeFilter = config.assignee || 'ALL'
  const sort = config.sort || 'UPDATED'
  const extraFilterCount = Number(statusFilter !== 'ALL') + Number(priorityFilter !== 'ALL') + Number(assigneeFilter !== 'ALL')
  const hasFilters = embedded ? embedded.filtered : Boolean(typedSearch || statusFilter !== 'ALL' || priorityFilter !== 'ALL' || assigneeFilter !== 'ALL')
  const isTimeline = view === 'CALENDAR' || view === 'GANTT'
  const remoteTable = !embedded && (view === 'KANBAN' || (view === 'TABLE' && (hasFilters || sort !== 'UPDATED')))
  const searchPending = typedSearch !== searchedText
  const clearFilters = () => {
    if (embedded) { embedded.onClearFilters(); setCollapsed(new Set()); setCollapsedStatusGroups(new Set()); return }
    setSearchedText('')
    setBoardDue('ALL')
    setBoardBlocked(false)
    setCollapsed(new Set())
    setCollapsedStatusGroups(new Set())
    setConfig(current => ({ ...current, search: '', status: 'ALL', priority: 'ALL', assignee: 'ALL' }))
  }
  const anchor = parseKey(config.calendar_date || defaults.calendar_date || keyOf(new Date()))
  const calendarStart = new Date(anchor.getFullYear(), anchor.getMonth(), 1)
  const calendarGridStart = new Date(calendarStart.getFullYear(), calendarStart.getMonth(), 1 - ((calendarStart.getDay() + 6) % 7))
  const monthDays = new Date(calendarStart.getFullYear(), calendarStart.getMonth() + 1, 0).getDate()
  const calendarWeeks = Math.ceil((((calendarStart.getDay() + 6) % 7) + monthDays) / 7)
  const calendarGridEnd = addDays(calendarGridStart, calendarWeeks * 7 - 1)
  useLayoutEffect(() => {
    const grid = calendarGridRef.current
    if (view !== 'CALENDAR' || calendarMode !== 'MONTH' || !grid) return
    const sync = () => {
      const bounds = grid.getBoundingClientRect()
      if (!bounds.width) return
      const compact = bounds.width < 580
      const available = window.innerHeight - Math.max(0, bounds.top + window.scrollY) - 26
      const rowHeight = Math.max(compact ? 54 : 46, Math.min(104, Math.floor((available - 27) / calendarWeeks)))
      const visibleEvents = Math.max(0, Math.min(compact ? 1 : 4, Math.floor((rowHeight - 25) / 18) - 1))
      setMonthFit(current => current.rowHeight === rowHeight && current.visibleEvents === visibleEvents && current.compact === compact ? current : { rowHeight, visibleEvents, compact })
    }
    sync()
    window.addEventListener('resize', sync)
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(sync) : null
    observer?.observe(grid.closest('.overview-task-view-panel') || grid)
    if (grid.parentElement?.previousElementSibling) observer?.observe(grid.parentElement.previousElementSibling)
    return () => { window.removeEventListener('resize', sync); observer?.disconnect() }
  }, [view, calendarMode, calendarWeeks, filtersOpen, loading, tasks.length])
  const rangeQuery = useQuery({
    queryKey: ['overview-task-view-range', userId, workspaceFilter, config.view, config.gantt_scale, config.calendar_date, config.view === 'GANTT' && config.gantt_scale === 'DAY' ? ganttCustomDays : null, isTimeline ? null : [searchedText, statusFilter, priorityFilter, assigneeFilter, sort]],
    queryFn: () => {
      let from = calendarGridStart, to = calendarGridEnd
      if (config.view === 'GANTT') {
        const period = ganttPeriod(anchor, config.gantt_scale || 'WEEK', ganttCustomDays ?? GANTT_DEFAULT_DAYS)
        from = period.start
        to = addDays(period.end, -1)
      }
      return loadAllTaskPages({
        workspace: workspaceId,
        ...(isTimeline ? { date_from: keyOf(from), date_to: keyOf(to) } : {
          ...(searchedText ? { search: searchedText } : {}),
          ...(statusFilter !== 'ALL' ? { status: statusFilter } : {}),
          ...(priorityFilter !== 'ALL' ? { priority: priorityFilter } : {}),
          ...(assigneeFilter !== 'ALL' ? { assignee: assigneeFilter } : {}),
          ...(sort !== 'UPDATED' ? { sort } : {}),
        }),
      })
    },
    enabled: !embedded && Boolean(userId && workspaceId && (isTimeline || (remoteTable && !searchPending))),
  })
  const combinedTasks = useMemo(() => {
    const map = new Map<string, Task>()
    for (const task of tasks) if (embedded || task.workspace_id === workspaceId) map.set(task.id, task)
    for (const task of rangeQuery.data?.results || []) if (task.workspace_id === workspaceId) map.set(task.id, task)
    for (const task of sharedTasks || []) if (task.workspace_id === workspaceId && !map.has(task.id)) map.set(task.id, task)
    return [...map.values()]
  }, [tasks, sharedTasks, rangeQuery.data, embedded, workspaceId])
  const sourceTasks = remoteTable && rangeQuery.data && !searchPending ? [...rangeQuery.data.results.filter(task => task.workspace_id === workspaceId), ...(sharedTasks || []).filter(task => task.workspace_id === workspaceId)] : combinedTasks
  const tree = useMemo(() => embedded ? tasks : filterTree(sourceTasks, config), [embedded, tasks, sourceTasks, config])
  const loadingResults = remoteTable && (searchPending || rangeQuery.isFetching)
  const workspacesById = useMemo(() => new Map(workspaces.map(item => [item.id, item])), [workspaces])
  const assignees = useMemo(() => {
    const people = new Map<string, string>()
    for (const { task } of flatten(combinedTasks)) for (const person of task.assignee_details || []) people.set(person.id, person.name)
    return [...people].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name))
  }, [combinedTasks])
  const availableStatuses = useMemo(() => {
    const statuses = new Map<string, string>()
    for (const { task } of flatten(combinedTasks)) for (const option of task.available_statuses || []) statuses.set(option.code, option.name)
    return [...statuses].sort((a, b) => a[1].localeCompare(b[1]))
  }, [combinedTasks])
  const change = (patch: Partial<OverviewTaskViewConfiguration>) => setConfig(current => ({ ...current, ...patch }))
  const movePeriod = (amount: number) => {
    const next = view === 'GANTT' && config.gantt_scale === 'DAY' ? new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() + amount * (ganttCustomDays ?? GANTT_DEFAULT_DAYS))
      : view === 'GANTT' && (config.gantt_scale || 'WEEK') === 'WEEK' ? new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() + amount * 84)
        : view === 'GANTT' && config.gantt_scale === 'MONTH' ? new Date(anchor.getFullYear(), anchor.getMonth() + amount * 12, 1)
          : new Date(anchor.getFullYear(), anchor.getMonth() + amount, 1)
    setExpandedDay(null)
    change({ calendar_date: keyOf(next) })
  }
  const filteredFlat = useMemo(() => flattenVisible(embedded ? tree : sortTasks(tree, config.sort), collapsed), [tree, config.sort, collapsed, embedded])
  const loadedTaskCount = useMemo(() => flatten(tree).length, [tree])
  const createInWorkspaceId = workspaceFilter === 'ALL' ? workspaceId : workspaceFilter
  const statusGroups = useMemo(() => {
    const groups = new Map<string, { code: string; name: string; color: string; rows: typeof filteredFlat }>()
    for (const row of filteredFlat) {
      const code = row.task.status
      const option = row.task.available_statuses?.find(status => status.code === code)
      const group = groups.get(code) || { code, name: option?.name || statusLabel(row.task), color: statusCategoryColor(option?.category, option?.name || row.task.status), rows: [] }
      group.rows.push(row)
      groups.set(code, group)
    }
    return [...groups.values()]
  }, [filteredFlat])

  const renderTable = () => {
    const showWorkspace = workspaceFilter === 'ALL'
    const columnCount = showWorkspace ? 7 : 6
    return <div className="overview-task-table-scroll" role="region" aria-label="Scrollable task table" tabIndex={0}><table className={`overview-task-data-table ${showWorkspace ? '' : 'single-workspace'}`}><thead><tr><th>Task</th>{showWorkspace&&<th>Workspace</th>}<th>Assignee</th><th>Status</th><th>Schedule</th><th>Priority</th><th>Progress</th></tr></thead><tbody>{statusGroups.map(group => {
      const isGroupCollapsed = collapsedStatusGroups.has(group.code)
      return <Fragment key={group.code}><tr className="overview-table-group-row"><th colSpan={columnCount}><button type="button" aria-expanded={!isGroupCollapsed} aria-label={`${isGroupCollapsed ? 'Expand' : 'Collapse'} ${group.name} tasks`} onClick={() => setCollapsedStatusGroups(current => { const next = new Set(current); isGroupCollapsed ? next.delete(group.code) : next.add(group.code); return next })}><ChevronDown size={14} className={isGroupCollapsed ? 'is-collapsed' : ''}/><i style={{ background: group.color, '--group-color': group.color } as React.CSSProperties}/><b>{group.name}</b><small>{group.rows.length} {group.rows.length === 1 ? 'task' : 'tasks'}</small></button></th></tr>{!isGroupCollapsed&&group.rows.map(({ task, depth }) => {
        const hasChildren = Boolean(task.subtasks?.length)
        const isCollapsed = collapsed.has(task.id)
        const workspace = workspacesById.get(task.workspace_id || '')
        const planned = task.planned_start_at || task.planned_start_date || task.forecast_start_at
        const end = task.forecast_end_at || task.due_at
        const plannedStart = planned ? labelDate(planned, task.workspace_time_zone) : null
        const plannedEnd = end ? labelDate(end, task.workspace_time_zone) : null
        const progress = visibleTaskProgress(task)
        return <tr key={`${task.workspace_id || 'ws'}:${task.id}`} className={depth ? 'is-subtask' : ''}>
          <td><div className="overview-task-name" style={{ paddingInlineStart: `${Math.min(depth, 5) * 18}px` }}>{hasChildren ? <button type="button" className="overview-task-expand" aria-label={`${isCollapsed ? 'Show' : 'Hide'} subtasks for ${task.title}`} aria-expanded={!isCollapsed} onClick={() => setCollapsed(current => { const next = new Set(current); isCollapsed ? next.delete(task.id) : next.add(task.id); return next })}>
                <ChevronDown size={15} aria-hidden="true" />
                <span className="overview-subtask-count" aria-hidden="true">{(task.subtasks?.length ?? 0) > 99 ? '99+' : task.subtasks?.length}</span>
              </button> : <span className="overview-task-expand-spacer" aria-hidden="true"/>}<button type="button" className="overview-task-open" onClick={() => onOpenTask(task)}>{task.title}</button>{(task.source||task.linked_assignment?.projectName)&&<small className="overview-board-workspace" title={taskLocationLabel(task)}>{taskLocationLabel(task)}</small>}</div></td>
          {showWorkspace&&<td><span className="overview-workspace-name">{task.workspace_name || workspace?.name || 'Workspace'}</span></td>}
          <td>{task.assignee_details?.length ? <span className="overview-person-name">{task.assignee_details.map(person => person.name).join(', ')}</span> : <span className="overview-empty-value">Unassigned</span>}</td>
          <td className="overview-table-status" style={{ '--status-color': colorFor(task) } as React.CSSProperties}><TaskStatusPicker floating disabled={Boolean(task.source?.project)||task.linked_assignment?.canUpdate===false} requiresAssignee={!task.assignee_ids?.length} label={`Status for ${task.title}`} value={task.status} options={statusOptions(task)} blocked={Boolean(task.is_blocked || task.is_waiting_buffer)} onChange={status => onUpdateTask({ ...task, status })}/>{(task.is_blocked || task.is_waiting_buffer) && <span className="overview-task-constraint">{task.is_blocked ? 'Blocked' : 'Waiting'}</span>}</td>
          <td className="overview-schedule-cell">
            {task.completed_at ? <span className="overview-completion-date">Done {labelDate(task.completed_at, task.workspace_time_zone)}</span>
              : task.due_at ? <span>Due {labelDate(task.due_at, task.workspace_time_zone)}</span>
              : !plannedStart ? <span className="overview-empty-value" title="Not scheduled">—</span> : null}
            {plannedStart && <small title="Planned schedule">{plannedStart === plannedEnd || !plannedEnd ? plannedStart : plannedStart + ' – ' + plannedEnd}</small>}
          </td>
          <td><span className={`overview-priority-tag priority-${task.priority.toLowerCase()}`}>{task.priority[0] + task.priority.slice(1).toLowerCase()}</span></td>
          <td>{progress > 0 ? <div className="overview-progress-cell"><progress value={progress} max={100} aria-label={'Progress for ' + task.title} /><small>{progress}%</small></div> : <span className="overview-zero-progress">0%</span>}</td>
        </tr>
      })}</Fragment>
    })}</tbody></table>{!filteredFlat.length && !loading && !loadingResults && !rangeQuery.isError && !error && <div className="overview-task-view-empty overview-task-empty-state"><b>{hasFilters ? 'No matching tasks' : 'No tasks yet'}</b><p>{hasFilters ? 'Try a different search or clear the filters.' : 'Create a task here, or use the workspace menu to find work in another workspace.'}</p>{hasFilters ? <button type="button" onClick={clearFilters}>Clear task filters</button> : createInWorkspaceId && <button type="button" onClick={() => onCreateTask(createInWorkspaceId)}>Create first task</button>}</div>}{nextOffset !== null && !remoteTable && <button type="button" className="overview-load-more" disabled={loading} onClick={onLoadMore}>{loading ? 'Loading…' : 'Load more tasks'}</button>}</div>
  }

  const renderUnscheduled = (items: Task[]) => items.length ? <details className="overview-unscheduled">
    <summary><span>Unscheduled</span> <span>{items.length}</span></summary>
    <div>{items.map(task => <button type="button" key={task.id} onClick={() => onOpenTask(task)}><span>{task.title}</span><small>{task.workspace_name || ''}</small></button>)}</div>
  </details> : null

  const renderCalendar = () => {
    const cells = Array.from({ length: calendarWeeks * 7 }, (_, index) => addDays(calendarGridStart, index))
    const today = keyOf(new Date())
    const events = flatten(tree).map(({ task }) => {
      const range = scheduledRange(task, false)
      return { task, start: range ? keyOf(range.start) : null, end: range ? keyOf(range.end) : null, completed: dateKey(task.completed_at, task.workspace_time_zone) }
    })
    const byDay = cells.map(day => {
      const key = keyOf(day)
      const items = events.filter(event => (event.start && event.end && key >= event.start && key <= event.end) || event.completed === key)
      return { day, key, items }
    })
    const agendaDays = byDay.filter(({ day, items }) => day.getMonth() === calendarStart.getMonth() && items.length)
    const selectedDay = byDay.find(({ key }) => key === expandedDay)
    const closeDay = () => {
      if (dayDialogRef.current?.open && typeof dayDialogRef.current.close === 'function') dayDialogRef.current.close()
      setExpandedDay(null)
    }
    const eventButton = (event: (typeof events)[number], key: string, fromDialog = false) => {
      const { task, completed } = event
      const note = [completed === key ? 'Completed' : '', task.workspace_name].filter(Boolean).join(' · ')
      return <button type="button" className="overview-calendar-event" key={task.id} style={{ '--event-color': colorFor(task) } as React.CSSProperties} title={task.title + (note ? ' · ' + note : '')} aria-label={(task.parent ? 'Subtask: ' : '') + task.title + (note ? ', ' + note : '')} onClick={() => { if (fromDialog) closeDay(); onOpenTask(task) }}>
        <span>{task.title}</span>{note && <small>{note}</small>}
      </button>
    }
    return <div className="overview-calendar-wrap overview-calendar-fit">
      <header className="overview-period-toolbar">
        <div className="overview-calendar-navigation" role="group" aria-label="Month navigation">
          <button type="button" aria-label="Previous month" onClick={() => movePeriod(-1)}><ChevronLeft size={17} /></button>
          <b role="heading" aria-level={3} aria-live="polite">{calendarStart.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</b>
          <button type="button" aria-label="Next month" onClick={() => movePeriod(1)}><ChevronRight size={17} /></button>
        </div>
        <button type="button" className="overview-today-button" onClick={() => { closeDay(); change({ calendar_date: today }) }}>Today</button>
        <div className="overview-calendar-modes" role="group" aria-label="Calendar layout">
          <button type="button" aria-pressed={calendarMode === 'MONTH'} onClick={() => setCalendarMode('MONTH')}>Month</button>
          <button type="button" aria-pressed={calendarMode === 'AGENDA'} onClick={() => setCalendarMode('AGENDA')}>Agenda</button>
        </div>
        {rangeQuery.isFetching && <small role="status">Loading dates…</small>}
      </header>
      {calendarMode === 'MONTH' ? <div className="overview-calendar-scroll" role="region" aria-label="Scrollable month calendar" tabIndex={0}>
        <div ref={calendarGridRef} className="overview-calendar-grid" data-compact={monthFit.compact} style={{ '--calendar-row-height': monthFit.rowHeight + 'px' } as React.CSSProperties}>
          {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(day => <b key={day}>{day}</b>)}
          {byDay.map(({ day, key, items }) => {
            const showCount = items.length <= monthFit.visibleEvents + 1 ? items.length : monthFit.visibleEvents
            const hiddenCount = Math.max(0, items.length - showCount)
            return <div key={key} className={[(day.getMonth() === calendarStart.getMonth() ? '' : 'outside'), key === today ? 'is-today' : ''].join(' ')}>
              <time dateTime={key} aria-current={key === today ? 'date' : undefined}>{day.getDate()}</time>
              {items.slice(0, showCount).map(event => eventButton(event, key))}
              {hiddenCount > 0 && <button type="button" className="overview-more-events" aria-expanded={expandedDay === key} aria-haspopup="dialog" aria-controls={expandedDay === key ? dayDialogId : undefined} aria-label={'Show ' + hiddenCount + ' more tasks for ' + day.toLocaleDateString()} onClick={() => setExpandedDay(key)}>
                {'+' + hiddenCount}<span> more</span>
              </button>}
            </div>
          })}
        </div>
      </div> : <div className="overview-calendar-agenda">
        {agendaDays.length ? agendaDays.map(({ day, key, items }) => <section key={key}>
          <h3><time dateTime={key} aria-current={key === today ? 'date' : undefined}>{day.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}</time><small>{items.length} {items.length === 1 ? 'task' : 'tasks'}</small></h3>
          <div>{items.map(event => eventButton(event, key))}</div>
        </section>) : !rangeQuery.isFetching && <p className="overview-task-view-empty">No scheduled tasks this month.</p>}
      </div>}
      {calendarMode === 'MONTH' && selectedDay && <dialog ref={dayDialogRef} id={dayDialogId} className="overview-calendar-day-dialog" aria-labelledby={dayDialogId + '-title'} onCancel={event => { event.preventDefault(); closeDay() }} onClick={event => { if (event.target === event.currentTarget) closeDay() }}>
        <section>
          <header><div><h3 id={dayDialogId + '-title'}>{selectedDay.day.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}</h3><small>{selectedDay.items.length} {selectedDay.items.length === 1 ? 'task' : 'tasks'}</small></div><button type="button" autoFocus onClick={closeDay}>Close</button></header>
          <div className="overview-calendar-day-events">{selectedDay.items.map(event => eventButton(event, selectedDay.key, true))}</div>
        </section>
      </dialog>}
      {renderUnscheduled(events.filter(event => !event.start && !event.completed).map(event => event.task))}
    </div>
  }

  const renderGantt = () => {
    const scale = config.gantt_scale || 'WEEK'
    const period = ganttPeriod(anchor, scale, ganttCustomDays ?? GANTT_DEFAULT_DAYS)
    const fit = ganttFit?.anchor === keyOf(anchor) && ganttFit.scale === scale ? ganttFit : null
    const { start } = period
    const ticks = fit ? period.ticks.slice(0, fit.count) : period.ticks
    const end = period.ticks[ticks.length] ?? period.end
    const resetScroll = () => { if (ganttScroll.current) ganttScroll.current.scrollLeft = 0 }
    const closeDatePicker = () => { setGanttDraft(null); ganttRangeButton.current?.focus() }
    const navigateGantt = (amount: number) => {
      setGanttDraft(null)
      setGanttFit(null)
      resetScroll()
      if (fit && amount > 0) change({ calendar_date: keyOf(end) })
      else movePeriod(amount)
    }
    const ganttRows = filteredFlat
    const ranges = new Map(ganttRows.map(({ task }) => {
      const range = task.task_type === 'MILESTONE' ? scheduledRange(task) : rangeFor(task)
      const plotted = range && task.task_type === 'MILESTONE' ? { start: range.end, end: range.end } : range
      return [task.id, plotted] as const
    }))
    const boundaries = [...ticks, end].map(dayNumber)
    const point = (date: Date) => {
      const day = dayNumber(date)
      if (day <= boundaries[0]) return 0
      const index = boundaries.findIndex(boundary => boundary > day) - 1
      if (index < 0) return 100
      const fraction = (day - boundaries[index]) / (boundaries[index + 1] - boundaries[index])
      return (index + fraction) * 100 / ticks.length
    }
    const visible = ganttRows.filter(({ task }) => {
      const range = ranges.get(task.id)
      return Boolean(range && range.end >= start && range.start < end)
    })
    const scheduled = [...ranges.values()].filter((range): range is NonNullable<typeof range> => range !== null)
    const focusFirst = () => {
      if (!scheduled.length) return
      setGanttDraft(null)
      setGanttCustomDays(null)
      const starts = scheduled.map(range => range.start)
      const first = starts.reduce((earliest, date) => date < earliest ? date : earliest)
      const last = scheduled.reduce((latest, range) => range.end > latest ? range.end : latest, first)
      const fitScale = (['DAY', 'WEEK', 'MONTH'] as const).find(candidate => ganttPeriod(first, candidate).end > last) || 'MONTH'
      const choice = ganttPeriod(first, fitScale)
      const count = choice.ticks.findIndex(tick => tick > last)
      setGanttFit({ anchor: keyOf(first), scale: fitScale, count: count === -1 ? choice.ticks.length : Math.min(choice.ticks.length, count + 1) })
      resetScroll()
      change({ calendar_date: keyOf(first), gantt_scale: fitScale })
    }
    const unscheduled = ganttRows.filter(({ task }) => !ranges.get(task.id)).map(({ task }) => task)
    const rowIndex = new Map(visible.map(({ task }, index) => [task.id, index]))
    const dependencyPaths = visible.flatMap(({ task }) => (task.dependency_edges || []).flatMap(edge => {
      const sourceRow = rowIndex.get(edge.predecessor_id), targetRow = rowIndex.get(task.id)
      const sourceRange = ranges.get(edge.predecessor_id), targetRange = ranges.get(task.id)
      if (sourceRow === undefined || targetRow === undefined || !sourceRange || !targetRange) return []
      const x1 = point(addDays(sourceRange.end, 1)), x2 = point(targetRange.start), y1 = sourceRow * 48 + 24, y2 = targetRow * 48 + 24, middle = (x1 + x2) / 2
      return ['M ' + x1 * 10 + ' ' + y1 + ' H ' + middle * 10 + ' V ' + y2 + ' H ' + x2 * 10]
    }))
    const today = parseKey(keyOf(new Date()))
    const showToday = today >= start && today < end
    const shortDate = (date: Date) => date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
    const fullDate = (date: Date) => date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
    const stateOf = (task: Task) => {
      const option = statusOptions(task).find(status => status.code === task.status)
      const color = colorFor(task)
      if (color === TASK_STATUS_COLORS.complete) return { key: 'done', label: 'Completed' }
      if (color === TASK_STATUS_COLORS.blocked) return { key: 'blocked', label: task.is_waiting_buffer ? 'Waiting' : 'Blocked' }
      if (option?.category === 'NOT_STARTED' || /^(TODO|ASSIGNED|OPEN|BACKLOG)$/.test(task.status)) return { key: 'planned', label: task.available_statuses?.length ? option?.name || 'Not started' : 'Not started' }
      return { key: 'active', label: task.available_statuses?.length ? option?.name || 'In progress' : 'In progress' }
    }
    const monthBands = ticks.reduce<{ key: string; label: string; count: number }[]>((groups, tick) => {
      const key = keyOf(tick).slice(0, 7)
      const last = groups[groups.length - 1]
      if (last?.key === key) last.count += 1
      else groups.push({ key, label: tick.toLocaleDateString(undefined, { month: 'short', year: 'numeric' }), count: 1 })
      return groups
    }, [])
    const weekday = (tick: Date) => tick.toLocaleDateString(undefined, { weekday: 'short' })
    const weekends = scale === 'DAY' ? ticks.flatMap((tick, index) => (![0, 6].includes(tick.getDay()) ? [] : [index])) : []
    const snapToday = () => { setGanttDraft(null); setGanttCustomDays(null); setGanttFit(null); resetScroll(); change({ calendar_date: keyOf(today) }) }
    const applyDateRange = () => {
      if (!ganttDraft) return
      const { from, to } = ganttDraft
      const valid = /^\d{4}-\d{2}-\d{2}$/
      if (!valid.test(from) || !valid.test(to) || keyOf(parseKey(from)) !== from || keyOf(parseKey(to)) !== to) {
        setGanttDraft({ ...ganttDraft, error: 'Choose a start and end date.' })
        return
      }
      const days = dayNumber(parseKey(to)) - dayNumber(parseKey(from)) + 1
      if (days <= 0 || days > GANTT_MAX_CUSTOM_DAYS) {
        setGanttDraft({ ...ganttDraft, error: days <= 0 ? 'End date must be on or after the start date.' : 'Choose a range of 366 days or less.' })
        return
      }
      setGanttFit(null)
      setGanttCustomDays(days)
      resetScroll()
      change({ calendar_date: from, gantt_scale: 'DAY' })
      closeDatePicker()
    }
    const outside = scheduled.length - visible.length
    return <div className="work-gantt" data-scale={scale}>
      <header className="work-gantt-toolbar">
        <div className="work-gantt-period" role="group" aria-label="Timeline dates">
          <button type="button" aria-label="Previous Gantt period" onClick={() => navigateGantt(-1)}><ChevronLeft size={17} aria-hidden="true"/></button>
          <b aria-live="polite">{fullDate(start)} to {fullDate(addDays(end, -1))}</b>
          <button type="button" aria-label="Next Gantt period" onClick={() => navigateGantt(1)}><ChevronRight size={17} aria-hidden="true"/></button>
          <button type="button" onClick={snapToday}>Today</button>
        </div>
        <div className="work-gantt-tools" role="group" aria-label="Timeline options">
          {dependencyPaths.length > 0 && <button type="button" aria-pressed={showGanttDependencies} onClick={() => setShowGanttDependencies(value => !value)}><GitBranch size={14} aria-hidden="true"/> Dependencies</button>}
          <label><span>Scale</span><select aria-label="Gantt scale" value={scale} onChange={event => { setGanttDraft(null); setGanttCustomDays(null); setGanttFit(null); resetScroll(); change({ gantt_scale: event.target.value as GanttScale }) }}><option value="DAY">Days</option><option value="WEEK">Weeks</option><option value="MONTH">Months</option></select></label>
          <button type="button" ref={ganttRangeButton} aria-expanded={Boolean(ganttDraft)} aria-controls={ganttDraft ? ganttRangeId : undefined} onClick={() => setGanttDraft(draft => draft ? null : { from: keyOf(start), to: keyOf(addDays(end, -1)) })}><CalendarDays size={14} aria-hidden="true"/> Custom range</button>
          <button type="button" disabled={!scheduled.length} onClick={focusFirst}><Expand size={14} aria-hidden="true"/> Fit schedule</button>
        </div>
      </header>
      {ganttDraft && <form id={ganttRangeId} className="work-gantt-date-picker" aria-label="Custom Gantt date range" noValidate onSubmit={event => { event.preventDefault(); applyDateRange() }} onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); closeDatePicker() } }}>
        <label>From<input type="date" value={ganttDraft.from} onChange={event => setGanttDraft({ ...ganttDraft, from: event.target.value, error: undefined })}/></label>
        <label>To<input type="date" value={ganttDraft.to} onChange={event => setGanttDraft({ ...ganttDraft, to: event.target.value, error: undefined })}/></label>
        <button type="submit">Apply range</button>
        {ganttCustomDays !== null && <button type="button" onClick={() => { setGanttCustomDays(null); setGanttFit(null); resetScroll(); closeDatePicker() }}>Reset to 7 days</button>}
        <button type="button" onClick={closeDatePicker}>Cancel</button>
        {ganttDraft.error && <p role="alert">{ganttDraft.error}</p>}
      </form>}
      <div className="work-gantt-meta">
        <ul aria-label="Timeline legend">
          <li><i data-kind="planned"/>Not started</li><li><i data-kind="active"/>In progress</li><li><i data-kind="blocked"/>Blocked / waiting</li><li><i data-kind="done"/>Completed</li><li><Diamond size={11} aria-hidden="true"/>Milestone</li>
        </ul>
        <small role="status">{rangeQuery.isFetching ? 'Loading dates.' : visible.length + ' scheduled in view' + (outside ? ' / ' + outside + ' outside range' : '')}</small>
      </div>
      <div ref={ganttScroll} className="work-gantt-scroll" role="region" aria-label="Scrollable Gantt timeline" tabIndex={0}>
        <div className="work-gantt-grid" style={{ '--units': ticks.length } as React.CSSProperties}>
          <div className="work-gantt-head">
            <div className="work-gantt-corner"><strong>Task</strong><small>Status / workspace</small></div>
            <div className="work-gantt-axis">
              {scale !== 'MONTH' && <div className="work-gantt-months" aria-hidden="true">{monthBands.map(group => <span key={group.key} style={{ gridColumn: 'span ' + group.count }}>{group.label}</span>)}</div>}
              <div className="work-gantt-ticks">{ticks.map((tick, index) => {
                const current = showToday && today >= tick && today < (ticks[index + 1] || end)
                return <time key={keyOf(tick)} dateTime={keyOf(tick)} title={fullDate(tick)} data-weekend={weekends.includes(index) || undefined} aria-current={current ? 'date' : undefined}>
                  {scale === 'DAY' && <small>{weekday(tick)}</small>}
                  <b>{scale === 'DAY' ? tick.getDate() : scale === 'WEEK' ? shortDate(tick) : tick.toLocaleDateString(undefined, { month: 'short', year: 'numeric' })}</b>
                  {current && <span className="work-gantt-today-label">Today</span>}
                </time>
              })}</div>
            </div>
          </div>
          <div className="work-gantt-body">
            {visible.length > 0 && <div className="work-gantt-backdrop" aria-hidden="true">
              {weekends.map(index => <span key={index} className="work-gantt-weekend" style={{ left: index * 100 / ticks.length + '%', width: 100 / ticks.length + '%' }}/>)}
              {showToday && <span className="work-gantt-today" style={{ left: point(today) + '%' }}/>}
            </div>}
            {visible.map(({ task, depth }) => {
              const range = ranges.get(task.id)!
              const left = point(range.start), right = point(addDays(range.end, 1)), width = right - left
              const dates = fullDate(range.start) + (keyOf(range.start) === keyOf(range.end) ? '' : ' to ' + fullDate(range.end))
              const milestone = task.task_type === 'MILESTONE'
              const state = stateOf(task)
              const progress = visibleTaskProgress(task)
              const meta = [state.label, task.workspace_name].filter(Boolean).join(' / ')
              return <div className="work-gantt-row" key={task.id}>
                <div className="work-gantt-name">
                  <button type="button" className="work-gantt-task" style={{ '--depth': Math.min(depth, 4) } as React.CSSProperties} aria-label={task.title} title={task.title + ' / ' + meta + ' / ' + dates} onClick={() => onOpenTask(task)}>
                    <span>{depth > 0 && <span className="work-gantt-child" aria-hidden="true">↳ </span>}{task.title}</span>
                    <small><i data-kind={state.key}/><span>{meta}</span></small>
                  </button>
                </div>
                <div className="work-gantt-track">
                  <button type="button" tabIndex={-1} className={milestone ? 'work-gantt-mark' : 'work-gantt-bar'} data-kind={state.key}
                    style={{ left: (milestone ? (left + right) / 2 : left) + '%', width: milestone ? undefined : width + '%', '--task-progress': progress + '%' } as React.CSSProperties}
                    aria-label={'Open timeline for ' + task.title} title={task.title + ' / ' + dates + ' / ' + state.label + ' / ' + progress + '% complete'} onClick={() => onOpenTask(task)}>
                    {milestone ? <Diamond size={15} aria-hidden="true"/> : <><i aria-hidden="true"/>{width >= 9 && <span>{state.key === 'done' && <Check size={13} aria-hidden="true"/>}<b>{task.title}</b></span>}</>}
                  </button>
                </div>
              </div>
            })}
            {showGanttDependencies && dependencyPaths.length > 0 && <svg className="work-gantt-dependencies" viewBox={'0 0 1000 ' + 48 * visible.length} preserveAspectRatio="none" aria-hidden="true">{dependencyPaths.map((path, index) => <path key={index} d={path} />)}</svg>}
          </div>
        </div>
      </div>
      {!visible.length && !rangeQuery.isFetching && !rangeQuery.isError && <div className="work-gantt-empty">
        <strong>{hasFilters && !ganttRows.length ? 'No matching tasks' : 'No scheduled tasks in this period'}</strong>
        {hasFilters && !ganttRows.length ? <button type="button" onClick={clearFilters}>Clear task filters</button> : outside > 0 && <button type="button" onClick={focusFirst}>Fit to scheduled tasks</button>}
      </div>}
      {renderUnscheduled(unscheduled)}
    </div>
  }

  const boardFiltersActive = view==='KANBAN' && (boardDue!=='ALL' || boardBlocked)
  const boardTasks = view==='KANBAN' ? flatten(embedded ? tree : sortTasks(tree, sort)).map(({ task }) => task).filter(task => {
    if(!taskMatches(task,config))return false
    if(boardBlocked && !task.is_blocked && !task.is_waiting_buffer && task.status.toUpperCase()!=='BLOCKED')return false
    if(boardDue==='ALL')return true
    const due=dateKey(task.due_at,task.workspace_time_zone)
    if(boardDue==='UNSCHEDULED')return !due
    const today=dateKey(new Date().toISOString(),task.workspace_time_zone)
    const complete=statusOptions(task).some(option=>option.code===task.status && ['DONE','CLOSED'].includes(option.category))
    return Boolean(!complete&&due&&today&&(boardDue==='TODAY'? due===today:due<today))
  }) : []
  const renderKanban = () => {
    const cards=boardTasks
    const filtered=hasFilters||boardFiltersActive
    const clearBoard=()=>{clearFilters(); }
    const lanes = new Map<string, { option: ReturnType<typeof statusOptions>[number]; cards: Task[] }>()
    for (const option of embedded?.statuses || []) lanes.set(option.code, { option, cards: [] })
    const scoped = flatten(combinedTasks).map(({ task }) => task).filter(task => workspaceFilter === 'ALL' || task.workspace_id === workspaceFilter)
    for (const task of scoped) for (const option of statusOptions(task)) if (!lanes.has(option.code)) lanes.set(option.code, { option, cards: [] })
    for (const task of cards) {
      const current = statusOptions(task).find(option => option.code === task.status) || { code: task.status, name: statusLabel(task), category: 'ACTIVE' as const, color: colorFor(task), position: 100 }
      const lane = lanes.get(task.status) || { option: current, cards: [] }
      lane.cards.push(task)
      lanes.set(task.status, lane)
    }
    const categories = ['NOT_STARTED', 'ACTIVE', 'DONE', 'CLOSED']
    const columns = [...lanes.values()].sort((a, b) => categories.indexOf(a.option.category) - categories.indexOf(b.option.category) || a.option.position - b.option.position || a.option.name.localeCompare(b.option.name))
    const canMove = (task: Task, code: string) => {
      if (task.linked_assignment?.canUpdate === false) return false
      const option = statusOptions(task).find(status => status.code === code)
      return Boolean(task.assignee_ids?.length && option && code !== task.status && (!(task.is_blocked || task.is_waiting_buffer) || option.category !== 'ACTIVE' || /block|wait|hold/i.test(option.code + ' ' + option.name)))
    }
    const move = (task: Task, code: string) => { if (canMove(task, code)) onUpdateTask({ ...task, status: code }) }
    const buckets=new Map<string,{label:string;cards:Set<string>;workspace?:string}>()
    if(boardGroup==='NONE')buckets.set('all',{label:'',cards:new Set(cards.map(task=>task.id)),workspace:createInWorkspaceId})
    else for(const task of cards){
      const first=task.assignee_details?.[0]
      const key=boardGroup==='WORKSPACE'?task.workspace_id||'unknown':boardGroup==='ASSIGNEE'?first?.id||'unassigned':task.priority
      const label=boardGroup==='WORKSPACE'?task.workspace_name||'Workspace':boardGroup==='ASSIGNEE'?first?.name||'Unassigned':task.priority[0]+task.priority.slice(1).toLowerCase()
      const bucket=buckets.get(key)||{label,cards:new Set<string>(),workspace:boardGroup==='WORKSPACE'?task.workspace_id:undefined}
      bucket.cards.add(task.id)
      buckets.set(key,bucket)
    }
    const groups=[...buckets.entries()].sort(([a,x],[b,y])=>boardGroup==='PRIORITY'?['URGENT','HIGH','NORMAL','LOW'].indexOf(a)-['URGENT','HIGH','NORMAL','LOW'].indexOf(b):x.label.localeCompare(y.label))
    return <div className={'overview-kanban overview-kanban-new' + (compactBoard ? ' is-compact' : '')}>
      <div className="overview-board-options">
        <label><input type="checkbox" checked={hideEmptyLanes} onChange={e => setHideEmptyLanes(e.target.checked)} /> Hide empty columns</label>
        <label className="overview-board-control">Group by<select value={boardGroup} onChange={e=>setBoardGroup(e.target.value as typeof boardGroup)}><option value="NONE">No grouping</option><option value="WORKSPACE">Workspace</option><option value="ASSIGNEE">Primary assignee</option><option value="PRIORITY">Priority</option></select></label>
        <label className="overview-board-control">Due<select value={boardDue} onChange={e=>setBoardDue(e.target.value as typeof boardDue)}><option value="ALL">Any due date</option><option value="OVERDUE">Overdue</option><option value="TODAY">Due today</option><option value="UNSCHEDULED">No due date</option></select></label>
        <label><input type="checkbox" checked={boardBlocked} onChange={e=>setBoardBlocked(e.target.checked)} /> Blocked only</label>
        <button type="button" aria-pressed={compactBoard} onClick={() => setCompactBoard(value => !value)}>Compact cards</button>
        <details><summary aria-label="How to move cards"><CircleHelp size={17} aria-hidden="true" /></summary><p>Drag a card or use its Move menu. A dependency can pause work without changing the task’s workflow status.</p></details>
      </div>
      {!cards.length && !loading && !error && !loadingResults && !rangeQuery.isError && <div className="overview-task-view-empty overview-task-empty-state"><b>{filtered ? 'No matching tasks' : 'No tasks yet'}</b>{filtered && <button type="button" onClick={clearBoard}>Clear task filters</button>}</div>}
      {groups.length>0 && <div className="overview-board-groups" role="region" aria-label="Kanban board">
      {groups.map(([group,bucket])=>{
        const visible=columns.map(column=>({...column,cards:column.cards.filter(task=>bucket.cards.has(task.id))})).filter(lane=>!hideEmptyLanes||lane.cards.length||(draggedTask && bucket.cards.has(draggedTask.id)))
        const canAdd=(code:string)=>Boolean(bucket.workspace && (embedded
          ? bucket.workspace===workspaceId&&embedded.statuses?.some(status=>status.code===code)
          : scoped.some(task=>task.workspace_id===bucket.workspace&&statusOptions(task).some(status=>status.code===code))))
        return <section className="overview-board-group" key={group}>
        {bucket.label&&<h3 className="overview-board-group-title">{bucket.label} <small>{bucket.cards.size} {bucket.cards.size===1?'task':'tasks'}</small></h3>}
        {visible.length>0&&<div className="overview-kanban-scroll" tabIndex={0} aria-label={bucket.label?'Columns for '+bucket.label:'Scroll Kanban columns'} style={{ '--lane-count': visible.length } as React.CSSProperties}>
        {visible.map(({option,cards:laneCards})=>{const laneKey=group+':'+option.code
          const laneColor = /^#[a-f0-9]{6}$/i.test(option.color || '') ? option.color
            : option.category === 'NOT_STARTED' ? '#64748b' : statusCategoryColor(option.category, option.name)
          const addAllowed = canAdd(option.code)
          return <section className={'overview-kanban-lane' + (overLane===laneKey?' is-drop-target':'')} key={option.code} data-status={option.code} style={{ '--lane-color': laneColor } as React.CSSProperties} aria-label={option.name+' column'} onDragOver={event=>{
          const card=boardDrag.current
          if(card&&bucket.cards.has(card.id)&&canMove(card,option.code)){event.preventDefault();if(event.dataTransfer)event.dataTransfer.dropEffect='move';setOverLane(laneKey)}
        }} onDragLeave={event=>{if(!(event.relatedTarget instanceof Node)||!event.currentTarget.contains(event.relatedTarget))setOverLane(current=>current===laneKey?null:current)}}
          onDrop={event=>{
            const card=boardDrag.current
            if(!card)return
            event.preventDefault()
            if(bucket.cards.has(card.id))move(card,option.code)
            clearDrag()
          }}>
          <div className="overview-board-lane-header"><h3><span className="overview-lane-pill"><i aria-hidden="true"/><span>{option.name}</span></span><small aria-label={laneCards.length + (laneCards.length === 1 ? ' task' : ' tasks')}>{laneCards.length}</small></h3></div>
          <div className="overview-kanban-cards">{laneCards.length ? laneCards.slice(0,laneLimits[laneKey] || 20).map(task => {
            const targets = task.source?.project?[]:statusOptions(task).filter(status => canMove(task,status.code))
            const people = task.assignee_details || [], person = people[0]
            const names = people.map(item => item.name).join(', ')
            const initials = person?.name.trim().split(/\s+/).slice(0,2).map(part => part[0]).join('').toUpperCase()
            const due = dateKey(task.due_at,task.workspace_time_zone)
            const today = dateKey(new Date().toISOString(),task.workspace_time_zone)
            const complete = ['DONE','CLOSED'].includes(option.category)
            const urgency = due && today && !complete ? due < today ? 'overdue' : due === today ? 'today' : '' : ''
            const dependency = task.is_blocked ? 'Waiting on dependency' : task.is_waiting_buffer ? 'Dependency buffer' : ''
            const explicitlyBlocked = option.code.toUpperCase() === 'BLOCKED'
            return <article key={task.id} className={dependency || explicitlyBlocked ? 'has-constraint' : ''} draggable={Boolean(targets.length)}
              onPointerDown={()=>{if(!boardDrag.current)suppressDraggedClick.current=false}}
              onClick={event=>{
                if(event.target instanceof Element&&event.target.closest('.overview-board-move'))return
                if(boardDrag.current||(suppressDraggedClick.current&&event.detail>0))return
                onOpenTask(task)
              }}
              onDragStart={event=>{
                if(!targets.length||(event.target instanceof Element&&event.target.closest('.overview-board-move'))){event.preventDefault();return}
                boardDrag.current=task
                suppressDraggedClick.current=true
                if(event.dataTransfer){
                  event.dataTransfer.effectAllowed='move'
                  event.dataTransfer.setData('text/plain',task.id)
                }
                setDraggedTask(task)
              }} onDragEnd={clearDrag}>
              <div className="overview-board-card-head">
                <button type="button" draggable={false} className="overview-kanban-task">{task.title}</button>
                {!!targets.length && <label className="overview-board-move" title="Move card"><Ellipsis size={18} aria-hidden="true" />
                  <select aria-label={'Move ' + task.title} value="" onChange={event => {move(task,event.target.value);event.currentTarget.value=''}}>
                    <option value="" disabled>Move to…</option>{targets.map(status => <option key={status.code} value={status.code}>{status.name}</option>)}
                  </select>
                </label>}
              </div>
              {(task.source||task.linked_assignment?.projectName||workspaceFilter === 'ALL'&&task.workspace_name) && <small className="overview-board-workspace" title={task.linked_assignment?.sourceName||task.workspace_name}>{task.source||task.linked_assignment?.projectName?taskLocationLabel(task):task.workspace_name}</small>}
              {dependency && !explicitlyBlocked && <span className="overview-board-dependency">{dependency}</span>}
              <div className="overview-kanban-meta">
                <span className={'overview-board-person' + (person ? '' : ' is-unassigned')} title={names || 'Unassigned'}><i aria-hidden="true">{initials}</i><span>{embedded && people.length ? people.map((item,index)=><Fragment key={item.id}>{index>0?', ':''}<span>{item.name}</span></Fragment>) : person ? person.name + (people.length > 1 ? ' +' + (people.length-1) : '') : 'Unassigned'}</span></span>
                {task.priority !== 'NORMAL' && <span className={'overview-priority-tag priority-' + task.priority.toLowerCase()}>{task.priority[0] + task.priority.slice(1).toLowerCase()}</span>}
                {due && <span className={'overview-board-due '+urgency}><CalendarClock size={13} aria-hidden="true" />{urgency === 'today' ? 'Due today' : (urgency === 'overdue' ? 'Overdue ' : 'Due ') + parseKey(due).toLocaleDateString(undefined,{month:'short',day:'numeric'})}</span>}
                {!!task.subtasks?.length && <span className="overview-board-child-count"><GitBranch size={13} aria-hidden="true"/>{task.subtasks.length} {task.subtasks.length===1?'subtask':'subtasks'}</span>}
              </div>
            </article>
          }) : (!addAllowed || filtered) && <p>{filtered ? 'No matching tasks' : 'Drop tasks here'}</p>}
          {laneCards.length > (laneLimits[laneKey] || 20) && <button type="button" className="overview-board-more" onClick={() => setLaneLimits(prev => ({...prev,[laneKey]:(prev[laneKey] || 20)+20}))}>Show more {option.name} tasks</button>}
          </div>
          {addAllowed&&<button type="button" aria-label={'Add task in '+option.name+(bucket.label?' for '+bucket.label:'')} aria-haspopup="dialog" className="overview-board-add overview-board-add-row" onClick={()=>onCreateTask(bucket.workspace!,option.code)}><Plus size={16} aria-hidden="true"/> Add task</button>}
        </section>})}</div>}</section>
      })}</div>}
    </div>
  }

  if (embedded) return view === 'KANBAN' ? renderKanban() : view === 'CALENDAR' ? renderCalendar() : view === 'GANTT' ? renderGantt() : renderTable()

  return <section className="overview-task-view-panel" aria-label="All workspace tasks" aria-busy={loading || rangeQuery.isFetching}>
    <header className="overview-task-view-heading">
      <div className="overview-task-view-title">
        <div>
          <h2>{workspacesById.get(workspaceId)?.name || 'Workspace tasks'}</h2>
        </div>
      </div>
      <div className="overview-task-view-actions">
        <button type="button" className="overview-task-create" aria-haspopup="dialog" onClick={() => onCreateTask(createInWorkspaceId)} disabled={!createInWorkspaceId}><Plus size={16} aria-hidden="true" /> New task</button>
      </div>
    </header>
    <div className="overview-task-controlbar">
      <nav className="overview-task-view-tabs" aria-label="Task views">{(['KANBAN', 'GANTT', 'CALENDAR', 'TABLE'] as const).map(view => <button type="button" key={view} className={config.view === view ? 'selected' : ''} aria-pressed={config.view === view} onClick={() => { setExpandedDay(null); change({ view }) }}>{view === 'TABLE' ? <Table2 size={16} /> : view === 'CALENDAR' ? <CalendarDays size={16} /> : view === 'KANBAN' ? <Columns3 size={16} /> : <Clock3 size={16} />} {view[0] + view.slice(1).toLowerCase()}</button>)}</nav>
      <div className="overview-task-tools">
        <label className="overview-task-search"><Search size={16} aria-hidden="true" /><input aria-label="Search all tasks" placeholder="Search tasks…" value={config.search || ''} onChange={event => change({ search: event.target.value })} /></label>
        <button type="button" className="overview-filter-toggle" aria-expanded={filtersOpen} aria-controls="overview-task-filters" onClick={() => setFiltersOpen(open => !open)}>
          <SlidersHorizontal size={16} aria-hidden="true" /> Filters{extraFilterCount > 0 && <span>{extraFilterCount}</span>}
        </button>
      </div>
    </div>
    <div id="overview-task-filters" className="overview-task-view-toolbar" hidden={!filtersOpen}>
      <label>Status<select aria-label="Filter by status" value={statusFilter} onChange={event => change({ status: event.target.value })}><option value="ALL">All statuses</option>{!availableStatuses.some(([code]) => code === statusFilter) && statusFilter !== 'ALL' && <option value={statusFilter}>{statusFilter.replaceAll('_', ' ')}</option>}{availableStatuses.map(([code, name]) => <option key={code} value={code}>{name}</option>)}</select></label>
      <label>Priority<select aria-label="Filter by priority" value={priorityFilter} onChange={event => change({ priority: event.target.value })}><option value="ALL">All priorities</option>{['URGENT', 'HIGH', 'NORMAL', 'LOW'].map(item => <option key={item} value={item}>{item[0] + item.slice(1).toLowerCase()}</option>)}</select></label>
      <label>Assignee<select aria-label="Filter by assignee" value={assigneeFilter} onChange={event => change({ assignee: event.target.value })}><option value="ALL">Everyone</option>{!assignees.some(person => person.id === assigneeFilter) && assigneeFilter !== 'ALL' && <option value={assigneeFilter}>Selected assignee</option>}{assignees.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}</select></label>
      <label>Sort by<select aria-label="Sort tasks" value={sort} onChange={event => change({ sort: event.target.value as OverviewTaskViewConfiguration['sort'] })}><option value="UPDATED">Recently updated</option><option value="TARGET_DATE">Target date</option><option value="TITLE">Task name</option><option value="PRIORITY">Priority</option></select></label>
    </div>
    {(hasFilters||boardFiltersActive)&&<div className="overview-task-filter-feedback overview-filter-chips" aria-label="Active task filters">
      {typedSearch&&<button type="button" aria-label="Remove search filter" onClick={()=>{setSearchedText('');change({search:''})}}>Search: {typedSearch} ×</button>}
      {statusFilter!=='ALL'&&<button type="button" aria-label="Remove status filter" onClick={()=>change({status:'ALL'})}>Status: {availableStatuses.find(([code])=>code===statusFilter)?.[1]||statusFilter} ×</button>}
      {priorityFilter!=='ALL'&&<button type="button" aria-label="Remove priority filter" onClick={()=>change({priority:'ALL'})}>Priority: {priorityFilter.toLowerCase()} ×</button>}
      {assigneeFilter!=='ALL'&&<button type="button" aria-label="Remove assignee filter" onClick={()=>change({assignee:'ALL'})}>Assignee: {assignees.find(person=>person.id===assigneeFilter)?.name||'Selected'} ×</button>}
      {view==='KANBAN'&&boardDue!=='ALL'&&<button type="button" aria-label="Remove due date filter" onClick={()=>setBoardDue('ALL')}>Due: {boardDue==='TODAY'?'Today':boardDue==='UNSCHEDULED'?'No due date':'Overdue'} ×</button>}
      {view==='KANBAN'&&boardBlocked&&<button type="button" aria-label="Remove blocked filter" onClick={()=>setBoardBlocked(false)}>Blocked only ×</button>}
      <button type="button" className="overview-clear-chips" onClick={clearFilters}>Clear filters</button>
    </div>}
    {loadingResults && <p className="overview-task-view-empty overview-task-inline-status" role="status">Searching your workspaces…</p>}
    {rangeQuery.isError && <div role="alert" className="overview-task-view-error overview-task-range-error"><span>{remoteTable ? 'Could not load all matching tasks.' : 'Could not load this date range.'} Showing available results.</span><button type="button" onClick={() => void rangeQuery.refetch()}>Retry results</button></div>}
    {view==='CALENDAR'&&<div className="overview-rag-legend" aria-label="Task state colors"><span><i className="is-blocked"/>Blocked</span><span><i className="is-active"/>In progress / open</span><span><i className="is-complete"/>Completed</span></div>}
    {error && <div role="alert" className="overview-task-view-error">Some task data could not be loaded. Refresh Overview and try again.</div>}
    {loading && !tasks.length ? <p className="overview-task-view-empty" role="status">Loading tasks across your workspaces…</p> : config.view === 'CALENDAR' ? renderCalendar() : config.view === 'GANTT' ? renderGantt() : config.view === 'KANBAN' ? renderKanban() : renderTable()}
    <footer className="overview-task-view-footer"><span>{view==='KANBAN'?boardTasks.length:loadedTaskCount} {(view==='KANBAN'?boardTasks.length:loadedTaskCount) === 1 ? 'task' : 'tasks'} shown{workspaceFilter === 'ALL' ? ` · ${workspaces.length} workspaces` : ` · ${workspacesById.get(workspaceFilter)?.name || 'Workspace'}`}</span>{savePreference.isPending && <small>Saving view…</small>}</footer>
  </section>
}
