import { Link } from 'react-router-dom'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowLeft, ArrowUp, Activity, CalendarDays, ChevronDown, Circle, Copy, Ellipsis, Link2, ListChecks, Maximize2, MessageCircle, Minimize2, Paperclip, Pencil, Plus, Tag, Trash2, UserRound, X } from 'lucide-react'
import { toast } from 'sonner'
import { getApiError, http } from '../../../core/api/http'
import { homeApi, type Task, type TaskStatus, type TaskStatusOption, type TaskCheckpoint, type TaskWorkItem, type TaskTimeEntry, type TaskProgressUpdate, type TaskReviewCycle, type TaskCustomField, type TaskDependencyEdge, type TaskDeploymentAttempt, type TaskScheduleRevision, type TaskAssignmentSnapshot } from '../../home/homeService'
import { CheckpointComments } from './CheckpointComments'
import { TaskStatusPicker } from './TaskStatusPicker'
import { visibleTaskProgress } from '../../home/taskProgress'
import { taskStatusColor } from '../../home/taskStatusColors'
import { workspaceApi, type WorkspaceMember, type WorkspaceTeam } from '../../workspaces/workspaceService'
import { reportingManagerIds } from './taskAssignees'
import TaskConversationPanel from '../../chat/TaskConversationPanel'
import './TaskDetailsWorkspace.css'
import TaskCollaboratingTeams from './TaskCollaboratingTeams'
import { TaskPreviewAttachments } from './TaskAttachments'
import TaskBrdSection from './TaskBrdSection'
import { TaskBlockerBadge, TaskBlockerPanel, TaskMoreActions, useTaskBlockers } from './TaskBlockers'
import { inboxTaskPath } from '../../home/InboxPage'

type Props = {
  task: Task
  workspaceId: string
  currentUserId: string
  teams: WorkspaceTeam[]
  members: WorkspaceMember[]
  candidates: Task[]
  statuses: TaskStatus[]
  sidebarCollapsed?: boolean
  docked?: boolean
  popup?: boolean
  dark?: boolean
  workdayMinutes: number
  canManageCollaboration?: boolean
  canDeleteTasks?: boolean
  assignOnOpen?: boolean
  initialBlockerId?: string
  onClose: () => void
  onBack?: () => void
  onSaved: (task: Task) => void
  onOpenTask: (task: Task) => void
  onCreateSubtask: (parent: Task) => void
  onRefresh: () => void
  onNeedCandidates?: () => void
}

function TaskQuickIcon({ icon: Icon, label, hint, open, controls, onClick }: {
  icon: typeof Link2
  label: string
  hint: string
  open: boolean
  controls?: string
  onClick: () => void
}) {
  const hintId = useId()
  return <span className="task-quick-icon">
    <button type="button" className="task-icon-button" aria-label={label} aria-describedby={hintId}
      aria-expanded={open} aria-controls={controls} onClick={onClick}><Icon size={17} aria-hidden="true"/></button>
    <span className="task-quick-icon-hint" id={hintId} role="tooltip">{hint}</span>
  </span>
}

const priorities: Task['priority'][] = ['URGENT', 'HIGH', 'NORMAL', 'LOW']
type TimeUnit = 'minutes' | 'hours' | 'days'

function TimeAmountInput({ label, value, onChange, workdayMinutes, min = 0, placeholder, onCommit, compact = false, defaultUnit = 'minutes' }: { label: string; value: number | null; onChange?: (minutes: number | null) => void; workdayMinutes: number; min?: number; placeholder?: string; onCommit?: (minutes: number | null) => void; compact?: boolean; defaultUnit?: TimeUnit }) {
  const [unit, setUnit] = useState<TimeUnit>(defaultUnit)
  const [draftMinutes, setDraftMinutes] = useState<number | null>(value)
  useEffect(() => setDraftMinutes(value), [value])
  const factor = unit === 'days' ? workdayMinutes : unit === 'hours' ? 60 : 1
  const displayed = draftMinutes == null ? '' : String(Number((draftMinutes / factor).toFixed(2)))
  const change = (raw: string) => {
    const next = raw === '' ? null : Math.max(min, Math.round((Number(raw) || 0) * factor))
    setDraftMinutes(next)
    onChange?.(next)
  }
  return <span className={`task-duration-input ${compact ? 'compact' : ''}`}>
    <input aria-label={`${label} in ${unit}`} type="number" min={min} step={unit === 'minutes' ? 1 : 0.25} value={displayed} placeholder={placeholder || unit} onChange={event => change(event.target.value)} onBlur={() => onCommit?.(draftMinutes)}/>
    <select aria-label={`${label} unit`} title={`One workspace day equals ${workdayMinutes} working minutes`} value={unit} onChange={event => setUnit(event.target.value as TimeUnit)}><option value="minutes">Minutes</option><option value="hours">Hours</option><option value="days">Days</option></select>
  </span>
}

function initials(value: string) {
  return value.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map(part => part[0].toUpperCase()).join('') || 'U'
}

function formatDate(value: string) {
  return new Date(value).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
}

function formatTargetDate(value: string) {
  return new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

function taskStatusLabel(status: string) {
  const defaults: Record<string, string> = { TODO: 'To do', ASSIGNED: 'Assigned', IN_PROGRESS: 'In Progress', DEPLOYED: 'Deployed', TESTING: 'Testing', DONE: 'Done', CLOSED: 'Closed' }
  return defaults[status] || status.replaceAll('_', ' ')
}

function formatDuration(minutes: number | null | undefined, workdayMinutes: number) {
  if (minutes == null) return 'Not set'
  if (minutes >= workdayMinutes) return `${Number((minutes / workdayMinutes).toFixed(2))} days`
  if (minutes >= 60) return `${Number((minutes / 60).toFixed(2))} hours`
  return `${minutes} minutes`
}

function flattenTaskTree(items:Task[]):Task[] {
  const seen=new Set<string>()
  const flattened:Task[]=[]
  const visit=(rows:Task[])=>rows.forEach(item=>{
    if(seen.has(item.id))return
    seen.add(item.id)
    flattened.push(item)
    visit(item.subtasks||[])
  })
  visit(items)
  return flattened
}

function topTaskId(item:Task, byId:Map<string,Task>):string {
  let current=item
  const visited=new Set<string>()
  while(current.parent&&!visited.has(current.parent)) {
    visited.add(current.parent)
    const parent=byId.get(current.parent)
    if(!parent)break
    current=parent
  }
  return current.id
}

function replaceTaskTree(items:Task[], updated:Task):Task[] {
  return items.map(item=>item.id===updated.id?updated:{...item,subtasks:replaceTaskTree(item.subtasks||[],updated)})
}

function assignmentSummary(snapshot:TaskAssignmentSnapshot) {
  const parts:string[]=[]
  if(snapshot.team_name)parts.push(`Team: ${snapshot.team_name}`)
  if(snapshot.assignees.length)parts.push(`People: ${snapshot.assignees.map(row=>`${row.name} (${row.allocation_percent}%)`).join(', ')}`)
  if(snapshot.reviewer_ids.length)parts.push(`Reviewers: ${snapshot.reviewer_ids.map(row=>row.name).join(', ')}`)
  return parts.length?parts.join(' · '):'No team, assignees, or reviewers'
}

function apiErrorMessage(error: unknown, fallback: string) {
  const detail = (error as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail
  return typeof detail === 'string' ? detail : fallback
}

type BlockedStatusNotice = { taskTitle: string; detail: string; blockedBy: { id: string; title: string; status: string; required_action: string }[] }

function BlockedStatusDialog({ notice, candidates, statuses, onClose, onOpenTask, onUpdateStatus, onReturnToTaskList }: {
  notice: BlockedStatusNotice
  candidates: Task[]
  statuses: TaskStatus[]
  onClose: () => void
  onOpenTask: (task: Task) => void
  onUpdateStatus: (task: Task, status: string) => Promise<unknown>
  onReturnToTaskList: () => void
}) {
  const taskById = new Map(flattenTaskTree(candidates).map(task => [task.id, task]))
  const [statusOverrides, setStatusOverrides] = useState<Record<string, string>>({})
  const [updatingTaskId, setUpdatingTaskId] = useState<string | null>(null)

  return <div className="task-blocked-status-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <section className="task-blocked-status-dialog" role="alertdialog" aria-modal="true" aria-labelledby="task-blocked-status-title">
      <header><span className="task-blocked-status-icon"><Link2 size={18}/></span><button className="task-icon-button" aria-label="Close dependency notice" onClick={onClose}><X size={18}/></button></header>
      <h2 id="task-blocked-status-title">Finish dependencies before changing status</h2>
      <p><b>{notice.taskTitle}</b> is blocked. {notice.detail}</p>
      {notice.blockedBy.length > 0 ? <ul>{notice.blockedBy.map(item => {
        const dependency = taskById.get(item.id)
        const options = dependency?.available_statuses?.length ? dependency.available_statuses : statuses.map((status, position) => ({ code: status.name, name: status.name, category: status.category || 'ACTIVE' as const, color: status.color, position }))
        const currentStatus = statusOverrides[item.id] || dependency?.status || item.status
        return <li key={item.id}>
          <span><strong>{item.title}</strong><small>Current status: {taskStatusLabel(currentStatus)}</small></span>
          <div className="task-blocked-status-actions"><b>{item.required_action}</b>{dependency && <TaskStatusPicker value={currentStatus} options={options} disabled={updatingTaskId === item.id} requiresAssignee={!dependency.assignee_ids?.length} blocked={Boolean(dependency.is_blocked || dependency.is_waiting_buffer)} label={`Update status for dependency ${item.title}`} onChange={async value => { setUpdatingTaskId(item.id); try { await onUpdateStatus(dependency, value); setStatusOverrides(current => ({ ...current, [item.id]: value })) } catch { /* The parent mutation displays the relevant error or dependency notice. */ } finally { setUpdatingTaskId(null) } }}/>}<button type="button" className="task-blocked-open-task" disabled={!dependency} onClick={() => dependency && onOpenTask(dependency)}>Open task</button></div>
        </li>
      })}</ul> : <div className="task-blocked-status-buffer"><Circle size={16}/><span>Review this task’s dependency release conditions and any waiting buffer, then try again.</span></div>}
      <footer><button type="button" className="task-blocked-return" onClick={onReturnToTaskList}>Return to task list</button><button type="button" className="task-primary-button" onClick={onClose}>Got it</button></footer>
    </section>
  </div>
}

export default function TaskDetailsWorkspace({ task, workspaceId, currentUserId, teams, members, candidates, statuses, workdayMinutes, docked = false, popup = false, sidebarCollapsed, dark = false, canManageCollaboration = false, canDeleteTasks = false, assignOnOpen = false, initialBlockerId, onClose, onBack, onSaved, onOpenTask, onCreateSubtask, onRefresh, onNeedCandidates }: Props) {
  const [draft, setDraft] = useState(task)
  const queryClient = useQueryClient()
  const deleteAllowed = useQuery({queryKey:['delete-todo-permission',workspaceId,currentUserId,task.id,draft.status],
    queryFn:()=>homeApi.canDeleteTodo(task.id,workspaceId),enabled:popup&&canDeleteTasks&&draft.status==='TODO'&&!draft.completed_at&&!draft.subtasks?.length,
    retry:false,staleTime:0})
  const deleteTodo = useMutation({
    mutationFn:()=>homeApi.deleteTodo(task.id,workspaceId),
    onSuccess:()=>{
      void queryClient.invalidateQueries({queryKey:['project-planning',workspaceId]})
      toast.success('Task deleted')
      onClose()
      onRefresh()
    },
    onError:error=>{
      void deleteAllowed.refetch()
      toast.error(getApiError(error,'Could not delete the task.'))
    },
  })
  const blockers = useTaskBlockers({taskId:task.id,workspaceId,initialBlockerId,
    onDateChange:(due_at,schedule_buffer_days)=>{
      const updated={...draft,due_at,schedule_buffer_days}
      setDraft(current=>current.id===updated.id?{...current,due_at,schedule_buffer_days}:current)
      onSaved(updated)
    },
  })
  const [draftTags, setDraftTags] = useState((task.tags || []).join(', '))
  const [expanded, setExpanded] = useState(false)
  const panelRef = useRef<HTMLElement | null>(null)
  const Panel = popup ? 'dialog' : 'div'
  useLayoutEffect(() => {
    if (!docked && !popup) return
    const trigger = document.activeElement
    const panel = panelRef.current
    const dialog = popup && panel instanceof HTMLDialogElement ? panel : null
    const overflow = document.body.style.overflow
    if (dialog) {
      dialog.showModal()
      document.body.style.overflow = 'hidden'
    }
    panel?.querySelector<HTMLButtonElement>('button[aria-label="Close task details"]')?.focus({preventScroll:true})
    return () => {
      if (dialog) {
        dialog.close()
        document.body.style.overflow = overflow
      }
      if(trigger instanceof HTMLElement && trigger.isConnected)trigger.focus({preventScroll:true})
    }
  }, [docked, popup])
  const panelClass = 'task-workspace-backdrop'+(!popup && sidebarCollapsed !== undefined ? (sidebarCollapsed ? ' task-shell-nav-collapsed' : ' task-shell-nav-open') : '')+(popup?' task-workspace-popup':'')+(docked&&!expanded?' task-workspace-docked':'')+(dark?' is-dark':'')
  const resizeControl = docked&&<button type="button" className="task-icon-button task-panel-expand"
    aria-label={expanded?'Dock task details':'Expand task details'} onClick={()=>setExpanded(value=>!value)}>
    {expanded?<Minimize2 size={16} aria-hidden="true"/>:<Maximize2 size={16} aria-hidden="true"/>}
  </button>
  const [isEditing, setIsEditing] = useState(assignOnOpen)
  const [commentTargetId, setCommentTargetId] = useState<string | null>(null)
  const conversationRef = useRef<HTMLElement>(null)
  const [discussion, setDiscussion] = useState<'comments'|'activity'>('comments')
  const [activitySearch, setActivitySearch] = useState('')
  const [attachmentsOpen, setAttachmentsOpen] = useState(false)
  const attachmentsId = useId()
  const [inlineEditor, setInlineEditor] = useState<'fields'|'dependencies'|'checklist'|'description'|'schedule'|'assignee'|'priority'|'tags'|null>(null)
  const [inlineError, setInlineError] = useState('')
  const inlineRegion = useRef<HTMLElement|null>(null)
  const inlineTrigger = useRef<HTMLElement|null>(null)
  useEffect(() => {setDiscussion('comments');setActivitySearch('');setAttachmentsOpen(false);setInlineEditor(null);setInlineError('');setChecklistText('');setDependencyCandidateId('')},[task.id])
  useLayoutEffect(() => {
    if (!inlineEditor || isEditing) return
    const region=inlineRegion.current
    const selector=inlineEditor==='fields'?'.task-add-field':inlineEditor==='dependencies'?'.task-dependency-picker':inlineEditor==='assignee'?'.task-assignment-picker':null
    const disclosure=selector?region?.querySelector<HTMLDetailsElement>(selector):null
    if(disclosure)disclosure.open=true
    const field=region?.querySelector<HTMLElement>(inlineEditor==='dependencies'?'select[aria-label="Choose a task dependency"]':'input:not([type="checkbox"]):not(:disabled), select:not(:disabled), textarea')
    const target=field ?? region
    target?.scrollIntoView?.({block:'nearest'})
    target?.focus({preventScroll:true})
  },[inlineEditor,isEditing])
  const openTaskComment = (target: Task) => {
    setDiscussion('comments')
    setCommentTargetId(target.id)
    if (target.id !== task.id) onOpenTask(target)
  }
  useLayoutEffect(() => {
    if (commentTargetId !== task.id || isEditing) return
    const composer = conversationRef.current?.querySelector<HTMLTextAreaElement>('.chat-composer textarea')
    composer?.scrollIntoView?.({ block: 'nearest' })
    composer?.focus({ preventScroll: true })
    setCommentTargetId(null)
  }, [commentTargetId, task.id, isEditing, discussion])
  const assignmentPicker = useRef<HTMLDetailsElement>(null)
  const closeAssignmentPicker = (restoreFocus = false) => {
    const picker = assignmentPicker.current
    if (!picker?.open) return
    picker.open = false
    if (restoreFocus) picker.querySelector('summary')?.focus({ preventScroll: true })
  }
  useEffect(() => {
    if (!isEditing) return
    const dismissOutside = (event: PointerEvent) => {
      const picker = assignmentPicker.current
      if (picker?.open && !event.composedPath().includes(picker)) picker.open = false
    }
    document.addEventListener('pointerdown', dismissOutside, true)
    return () => document.removeEventListener('pointerdown', dismissOutside, true)
  }, [isEditing])
  const formerEditing = useRef(isEditing)
  useLayoutEffect(()=>{
    if(popup && formerEditing.current!==isEditing){
      panelRef.current?.querySelector<HTMLElement>(isEditing ? 'input[aria-label="Task title"]' : 'button[aria-label="Close task details"]')?.focus({preventScroll:true})
    }
    formerEditing.current=isEditing
  },[isEditing,popup])
  const [checklistText, setChecklistText] = useState('')
  const [commentCheckpointId, setCommentCheckpointId] = useState<string | null>(null)
  const [checkpointTitle, setCheckpointTitle] = useState('')
  const [checkpointPercent, setCheckpointPercent] = useState('25')
  const [checkpointTargetDate, setCheckpointTargetDate] = useState('')
  const [workItemTitle, setWorkItemTitle] = useState('')
  const [workItemWeight, setWorkItemWeight] = useState('25')
  const [workItemTargetDate, setWorkItemTargetDate] = useState('')
  const [workSlicePercent, setWorkSlicePercent] = useState('25')
  const [timeMinutes, setTimeMinutes] = useState('')
  const [timeNote, setTimeNote] = useState('')
  const [timeBillable, setTimeBillable] = useState(false)
  const [timeTags, setTimeTags] = useState('')
  const [timerNote, setTimerNote] = useState('')
  const [timerBillable, setTimerBillable] = useState(false)
  const [timerTags, setTimerTags] = useState('')
  const [clockTick, setClockTick] = useState(Date.now())
  const [newFieldName, setNewFieldName] = useState('')
  const [newFieldType, setNewFieldType] = useState<TaskCustomField['field_type']>('TEXT')
  const [newFieldOptions, setNewFieldOptions] = useState('')
  const [editingFieldId, setEditingFieldId] = useState<string|null>(null)
  const [editingFieldName, setEditingFieldName] = useState('')
  const [editingFieldType, setEditingFieldType] = useState<TaskCustomField['field_type']>('TEXT')
  const [editingFieldOptions, setEditingFieldOptions] = useState('')
  const [dependencyScope,setDependencyScope]=useState<'RELATED'|'WORKSPACE'>('RELATED')
  const [dependencyKind,setDependencyKind]=useState<'ALL'|'TASK'|'SUBTASK'>('ALL')
  const [dependencyTaskType,setDependencyTaskType]=useState<'ALL'|'TASK'|'MILESTONE'|'FORM_RESPONSE'|'MEETING_NOTE'>('ALL')
  const [dependencyCandidateId,setDependencyCandidateId]=useState('')
  const [blockedStatusNotice,setBlockedStatusNotice]=useState<BlockedStatusNotice|null>(null)
  const [deploymentOutcome, setDeploymentOutcome] = useState<TaskDeploymentAttempt['outcome']>('SUCCEEDED')
  const [deploymentEnvironment, setDeploymentEnvironment] = useState('')
  const [deploymentVersion, setDeploymentVersion] = useState('')
  const [deploymentNote, setDeploymentNote] = useState('')
  const [progressPercent, setProgressPercent] = useState(String(task.progress_percent ?? 0))
  const [progressNote, setProgressNote] = useState('')
  const [reviewNote, setReviewNote] = useState('')



  useEffect(() => { setIsEditing(assignOnOpen);setDraftTags((task.tags || []).join(', ')) }, [task.id, assignOnOpen])
  useLayoutEffect(() => {
    if (!assignOnOpen || !assignmentPicker.current) return
    assignmentPicker.current.open = true
    assignmentPicker.current.querySelector('summary')?.focus()
  }, [task.id, assignOnOpen])
  useEffect(() => {
    // Progress updates publish a new task snapshot without saving the form.
    // Keep local edits while refreshing progress for the same open task.
    setDraft(current => (isEditing || inlineEditor) && current.id === task.id
      ? { ...current, progress_percent: task.progress_percent, progress_breakdown: task.progress_breakdown, subtasks: task.subtasks }
      : task)
  }, [task, isEditing])
  useEffect(() => { setProgressPercent(String(task.progress_percent ?? 0)) }, [task.id, task.progress_percent])
  useEffect(() => {
    if (draft.assignee_ids.length !== 1) return
    const assigneeId = draft.assignee_ids[0]
    const currentAllocation = draft.assignee_allocations?.find(row => row.user_id === assigneeId)?.allocation_percent
    if (draft.assignee_allocations?.length === 1 && currentAllocation === 100) return
    setDraft(current => current.assignee_ids.length === 1
      ? { ...current, assignee_allocations: [{ user_id: current.assignee_ids[0], allocation_percent: 100 }] }
      : current)
  }, [draft.assignee_ids])
  useEffect(() => {
    if(popup)return
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog.task-create-dialog[open], dialog.task-attachment-preview[open]')) onClose() }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [onClose,popup])
  const needsDependencies = isEditing || inlineEditor === 'dependencies'
  useEffect(()=>{
    if(needsDependencies)onNeedCandidates?.()
  },[needsDependencies,onNeedCandidates])
  const checkpoints = useQuery({ queryKey: ['home-task-checkpoints', task.id], queryFn: () => homeApi.checkpoints(task.id), enabled: isEditing })
  const workItems = useQuery({ queryKey: ['home-task-work-items', task.id], queryFn: () => homeApi.workItems(task.id, workspaceId) })
  const timeEntries = useQuery({ queryKey: ['home-task-time-entries', task.id], queryFn: () => homeApi.timeEntries(task.id) })
  const activity = useQuery({ queryKey: ['task-popup-activity', workspaceId, task.id],
    queryFn: () => homeApi.taskActivity(task.id, workspaceId), enabled: !isEditing && discussion==='activity',
    retry:false, refetchInterval:15000 })
  const taskTimer = useQuery({ queryKey: ['home-task-timer', task.id], queryFn: () => homeApi.taskTimer(task.id), refetchInterval: 15000 })
  const customFields = useQuery({ queryKey: ['home-task-custom-fields', task.id], queryFn: () => homeApi.customFields(task.id), enabled: isEditing || inlineEditor === 'fields' })
  const dependencyEdges = useQuery({ queryKey: ['home-task-dependency-edges', task.id], queryFn: () => homeApi.dependencyEdges(task.id), enabled: needsDependencies })
  const deployments = useQuery({ queryKey: ['home-task-deployments', task.id], queryFn: () => homeApi.deployments(task.id), enabled: isEditing })
  const scheduleRevisions = useQuery({ queryKey: ['home-task-schedule-revisions', task.id], queryFn: () => homeApi.scheduleRevisions(task.id), enabled: isEditing })
  const assignmentHistory = useQuery({ queryKey: ['home-task-assignment-history', task.id], queryFn: () => homeApi.assignmentHistory(task.id), enabled: isEditing })
  useEffect(() => {
    if (!taskTimer.data) return
    const interval = window.setInterval(() => setClockTick(Date.now()), 1000)
    return () => window.clearInterval(interval)
  }, [taskTimer.data?.id])
  const progressUpdates = useQuery({ queryKey: ['home-task-progress-updates', task.id], queryFn: () => homeApi.progressUpdates(task.id), enabled: isEditing })
  const reviews = useQuery({ queryKey: ['home-task-reviews', task.id], queryFn: () => homeApi.reviews(task.id), enabled: isEditing })
  const selectedTeam = teams.find(team => team.id === draft.team_id)
  const teamMembers = useQuery({
    queryKey: ['workspace-team-members', selectedTeam?.workspace, selectedTeam?.id],
    queryFn: () => workspaceApi.teamMembers(selectedTeam!.workspace, selectedTeam!.id),
    enabled: Boolean(selectedTeam) && (isEditing || inlineEditor === 'assignee'),
  })
  const save = useMutation({
    mutationFn: async () => {
      const updated=await homeApi.updateTask({ ...draft, agent_assignee_ids: [], agent_assignee_allocations: [] })
      if(draft.dependency_ids?.length)await homeApi.reorderDependencyEdges(task.id,draft.dependency_ids)
      return updated
    },
    onSuccess: async updated => {
      setDraft(updated)
      setDraftTags((updated.tags||[]).join(', '))
      setIsEditing(false)
      onSaved(updated)
      await queryClient.invalidateQueries({ queryKey: ['home-task-schedule-revisions', task.id] })
      await queryClient.invalidateQueries({ queryKey: ['home-task-assignment-history', task.id] })
      await queryClient.invalidateQueries({ queryKey: ['home-task-dependency-edges', task.id] })
      await queryClient.invalidateQueries({ queryKey: ['home-tasks'] })
      await queryClient.invalidateQueries({ queryKey: ['task-popup-activity', workspaceId, task.id] })
      toast.success('Task updated')
    },
    onError: error => toast.error(apiErrorMessage(error, 'Could not save task changes. Please try again.')),
  })
  const addCheckpoint = useMutation({
    mutationFn: () => homeApi.addCheckpoint(task.id, { sequence: (checkpoints.data?.length || 0) + 1, target_percent: Number(checkpointPercent), title: checkpointTitle.trim(), target_at: checkpointTargetDate ? new Date(`${checkpointTargetDate}T12:00:00`).toISOString() : null }),
    onSuccess: async () => { setCheckpointTitle(''); setCheckpointTargetDate(''); await queryClient.invalidateQueries({ queryKey: ['home-task-checkpoints', task.id] }); toast.success('Checkpoint added') },
    onError: () => toast.error('Could not add checkpoint.')
  })
  const updateCheckpoint = useMutation({
    mutationFn: ({ checkpointId, target_at }: { checkpointId:string; target_at:string|null }) => homeApi.updateCheckpoint(task.id, checkpointId, { target_at }),
    onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: ['home-task-checkpoints', task.id] }); toast.success('Checkpoint date updated') },
    onError: () => toast.error('Could not update the checkpoint date.'),
  })
  const addWorkItem = useMutation({
    mutationFn: () => homeApi.addWorkItem(task.id, { sequence: (workItems.data?.results.length || 0) + 1, title: workItemTitle.trim(), weight_percent: Number(workItemWeight), target_at: workItemTargetDate ? new Date(`${workItemTargetDate}T12:00:00`).toISOString() : null }),
    onSuccess: async result => { setWorkItemTitle(''); setWorkItemTargetDate(''); setDraft(current => ({ ...current, progress_percent: result.progress_percent })); onSaved({ ...task, progress_percent: result.progress_percent }); await queryClient.invalidateQueries({ queryKey: ['home-task-work-items', task.id] }); await queryClient.invalidateQueries({ queryKey: ['home-task-progress-updates', task.id] }); await queryClient.invalidateQueries({ queryKey: ['home-tasks'] }); toast.success('Weighted work item added') },
    onError: (error:any) => toast.error(error?.response?.data?.weight_percent?.[0]||error?.response?.data?.work_items?.[0]||'Could not add this weighted work item.'),
  })
  const updateWorkItem = useMutation({
    mutationFn: ({ item, change }: { item:TaskWorkItem; change:Partial<Pick<TaskWorkItem,'title'|'weight_percent'|'target_at'|'is_completed'>> }) => homeApi.updateWorkItem(task.id, item.id, change, workspaceId),
    onSuccess: async result => { queryClient.setQueryData<Awaited<ReturnType<typeof homeApi.workItems>>>(['home-task-work-items', task.id], current => current && ({ ...current, progress_percent: result.progress_percent, planned_percent: result.planned_percent, results: current.results.map(item => item.id === result.work_item.id ? result.work_item : item) })); setDraft(current => ({ ...current, progress_percent: result.progress_percent })); onSaved({ ...task, progress_percent: result.progress_percent }); await queryClient.invalidateQueries({ queryKey: ['home-task-work-items', task.id] }); await queryClient.invalidateQueries({ queryKey: ['home-task-progress-updates', task.id] }); await queryClient.invalidateQueries({ queryKey: ['home-tasks'] }); toast.success('Work plan updated') },
    onError: (error:any) => toast.error(error?.response?.data?.detail||error?.response?.data?.weight_percent?.[0]||'Could not update this work item.'),
  })
  const generateWorkPlan = useMutation({
    mutationFn: () => {
      const startDate = draft.planned_start_date || draft.planned_start_at?.slice(0, 10)
      const endDate = draft.forecast_end_at?.slice(0, 10) || draft.due_at?.slice(0, 10)
      return homeApi.generateWorkPlan(task.id, { slice_percent: Number(workSlicePercent), ...(startDate && endDate ? { start_date: startDate, end_date: endDate } : {}) })
    },
    onSuccess: async result => {
      await queryClient.invalidateQueries({ queryKey: ['home-task-work-items', task.id] })
      await queryClient.invalidateQueries({ queryKey: ['home-tasks'] })
      toast.success(`${result.results.length} work slices created`)
    },
    onError: (error:any) => toast.error(error?.response?.data?.work_items?.[0] || error?.response?.data?.end_date?.[0] || 'Could not generate the sprint plan.'),
  })
  const logTime = useMutation({
    mutationFn: () => homeApi.addTimeEntry(task.id, { duration_minutes: Number(timeMinutes), note: timeNote.trim(), is_billable: timeBillable, tags: timeTags.split(',').map(tag=>tag.trim()).filter(Boolean) }),
    onSuccess: async () => { setTimeMinutes(''); setTimeNote(''); setTimeBillable(false); setTimeTags(''); await queryClient.invalidateQueries({ queryKey: ['home-task-time-entries', task.id] }); await queryClient.invalidateQueries({ queryKey: ['workspace-timesheet'] }); toast.success('Time logged') },
    onError: () => toast.error('Could not log time.')
  })
  const startTimer = useMutation({
    mutationFn: () => homeApi.startTaskTimer(task.id, { note:timerNote.trim(), is_billable:timerBillable, tags:timerTags.split(',').map(tag=>tag.trim()).filter(Boolean) }),
    onSuccess: async () => { setTimerNote(''); setTimerBillable(false); setTimerTags(''); await queryClient.invalidateQueries({ queryKey: ['home-task-timer'] }); toast.success('Timer started') },
    onError: () => toast.error('Stop your other active task timer before starting this one.'),
  })
  const stopTimer = useMutation({
    mutationFn: () => homeApi.stopTaskTimer(task.id),
    onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: ['home-task-timer'] }); await queryClient.invalidateQueries({ queryKey: ['home-task-time-entries', task.id] }); await queryClient.invalidateQueries({ queryKey: ['workspace-timesheet'] }); toast.success('Time entry saved') },
    onError: () => toast.error('Could not stop the timer.'),
  })
  const createField = useMutation({
    mutationFn: () => homeApi.createTaskField({ name: newFieldName.trim(), field_type: newFieldType, options: newFieldType === 'DROPDOWN' ? newFieldOptions.split(',').map(option => option.trim()).filter(Boolean) : [] }),
    onSuccess: async () => { setNewFieldName(''); setNewFieldOptions(''); await queryClient.invalidateQueries({ queryKey: ['home-task-custom-fields', task.id] }); toast.success('Custom field added') },
    onError: () => toast.error('Could not create this field. Check its name and options.'),
  })
  const updateFieldDefinition = useMutation({
    mutationFn: () => homeApi.updateTaskField(editingFieldId!, { name: editingFieldName.trim(), field_type: editingFieldType, options: editingFieldType === 'DROPDOWN' ? editingFieldOptions.split(',').map(option => option.trim()).filter(Boolean) : [] }),
    onSuccess: async () => { setEditingFieldId(null); await queryClient.invalidateQueries({ queryKey: ['home-task-custom-fields', task.id] }); toast.success('Custom field updated') },
    onError: error => toast.error(apiErrorMessage(error, 'Could not update this field. Check its name, options, and saved values.')),
  })
  const deleteFieldDefinition = useMutation({
    mutationFn: (fieldId:string) => homeApi.deleteTaskField(fieldId),
    onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: ['home-task-custom-fields', task.id] }); toast.success('Custom field removed from this workspace') },
    onError: error => toast.error(apiErrorMessage(error, 'Could not remove this field. Only workspace admins can manage shared fields.')),
  })
  const saveCustomField = useMutation({
    mutationFn: ({ fieldId, value }: { fieldId: string; value: TaskCustomField['value'] }) => homeApi.setCustomField(task.id, fieldId, value),
    onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: ['home-task-custom-fields', task.id] }); toast.success('Field updated') },
    onError: () => toast.error('This value does not match the custom field type.'),
  })
  const saveDependencyEdge = useMutation({
    mutationFn: (edge:TaskDependencyEdge) => homeApi.saveDependencyEdge(task.id, { predecessor_id:edge.predecessor_id, relation_type:edge.relation_type, release_condition:edge.release_condition, buffer_override_minutes:edge.buffer_override_minutes }),
    onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: ['home-task-dependency-edges', task.id] }); await queryClient.invalidateQueries({ queryKey: ['home-task-schedule-revisions', task.id] }); await queryClient.invalidateQueries({ queryKey: ['home-tasks'] }); onRefresh(); toast.success('Dependency rule saved') },
    onError: () => toast.error('Could not save the dependency rule. Check access and cycle rules.'),
  })
  const removeDependency = useMutation({
    mutationFn: (predecessorId:string) => homeApi.removeDependencyEdge(task.id, predecessorId),
    onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: ['home-task-dependency-edges', task.id] }); await queryClient.invalidateQueries({ queryKey: ['home-task-schedule-revisions', task.id] }); await queryClient.invalidateQueries({ queryKey: ['home-tasks'] }); onRefresh(); toast.success('Dependency removed') },
    onError: () => toast.error('Could not remove this dependency.'),
  })
  const recordDeployment = useMutation({
    mutationFn: () => homeApi.recordDeployment(task.id, { outcome:deploymentOutcome, environment:deploymentEnvironment.trim(), version:deploymentVersion.trim(), note:deploymentNote.trim() }),
    onSuccess: async () => { setDeploymentNote(''); await queryClient.invalidateQueries({ queryKey: ['home-task-deployments', task.id] }); await queryClient.invalidateQueries({ queryKey: ['home-task-schedule-revisions', task.id] }); await queryClient.invalidateQueries({ queryKey: ['home-tasks'] }); onRefresh(); toast.success('Deployment outcome recorded') },
    onError: () => toast.error('Only a workspace owner or admin can record deployment results.'),
  })
  const updateProgress = useMutation({
    mutationFn: () => homeApi.addProgressUpdate(task.id, { progress_percent: Number(progressPercent), note: progressNote.trim() }),
    onSuccess: async update => {
      setProgressNote('')
      setDraft(current => ({ ...current, progress_percent: update.progress_percent }))
      onSaved({ ...task, progress_percent: update.progress_percent })
      await queryClient.invalidateQueries({ queryKey: ['home-task-progress-updates', task.id] })
      toast.success('Progress update recorded')
    },
    onError: error => toast.error(apiErrorMessage(error, 'Could not record this progress update. Add a note and try again.')),
  })
  const requestReview = useMutation({
    mutationFn: () => homeApi.requestReview(task.id),
    onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: ['home-task-reviews', task.id] }); toast.success('Review requested') },
    onError: error => toast.error(apiErrorMessage(error, 'Could not request review. Check the review policy and active reviewers.')),
  })
  const decideReview = useMutation({
    mutationFn: ({ cycle, decision }: { cycle: string; decision: 'APPROVE'|'CHANGES_REQUESTED' }) => homeApi.reviewDecision(task.id, cycle, decision, reviewNote.trim()),
    onSuccess: async () => { setReviewNote(''); await queryClient.invalidateQueries({ queryKey: ['home-task-reviews', task.id] }); await queryClient.invalidateQueries({ queryKey: ['home-task-schedule-revisions', task.id] }); await queryClient.invalidateQueries({ queryKey: ['home-tasks'] }); onRefresh(); toast.success('Review decision recorded') },
    onError: () => toast.error('Could not submit this review decision.'),
  })
  const changeTaskStatus = useMutation({
    mutationFn: ({target,status}:{target:Task;status:string}) => homeApi.updateTaskStatus(target.id,status,target.workspace_id||workspaceId),
    onSuccess: async (updated,{target}) => {
      setDraft(current=>target.id===current.id
        ? {...current,status:updated.status,completed_at:updated.completed_at,progress_percent:updated.progress_percent??current.progress_percent,available_statuses:updated.available_statuses??current.available_statuses,is_blocked:updated.is_blocked,readiness_state:updated.readiness_state,ready_at:updated.ready_at,forecast_start_at:updated.forecast_start_at,forecast_end_at:updated.forecast_end_at}
        : {...current,subtasks:replaceTaskTree(current.subtasks||[],updated)})
      onSaved(updated)
      await Promise.all([
        queryClient.invalidateQueries({queryKey:['home-tasks']}),
        queryClient.invalidateQueries({queryKey:['home-task-schedule-revisions',target.id]}),
        queryClient.invalidateQueries({queryKey:['task-popup-activity',workspaceId,target.id]}),
      ])
      toast.success(`${target.title} status updated`)
    },
    onError: (error,{target}) => {
      const response=error as {response?:{status?:number;data?:{detail?:unknown;blocked_by?:{id:string;title:string;status:string;required_action:string}[]}}}
      if(response.response?.status===409||response.response?.data?.blocked_by){
        const detail=typeof response.response?.data?.detail==='string'?response.response.data.detail:'This task cannot move forward until its dependency requirements are met.'
        setBlockedStatusNotice({taskTitle:target.title,detail,blockedBy:response.response?.data?.blocked_by||[]})
        return
      }
      toast.error(apiErrorMessage(error,'Could not update this task status.'))
    },
  })

  const statusOptions = useMemo(() => {
    const configured = draft.available_statuses?.length ? draft.available_statuses : statuses.map((item, position) => ({ code: item.name, name: item.name, category: 'ACTIVE' as const, color: item.color, position }))
    const all = configured.length ? configured : [
      { code: 'TODO', name: 'To do', category: 'NOT_STARTED' as const, color: '#858b98', position: 0 },
      { code: 'IN_PROGRESS', name: 'In progress', category: 'ACTIVE' as const, color: '#3978e5', position: 1 },
      { code: 'DONE', name: 'Done', category: 'DONE' as const, color: '#23a179', position: 2 },
    ]
    if (!all.some(option => option.code === draft.status)) return [{ code: draft.status, name: draft.status.replaceAll('_', ' '), category: 'ACTIVE' as const, color: '#6654d9', position: -1 }, ...all]
    return all
  }, [draft.available_statuses, draft.status, statuses])

  const assignedMembers = members.filter(member => draft.assignee_ids.includes(member.user_id))
  const assigneeAllocations = draft.assignee_allocations || []
  const allocationTotal = assigneeAllocations.reduce((sum, row) => sum + row.allocation_percent, 0)
  const allocationsValid = assignedMembers.length === assigneeAllocations.length && (!assignedMembers.length || allocationTotal === 100)
  const accountabilityRequired=assignedMembers.length>0&&!draft.accountable_person_id
  const selectedReviewers = members.filter(member => (draft.reviewer_ids || []).includes(member.user_id))
  const teamMemberIds = new Set((teamMembers.data || []).filter(member => member.state === 'ACTIVE').map(member => member.user_id))
  const outsideTeamIds = selectedTeam ? [...draft.assignee_ids, ...(draft.reviewer_ids || [])].filter((id, index, all) => all.indexOf(id) === index && !teamMemberIds.has(id)) : []
  const selectableMembers = selectedTeam ? members.filter(member => teamMemberIds.has(member.user_id) || draft.assignee_ids.includes(member.user_id) || (draft.reviewer_ids || []).includes(member.user_id)) : members
  const blockedAssignees = reportingManagerIds(members,currentUserId)
  const selectableAssignees = selectableMembers.filter(member => !blockedAssignees.has(member.user_id) || task.assignee_ids.includes(member.user_id))
  const currentMember = members.find(member => member.user_id === currentUserId)
  const dependencyCandidates=useMemo(()=>{
    const flat=flattenTaskTree(candidates)
    const byId=new Map(flat.map(item=>[item.id,item]))
    const current=byId.get(task.id)||task
    const currentRoot=topTaskId(current,byId)
    const currentLists=new Set([current.work_list,...(current.list_ids||[])].filter((id):id is string=>Boolean(id)))
    return flat.filter(candidate=>{
      if(candidate.id===task.id)return false
      const candidateLists=[candidate.work_list,...(candidate.list_ids||[])].filter(Boolean)
      const sharesList=candidateLists.some(id=>currentLists.has(id as string))
      const sharesHierarchy=topTaskId(candidate,byId)===currentRoot
      if(dependencyScope==='RELATED'&&!sharesList&&!sharesHierarchy)return false
      if(dependencyKind==='TASK'&&candidate.parent)return false
      if(dependencyKind==='SUBTASK'&&!candidate.parent)return false
      if(dependencyTaskType!=='ALL'&&(candidate.task_type||'TASK')!==dependencyTaskType)return false
      return true
    })
  },[candidates,task,dependencyScope,dependencyKind,dependencyTaskType])
  const candidatesById=useMemo(()=>new Map(flattenTaskTree(candidates).map(item=>[item.id,item])),[candidates])
  const linkedDependencies=useMemo(()=> (draft.dependency_ids||[]).map(id=>candidatesById.get(id)).filter((item):item is Task=>Boolean(item)),[draft.dependency_ids,candidatesById])
  const update = <K extends keyof Task>(key: K, value: Task[K]) => setDraft(current => ({ ...current, [key]: value }))
  const updateDueDate = (value: string) => update('due_at', value ? new Date(`${value}T12:00:00`).toISOString() : null)
  const updateChecklist = (index: number) => update('checklist', (draft.checklist || []).map((item, itemIndex) => itemIndex === index ? { ...item, done: !item.done } : item))
  const addChecklistItem = () => {
    const value = checklistText.trim()
    if (!value) return
    update('checklist', [...(draft.checklist || []), { text: value, done: false }])
    setChecklistText('')
  }
  const reportingManager = (ids: string[]) => {
    const activeMembers = members.filter(member => member.state === 'ACTIVE')
    const reports = ids.map(id => activeMembers.find(member => member.user_id === id))
    const managerId = reports[0]?.manager_id
    if (!managerId || !reports.every(member => member?.manager_id === managerId)) return undefined
    return activeMembers.find(member => member.user_id === managerId)
  }
  const automaticAccountability = (ids: string[]) => {
    const manager = reportingManager(ids)
    return {
      accountable_person_id: manager?.user_id ?? null,
      accountable_person_name: manager ? manager.full_name || manager.email : null,
      accountability_source: manager ? 'MANAGER' as const : 'NONE' as const,
    }
  }
  const automaticManager = reportingManager(draft.assignee_ids)
  const automaticManagerName = automaticManager?.full_name || automaticManager?.email
  const toggleAssignee = (id: string) => setDraft(current => {
    const assignee_ids = current.assignee_ids.includes(id) ? current.assignee_ids.filter(currentId => currentId !== id) : [...current.assignee_ids, id]
    const base=assignee_ids.length?Math.floor(100/assignee_ids.length):0, remainder=assignee_ids.length?100%assignee_ids.length:0
    const accountability=current.accountability_source==='MANUAL'?{}:automaticAccountability(assignee_ids)
    return { ...current, ...accountability, status: assignee_ids.length ? current.status : task.status, assignee_ids, assignee_allocations: assignee_ids.map((user_id, index) => ({ user_id, allocation_percent: base + (index < remainder ? 1 : 0) })), agent_assignee_ids: [], agent_assignee_allocations: [] }
  })
  const setAccountablePerson=(userId:string)=>setDraft(current=>{
    if(userId){const member=members.find(item=>item.user_id===userId);return {...current,accountable_person_id:userId,accountable_person_name:member?.full_name||member?.email||null,accountability_source:'MANUAL',accountability_mode_changed:true}}
    return {...current,...automaticAccountability(current.assignee_ids),accountability_mode_changed:true}
  })
  const updateAssigneeAllocation = (userId: string, allocationPercent: number) => update('assignee_allocations', assigneeAllocations.map(row => row.user_id === userId ? { ...row, allocation_percent: allocationPercent } : row))
  const toggleReviewer = (id: string) => setDraft(current => ({ ...current, reviewer_ids: (current.reviewer_ids || []).includes(id) ? (current.reviewer_ids || []).filter(currentId => currentId !== id) : [...(current.reviewer_ids || []), id] }))
  const toggleDependency = (id: string) => update('dependency_ids', (draft.dependency_ids || []).includes(id) ? (draft.dependency_ids || []).filter(current => current !== id) : [...(draft.dependency_ids || []), id])
  const moveDependency = (id:string,delta:-1|1) => setDraft(current=>{
    const ids=[...(current.dependency_ids||[])],index=ids.indexOf(id),next=index+delta
    if(index<0||next<0||next>=ids.length)return current
    ;[ids[index],ids[next]]=[ids[next],ids[index]]
    return {...current,dependency_ids:ids}
  })
  const copyTaskId = async () => {
    try {
      await navigator.clipboard.writeText(task.id)
      toast.success('Task ID copied')
    } catch {
      toast.error('Clipboard access is unavailable in this browser.')
    }
  }


  const copyTaskLink = async () => {
    try {
      await navigator.clipboard.writeText(new URL(inboxTaskPath(task.id, workspaceId), window.location.origin).href)
      toast.success('Task link copied. Existing access still applies.')
    } catch { toast.error('Clipboard access is unavailable in this browser.') }
  }
  const minutesLogged = (timeEntries.data ?? []).reduce((sum, entry) => sum + entry.duration_minutes, 0)
  const timeActivity = (timeEntries.data ?? []).map(entry => {
    const who = members.find(member => member.user_id === entry.user_id)
    return {id: 'time:'+entry.id,label:'Time logged',details:entry.duration_minutes+' min',
      actor_name:who?.full_name || (entry.user_id === currentUserId ? 'You' : 'Workspace member'), created_at:entry.created_at}
  })
  const activityTerm = activitySearch.trim().toLowerCase()
  const events = [...(activity.data ?? []), ...timeActivity].filter(event =>
    !activityTerm || [event.label,event.actor_name,event.details].join(' ').toLowerCase().includes(activityTerm),
  ).sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at))
  type InlineTarget = NonNullable<typeof inlineEditor>
  const inlineSave = useMutation({
    mutationFn: async ({ target, changes }: { target: InlineTarget; changes: Partial<Task> }) => {
      const updated=(await http.patch<Task>('/home/tasks/'+task.id+'/', changes, {headers:{'X-Workspace-ID':workspaceId}})).data
      if (target==='dependencies' && changes.dependency_ids?.length) {
        try { await homeApi.reorderDependencyEdges(task.id, changes.dependency_ids) }
        catch { toast.error('Dependency links saved, but their order could not be updated.') }
      }
      return updated
    },
    onSuccess: updated => {
      setDraft(updated);setInlineError('');setInlineEditor(null);setChecklistText('')
      onSaved(updated)
      for (const key of ['home-task-dependency-edges','home-task-schedule-revisions','home-task-assignment-history'] as const) {
        void queryClient.invalidateQueries({queryKey:[key,task.id]})
      }
      void queryClient.invalidateQueries({queryKey:['task-popup-activity',workspaceId,task.id]})
      inlineTrigger.current?.focus({preventScroll:true})
    },
    onError: error=>setInlineError(apiErrorMessage(error,'Could not save this change. Please try again.')),
  })
  function closeInline() {
    if (inlineSave.isPending) return
    setDraft(task);setDraftTags((task.tags||[]).join(', '));setChecklistText('');setDependencyCandidateId('')
    setInlineEditor(null);setInlineError('');inlineTrigger.current?.focus({preventScroll:true})
  }
  function openInline(target: InlineTarget) {
    if (inlineSave.isPending) return
    if (inlineEditor===target) {closeInline();return}
    inlineTrigger.current=document.activeElement instanceof HTMLElement?document.activeElement:null
    setDraft(task);setDraftTags((task.tags||[]).join(', '));setChecklistText('');setDependencyCandidateId('')
    setInlineEditor(target);setInlineError('')
  }
  const dependencyListLocked = dependencyEdges.isPending || dependencyEdges.isError ||
    (dependencyEdges.data??[]).some(edge=>!(task.dependency_ids??[]).includes(edge.predecessor_id))
  const saveInline = (target: InlineTarget) => {
    if (target==='dependencies' && dependencyListLocked) return
    const changes: Partial<Task> =
      target==='description'?{description:draft.description} :
      target==='checklist'?{checklist:[...(draft.checklist||[]),...(checklistText.trim()?[{text:checklistText.trim(),done:false}]:[])]} :
      target==='dependencies'?{dependency_ids:draft.dependency_ids||[]} :
      target==='priority'?{priority:draft.priority} :
      target==='tags'?{tags:draft.tags||[]} :
      target==='schedule'?draft.scheduled_work_days
        ? {planned_start_date:draft.planned_start_date||null,scheduled_work_days:draft.scheduled_work_days}
        : {due_at:draft.due_at} :
      target==='assignee'?{team_id:draft.team_id, assignee_ids:draft.assignee_ids, assignee_allocations:draft.assignee_allocations,
        agent_assignee_ids:draft.agent_assignee_ids, agent_assignee_allocations:draft.agent_assignee_allocations} : {}
    setInlineError('');inlineSave.mutate({target,changes})
  }
  const customFieldEditor = <div className="task-detail-section task-custom-fields">
            <header><h2>Custom fields</h2><span>{customFields.data?.length || 0}</span></header>
            {(customFields.data || []).map(field => <div className="task-custom-field-row" key={field.id}>
              {editingFieldId === field.id ? <form className="task-custom-field-editor" onSubmit={event=>{event.preventDefault();if(editingFieldName.trim()&&(editingFieldType!=='DROPDOWN'||editingFieldOptions.trim()))updateFieldDefinition.mutate()}}>
                <input aria-label="Edit custom field name" value={editingFieldName} onChange={event=>setEditingFieldName(event.target.value)} placeholder="Field name"/>
                <select aria-label="Edit custom field type" value={editingFieldType} onChange={event=>setEditingFieldType(event.target.value as TaskCustomField['field_type'])}><option value="TEXT">Text</option><option value="NUMBER">Number</option><option value="DATE">Date</option><option value="DROPDOWN">Dropdown</option><option value="CHECKBOX">Checkbox</option></select>
                {editingFieldType==='DROPDOWN'&&<input aria-label="Edit custom field options" value={editingFieldOptions} onChange={event=>setEditingFieldOptions(event.target.value)} placeholder="Options, separated by commas"/>}
                <button type="submit" className="task-secondary-button" disabled={!editingFieldName.trim()||updateFieldDefinition.isPending||(editingFieldType==='DROPDOWN'&&!editingFieldOptions.trim())}>{updateFieldDefinition.isPending?'Saving…':'Save field'}</button>
                <button type="button" className="task-icon-button" onClick={()=>setEditingFieldId(null)}>Cancel</button>
                {(field.field_type!==editingFieldType|| (field.field_type==='DROPDOWN'&&field.options.join(', ')!==editingFieldOptions))&&<small>Saved values on other tasks must match the new type or dropdown options.</small>}
              </form> : <>
                <label className="task-property"><span>{field.name}</span>{field.field_type === 'CHECKBOX' ? <input aria-label={field.name} type="checkbox" checked={field.value === true} onChange={event => saveCustomField.mutate({ fieldId: field.id, value: event.target.checked })}/> : field.field_type === 'DROPDOWN' ? <select aria-label={field.name} value={String(field.value ?? '')} onChange={event => saveCustomField.mutate({ fieldId: field.id, value: event.target.value || null })}><option value="">Select…</option>{field.options.map(option => <option key={option} value={option}>{option}</option>)}</select> : <input aria-label={field.name} type={field.field_type === 'NUMBER' ? 'number' : field.field_type === 'DATE' ? 'date' : 'text'} defaultValue={field.value == null ? '' : String(field.value)} onBlur={event => { const raw = event.target.value; const value = raw === '' ? null : field.field_type === 'NUMBER' ? Number(raw) : raw; if (value !== field.value) saveCustomField.mutate({ fieldId: field.id, value }) }}/>}</label>
                <div className="task-custom-field-actions"><button type="button" className="task-icon-button" aria-label={`Edit ${field.name}`} title="Edit field" onClick={()=>{setEditingFieldId(field.id);setEditingFieldName(field.name);setEditingFieldType(field.field_type);setEditingFieldOptions(field.options.join(', '))}}><Pencil size={15}/></button><button type="button" className="task-icon-button danger" aria-label={`Remove ${field.name}`} title="Remove field" onClick={()=>{if(window.confirm(`Remove “${field.name}” from this workspace? Its saved values on all tasks will also be deleted.`))deleteFieldDefinition.mutate(field.id)}} disabled={deleteFieldDefinition.isPending}><Trash2 size={15}/></button></div>
              </>}
            </div>)}
            <details className="task-add-field"><summary><Plus size={15}/> Add fields</summary><form onSubmit={event => { event.preventDefault(); if (newFieldName.trim()) createField.mutate() }}><input aria-label="New custom field name" placeholder="Field name" value={newFieldName} onChange={event => setNewFieldName(event.target.value)}/><select aria-label="New custom field type" value={newFieldType} onChange={event => setNewFieldType(event.target.value as TaskCustomField['field_type'])}><option value="TEXT">Text</option><option value="NUMBER">Number</option><option value="DATE">Date</option><option value="DROPDOWN">Dropdown</option><option value="CHECKBOX">Checkbox</option></select>{newFieldType === 'DROPDOWN' && <input aria-label="Custom field options" placeholder="Options, separated by commas" value={newFieldOptions} onChange={event => setNewFieldOptions(event.target.value)}/>}<button type="submit" className="task-secondary-button" disabled={!newFieldName.trim() || createField.isPending || (newFieldType === 'DROPDOWN' && !newFieldOptions.trim())}>{createField.isPending ? 'Adding…' : 'Add field'}</button></form></details>
          </div>
  const assignmentEditor = <div className="task-assignment-property"><span><UserRound size={16}/> Assign</span><details ref={assignmentPicker} className="task-assignment-picker" onKeyDown={event => {
              if (event.key === 'Escape' && event.currentTarget.open) {
                event.preventDefault()
                event.stopPropagation()
                closeAssignmentPicker(true)
              }
            }}><summary>{selectedTeam?.name ? `${selectedTeam.name} · ` : ''}{assignedMembers.length ? assignedMembers.map(member => member.full_name || member.email).join(', ') : 'Select a team and members'} <ChevronDown size={14}/></summary><div className="task-assignment-menu"><label className="task-assignment-team"><span>Team</span><select aria-label="Task team" value={draft.team_id || ''} onChange={event => update('team_id', event.target.value || null)}><option value="">No team</option>{teams.filter(team => team.is_active!==false || team.id===draft.team_id).map(team => <option key={team.id} value={team.id}>{team.name}{team.is_active===false ? " (Inactive)" : ""}</option>)}</select></label><section className="task-assignment-members"><header><b>{selectedTeam ? `${selectedTeam.name} members` : 'Workspace members'}</b><small>{assignedMembers.length} selected</small></header>{teamMembers.isLoading&&selectedTeam&&<p>Loading team members…</p>}{teamMembers.isError&&selectedTeam&&<p className="warning">Could not load team members. <button type="button" onClick={()=>void teamMembers.refetch()}>Retry</button></p>}{!teamMembers.isLoading&&!teamMembers.isError&&selectableAssignees.map(member => <label key={member.user_id}><input type="checkbox" aria-label={member.full_name || member.email} checked={draft.assignee_ids.includes(member.user_id)} disabled={Boolean(selectedTeam&&!teamMemberIds.has(member.user_id)&&!draft.assignee_ids.includes(member.user_id))} onChange={() => { toggleAssignee(member.user_id); closeAssignmentPicker(true) }}/><span className="task-member-avatar">{initials(member.full_name || member.email)}</span><span>{member.full_name || member.email}</span></label>)}{!teamMembers.isLoading&&!teamMembers.isError&&!selectableAssignees.length&&<p>{selectedTeam?'No active members are available in this team.':'No active workspace members are available.'}</p>}</section>{assignedMembers.length>0&&<div className="task-assignee-allocations"><header><b>Effort allocation</b><span className={allocationsValid?'':'invalid'}>{allocationTotal}% / 100%</span></header>{assignedMembers.map(member=>{const allocation=assigneeAllocations.find(row=>row.user_id===member.user_id)?.allocation_percent??0;return <label key={member.user_id}><span>{member.full_name||member.email}</span><span className="task-assignee-allocation-input"><input type="number" min="1" max="100" aria-label={`${member.full_name||member.email} effort allocation percent`} value={allocation} onChange={event=>updateAssigneeAllocation(member.user_id,Math.max(1,Math.min(100,Number(event.target.value)||1)))}/><small>%</small></span></label>})}</div>}</div></details></div>
  const dependencyEditor = <div className="task-detail-section">
            <header><h2>Dependencies</h2><span>{(draft.dependency_ids || []).length}</span></header>
            {draft.readiness_state === 'WAITING_DEPENDENCY' && <p className="task-dependency-warning is-blocked" role="status">Waiting for each predecessor's release condition.</p>}
            {draft.readiness_state === 'WAITING_BUFFER' && <p className="task-dependency-warning" role="status">Buffer period in progress. Earliest start: {draft.ready_at ? formatDate(draft.ready_at) : 'calculating'}.</p>}
            {draft.readiness_state === 'CONFLICT' && <p className="task-dependency-warning" role="alert">Schedule conflict: a predecessor release condition is no longer satisfied after this task started. Review the task plan before continuing.</p>}
            {draft.ready_at && <p className="task-dependency-ready">Forecast ready {formatDate(draft.ready_at)} · includes {formatDuration(draft.dependency_buffer_minutes||0,workdayMinutes)} buffer</p>}
            {(draft.dependency_ids || []).map((id,index) => {
              const linked = flattenTaskTree(candidates).find(candidate => candidate.id === id)
              const edge = dependencyEdges.data?.find(item=>item.predecessor_id===id)
              return <div className="task-edge-config" key={id}><div className="task-dependency-row"><span className="task-dependency-order">{index+1}</span><Link2 size={15}/><span>{linked?.parent?'↳ Subtask · ':''}{linked?.title || edge?.predecessor_title || 'Linked task'}</span><button type="button" className="task-dependency-open" disabled={!linked} onClick={()=>linked&&onOpenTask(linked)}>Open / update</button><div className="task-dependency-order-actions"><button type="button" aria-label={`Move ${linked?.title||'dependency'} up`} title="Move earlier in dependency order" disabled={index===0} onClick={()=>moveDependency(id,-1)}><ArrowUp size={14}/></button><button type="button" aria-label={`Move ${linked?.title||'dependency'} down`} title="Move later in dependency order" disabled={index===(draft.dependency_ids||[]).length-1} onClick={()=>moveDependency(id,1)}><ArrowDown size={14}/></button><button type="button" aria-label={`Remove dependency ${linked?.title || edge?.predecessor_title || 'linked task'}`} onClick={() => { if (inlineEditor!=='dependencies') removeDependency.mutate(id); toggleDependency(id) }}><X size={14}/></button></div></div>{edge && <div className="task-edge-options"><label>Dependency type<select aria-label="Dependency type" value={edge.relation_type} onChange={event=>saveDependencyEdge.mutate({...edge,relation_type:event.target.value as TaskDependencyEdge["relation_type"]})}><option value="FS">Blocks start</option><option value="FF">Blocks completion</option><option value="IN">Informational</option></select></label><label>Release when<select aria-label={`Release condition for ${linked?.title || edge.predecessor_title || 'dependency'}`} value={edge.release_condition} onChange={event=>saveDependencyEdge.mutate({...edge,release_condition:event.target.value as TaskDependencyEdge['release_condition']})}><option value="COMPLETE">Task is complete</option><option value="APPROVED">Task is approved</option><option value="DEPLOYED">Deployment succeeds</option></select></label><label>Buffer override<TimeAmountInput compact label={`Buffer override for ${linked?.title || edge.predecessor_title || 'dependency'}`} value={edge.buffer_override_minutes} workdayMinutes={workdayMinutes} min={0} placeholder={`Default · ${draft.dependency_buffer_minutes||0} min`} onCommit={value=>{if(value!==edge.buffer_override_minutes)saveDependencyEdge.mutate({...edge,buffer_override_minutes:value})}}/></label></div>}</div>
            })}
            <details className="task-dependency-picker"><summary><Plus size={15}/> Add task dependency</summary><div className="task-dependency-picker-content"><div className="task-dependency-filters"><label>Search scope<select aria-label="Dependency search scope" value={dependencyScope} onChange={event=>setDependencyScope(event.target.value as 'RELATED'|'WORKSPACE')}><option value="RELATED">Related tasks</option><option value="WORKSPACE">All workspace tasks</option></select></label><label>Hierarchy<select aria-label="Dependency hierarchy filter" value={dependencyKind} onChange={event=>setDependencyKind(event.target.value as 'ALL'|'TASK'|'SUBTASK')}><option value="ALL">Tasks and subtasks</option><option value="TASK">Tasks only</option><option value="SUBTASK">Subtasks only</option></select></label><label>Item type<select aria-label="Dependency item type filter" value={dependencyTaskType} onChange={event=>setDependencyTaskType(event.target.value as typeof dependencyTaskType)}><option value="ALL">All types</option><option value="TASK">Task</option><option value="MILESTONE">Milestone</option><option value="FORM_RESPONSE">Form response</option><option value="MEETING_NOTE">Meeting note</option></select></label></div><div className="task-dependency-select-row"><select aria-label="Choose a task dependency" value={dependencyCandidateId} onChange={event=>setDependencyCandidateId(event.target.value)}><option value="">Choose a task or subtask…</option>{dependencyCandidates.filter(candidate=>!(draft.dependency_ids||[]).includes(candidate.id)).map(candidate=><option key={candidate.id} value={candidate.id}>{candidate.parent?'↳ Subtask':'Task'} · {candidate.title}</option>)}</select><button type="button" className="task-secondary-button" disabled={!dependencyCandidateId} onClick={()=>{toggleDependency(dependencyCandidateId);setDependencyCandidateId('')}}>Add dependency</button></div><small>{dependencyScope==='RELATED'?'Related tasks are from the same list or task hierarchy.':'Choose from any task you can access in this workspace.'} Use Blocks completion to allow work to begin while a prerequisite is pending. Informational links do not block the task.</small>{dependencyCandidates.filter(candidate=>!(draft.dependency_ids||[]).includes(candidate.id)).length===0&&<small>No matching tasks. Try another hierarchy or item type filter.</small>}</div></details>
          </div>
  const sidebarInline = (target: InlineTarget) => inlineEditor===target && <section className="task-inline-editor task-inline-sidebar" aria-label={target+' editor'} ref={inlineRegion} tabIndex={-1}>
    {target==='assignee' && <>{assignmentEditor}{outsideTeamIds.length>0&&<p role="status">Remove assignees or reviewers outside the selected team before saving.</p>}</>}
    {target==='priority' && <label>Priority<select aria-label="Task priority" value={draft.priority} onChange={event=>update('priority',event.target.value as Task['priority'])}>{priorities.map(value=><option key={value} value={value}>{value[0]+value.slice(1).toLowerCase()}</option>)}</select></label>}
    {target==='tags' && <label>Tags<input aria-label="Task tags" value={draftTags} placeholder="Separate tags with commas" onChange={event=>{setDraftTags(event.target.value);update('tags',event.target.value.split(',').map(tag=>tag.trim()).filter(Boolean))}}/></label>}
    {target==='schedule' && (draft.scheduled_work_days ? <>
      <label>Planned start<input aria-label="Planned start" type="date" disabled={Boolean(draft.actual_start_at)} value={draft.planned_start_date||''}
        onChange={event=>update('planned_start_date',event.target.value||null)}/></label>
      <label>Business days<input aria-label="Business days" type="number" min="1" max="365" disabled={Boolean(draft.actual_start_at)}
        value={draft.scheduled_work_days} onChange={event=>{if(event.target.valueAsNumber>=1&&event.target.valueAsNumber<=365)update('scheduled_work_days',event.target.valueAsNumber)}}/></label>
      {draft.actual_start_at&&<p>Schedule is fixed after work starts.</p>}
    </> : <label>Target date<input aria-label="Task target date" type="date" value={draft.due_at?.slice(0,10)||''} onChange={event=>updateDueDate(event.target.value)}/></label>)}
    {inlineError&&<p role="alert">{inlineError}</p>}
    <div className="task-inline-editor-actions"><button type="button" className="task-secondary-button" onClick={closeInline} disabled={inlineSave.isPending}>Cancel</button>
      <button type="button" className="task-primary-button" disabled={inlineSave.isPending || (target==='assignee'&&(teamMembers.isLoading||teamMembers.isError||outsideTeamIds.length>0||!allocationsValid)) || (target==='schedule'&&Boolean(draft.scheduled_work_days&&draft.actual_start_at))}
        onClick={()=>saveInline(target)}>Save</button></div>
  </section>
  const checkpointRows = workItems.data?.results
  const displayProgress = visibleTaskProgress(checkpointRows && draft.subtasks?.length ? {
    ...draft, progress_breakdown: { ...draft.progress_breakdown, checkpoints: checkpointRows.length, completed_checkpoints: checkpointRows.filter(item => item.is_completed).length },
  } : draft)
  const panelAttrs = {
    className:panelClass,
    'aria-label':popup ? (isEditing ? 'Edit task: ' : 'Task preview: ') + task.title : undefined,
    onCancel:(event: React.SyntheticEvent<HTMLElement>)=>{
      if(!popup)return
      event.preventDefault()
      if(blockedStatusNotice)setBlockedStatusNotice(null)
      else if(inlineEditor)closeInline()
      else if(blockers.mode==='view'&&!isEditing)blockers.close()
      else if(attachmentsOpen&&!isEditing)setAttachmentsOpen(false)
      else onClose()
    },
    onKeyDown:(event: React.KeyboardEvent<HTMLElement>)=>{
      if(popup&&event.key==='Escape'&&(event.target as HTMLElement).closest('.task-status-picker')?.querySelector('[aria-expanded="true"]'))event.preventDefault()
    },
    onMouseDown:(event: React.MouseEvent<HTMLElement>)=>{
      if(event.target!==event.currentTarget)return
      if(!popup){onClose();return}
      const bounds=event.currentTarget.getBoundingClientRect()
      if(event.clientX<bounds.left||event.clientX>bounds.right||event.clientY<bounds.top||event.clientY>bounds.bottom)onClose()
    },
  }
  const source=task.source
  const sourceHref=source ? (source.project
    ? '/workspace/projects?'+new URLSearchParams({workspace:workspaceId,project:source.project.id,task:task.id})
    : '/workspace/spaces?'+new URLSearchParams({workspace:workspaceId,space:source.space_id,portfolio:source.list_id})) : ''
  if (!isEditing) return <Panel ref={(element:HTMLElement|null)=>{panelRef.current=element}} {...panelAttrs}>
    <section className="task-workspace task-workspace-read" aria-label={`Task details: ${task.title}`}>
      <header className="task-workspace-header">
        <div className="task-workspace-crumbs"><button className="task-icon-button" aria-label="Back to previous task or task list" onClick={onBack??onClose}><ArrowLeft size={18}/></button><span>{draft.work_list_name || selectedTeam?.name || 'Workspace'}</span><span className="task-crumb-separator">/</span><strong>{draft.title}</strong><button className="task-copy-id" aria-label="Copy task ID" title={task.id} onClick={() => void copyTaskId()}><Copy size={14}/> {task.id.slice(0, 8)}</button></div>
        <div className="task-workspace-actions"><button type="button" className="task-edit-button" onClick={() => void copyTaskLink()}><Link2 size={15}/> Copy link</button><button className="task-edit-button" onClick={() => {if(inlineEditor)closeInline();setIsEditing(true)}}>Edit</button>
          {popup&&canDeleteTasks&&draft.id===task.id&&draft.status==='TODO'&&!draft.completed_at&&!draft.subtasks?.length&&deleteAllowed.data===true&&
            <button type="button" className="task-edit-button task-delete-todo" disabled={deleteTodo.isPending} onClick={()=>{
              if(window.confirm(`Delete “${draft.title}”? It will be removed from task views.`))deleteTodo.mutate()
            }}><Trash2 size={15} aria-hidden="true"/> {deleteTodo.isPending?'Deleting…':'Delete'}</button>}
          {resizeControl}<button className="task-icon-button" aria-label="Close task details" onClick={onClose}><X size={18}/></button></div>
      </header>
      <div className="task-read-body">
        <main className="task-read-main">
          <div className="task-read-badges"><span className={`task-read-status ${draft.status.toLowerCase()}`} style={{borderColor:taskStatusColor(draft),backgroundColor:`${taskStatusColor(draft)}18`,color:taskStatusColor(draft)}}>{taskStatusLabel(draft.status)}</span><span className={`task-read-priority ${draft.priority.toLowerCase()}`}>{draft.priority}</span><TaskBlockerBadge controls={blockers}/></div>
          <div className="task-preview-heading">
            <div className="task-preview-heading-copy">
              <h1>{draft.title}</h1>
              {source&&<Link className="task-secondary-button" to={sourceHref}>
                {source.project ? 'Open in '+source.project.name : 'Open '+source.list_name+' in '+source.space_name}
              </Link>}
              {draft.description?.trim() ? <section className="task-read-section"><header><h2>Description</h2><button type="button" className="task-secondary-button" onClick={()=>openInline("description")}>Edit description</button></header><div className="task-read-description">{draft.description}</div></section>
                : <button type="button" className="task-secondary-button" onClick={()=>openInline('description')}><Pencil size={14}/> Add description</button>}
              <div className="task-popup-quick-actions" role="group" aria-label="Task actions">
                <button type="button" className="task-secondary-button" aria-label="Quick add subtask" onClick={()=>onCreateSubtask(task)}><Plus size={15}/> Add subtask</button>
              </div>
            </div>
            <div className="task-preview-icon-rail" role="group" aria-label="Task quick tools">
              <TaskQuickIcon icon={Link2} label="Dependencies" hint="View or link tasks this one depends on."
                open={inlineEditor==='dependencies'} onClick={()=>openInline('dependencies')}/>
              <TaskQuickIcon icon={ListChecks} label={(draft.checklist?.length ?? 0)>0?'Edit checklist':'Create checklist'} hint="Add or check off steps for this task."
                open={inlineEditor==='checklist'} onClick={()=>openInline('checklist')}/>
              <TaskQuickIcon icon={Paperclip} label="Attach file" hint="Add files or view existing attachments."
                open={attachmentsOpen} controls={attachmentsId} onClick={()=>setAttachmentsOpen(value=>!value)}/>
              <TaskMoreActions controls={blockers} onFields={()=>openInline('fields')}/>
            </div>
          </div>
          <TaskBlockerPanel controls={blockers}/>
          <TaskPreviewAttachments key={workspaceId + ':' + task.id} id={attachmentsId} taskId={task.id}
            workspaceId={workspaceId} open={attachmentsOpen}/>
          {(inlineEditor==='description'||inlineEditor==='checklist'||inlineEditor==='fields'||inlineEditor==='dependencies')&&
            <section className="task-inline-editor" aria-label={inlineEditor+' editor'} ref={inlineRegion} tabIndex={-1}>
              {inlineEditor==='description'&&<label>Description<textarea aria-label="Task description" value={draft.description||''} onChange={event=>update('description',event.target.value)}/></label>}
              {inlineEditor==='fields'&&customFieldEditor}
              {inlineEditor==='dependencies'&&<>
                {dependencyListLocked ? <p role="status">{dependencyEdges.isPending?'Loading dependencies…':'The full dependency list isn’t available. Link changes have been disabled to avoid overwriting unseen dependencies.'}
                  {dependencyEdges.isError&&<button type="button" className="task-secondary-button" onClick={()=>void dependencyEdges.refetch()}>Retry</button>}</p> : dependencyEditor}
              </>}
              {inlineEditor==='checklist'&&<><h2>Checklist</h2><div className="task-checklist-items">{(draft.checklist||[]).map((item,index)=><div className="task-inline-checklist-row" key={index}>
                <label><input type="checkbox" checked={item.done} onChange={()=>updateChecklist(index)}/>{item.text}</label>
                <button type="button" className="task-icon-button" aria-label={'Remove '+item.text} onClick={()=>update('checklist',(draft.checklist||[]).filter((_,i)=>index!==i))}><X size={14}/></button>
              </div>)}</div><form className="task-inline-add" onSubmit={event=>{event.preventDefault();addChecklistItem()}}><input aria-label="New checklist item" placeholder="Add a checklist item" value={checklistText} onChange={event=>setChecklistText(event.target.value)}/>
                <button type="submit" className="task-secondary-button" disabled={!checklistText.trim()||inlineSave.isPending}>Add item</button></form></>}
              {inlineError&&<p role="alert">{inlineError}</p>}
              <div className="task-inline-editor-actions">
                <button type="button" className="task-secondary-button" onClick={closeInline} disabled={inlineSave.isPending}>{inlineEditor==='fields'?'Done':'Cancel'}</button>
                {inlineEditor!=='fields'&&<button type="button" className="task-primary-button" disabled={inlineSave.isPending || (inlineEditor==='dependencies'&&dependencyListLocked)} onClick={()=>saveInline(inlineEditor)}>Save</button>}
              </div>
            </section>}
          {!!workItems.data?.results.length && <section className="task-read-section" aria-label="Work checkpoints">
            <header><h2>Checkpoints</h2><span>{workItems.data.results.filter(item => item.is_completed).length} of {workItems.data.results.length} complete</span></header>
            <div className="task-checkpoint-list">{workItems.data.results.map(item => {
              const locked = item.is_completed ? Boolean(draft.completed_at || statusOptions.find(option => option.code === draft.status && (option.category === 'DONE' || option.category === 'CLOSED'))) : Boolean(draft.is_blocked || draft.is_waiting_buffer)
              const commentsOpen = commentCheckpointId === item.id
              return <div className="task-checkpoint-card" key={item.id}>
                <div className="task-checkpoint-line">
                  <input type="checkbox" aria-label={'Complete ' + item.title} checked={item.is_completed} disabled={updateWorkItem.isPending || locked}
                    onChange={event => updateWorkItem.mutate({ item, change: { is_completed: event.target.checked } })}/>
                  <button type="button" className="task-checkpoint-discussion" aria-label={'Comments on ' + item.title} aria-expanded={commentsOpen}
                    aria-controls={commentsOpen ? 'checkpoint-comments-' + item.id : undefined}
                    onClick={() => setCommentCheckpointId(commentsOpen ? null : item.id)}>
                    <span className={item.is_completed ? 'is-done' : ''}>{item.title}</span>
                    <small>{item.weight_percent}%</small><span className="task-checkpoint-comment-label"><MessageCircle size={15} aria-hidden="true"/> Comments</span>
                  </button>
                </div>
                {commentsOpen && <CheckpointComments key={task.id + ':' + item.id} taskId={task.id} workspaceId={workspaceId} checkpointId={item.id} title={item.title}/>}
              </div>
            })}</div>
          </section>}
          {inlineEditor!=='checklist' && (draft.checklist || []).length > 0 && <section className="task-read-section"><header><h2>Subtasks checklist</h2><span>{(draft.checklist || []).filter(item => item.done).length} of {(draft.checklist || []).length} complete ({Math.round((draft.checklist || []).filter(item => item.done).length / (draft.checklist || []).length * 100)}%)</span></header><div className="task-read-progress"><i style={{ width: `${Math.round((draft.checklist || []).filter(item => item.done).length / (draft.checklist || []).length * 100)}%` }}/></div><div className="task-read-checklist">{(draft.checklist || []).map((item, index) => <label key={`${item.text}-${index}`}><input type="checkbox" checked={item.done} readOnly/><span className={item.done ? 'is-done' : ''}>{item.text}</span></label>)}</div></section>}
          {(draft.readiness_state === 'WAITING_DEPENDENCY' || draft.readiness_state === 'WAITING_BUFFER' || draft.readiness_state === 'CONFLICT') && <div className={`task-dependency-warning ${draft.readiness_state==='WAITING_DEPENDENCY'?'is-blocked':''}`} role="status"><div className="task-dependency-warning-copy"><strong>{draft.readiness_state === 'WAITING_BUFFER' ? `Waiting for dependency buffer${draft.ready_at ? ` until ${formatDate(draft.ready_at)}` : ''}.` : draft.readiness_state === 'CONFLICT' ? 'Schedule conflict: review this task’s dependencies.' : 'Blocked until its dependencies are complete.'}</strong><span>{draft.readiness_state==='WAITING_DEPENDENCY'?'Open a predecessor to review or update its status, or edit the dependency links.':'Review the linked tasks before continuing.'}</span></div>{linkedDependencies.length>0&&<div className="task-dependency-quick-list" aria-label="Linked dependency tasks">{linkedDependencies.map(dependency=><div className="task-dependency-quick-row" key={dependency.id}><span><b>{dependency.title}</b><small>{taskStatusLabel(dependency.status)}{dependency.is_blocked?' · blocked':''}</small></span><button type="button" onClick={()=>onOpenTask(dependency)}>Open / update</button></div>)}</div>}<button type="button" className="task-dependency-manage" onClick={()=>openInline("dependencies")}>Manage dependencies</button></div>}
          <section className="task-read-section"><header className="task-subtasks-heading"><h2>Subtasks</h2><span>{draft.subtasks?.length || 0}</span><TaskSubtaskActions parentTitle={draft.title} onAdd={() => onCreateSubtask(task)} onComment={() => openTaskComment(task)}/></header>{(draft.subtasks || []).length > 0 && <TaskSubtaskTree tasks={draft.subtasks} onOpenTask={onOpenTask} onComment={openTaskComment} onAddSubtask={onCreateSubtask} onStatusChange={(target,value)=>changeTaskStatus.mutate({target,status:value})} fallbackStatuses={statusOptions} isSaving={changeTaskStatus.isPending}/>}</section>
          <section ref={conversationRef} className="task-read-section task-read-comments" aria-label="Task discussion">
            <header className="task-popup-discussion">
              <div role="group" aria-label="Task discussion view">
                <button type="button" className="task-secondary-button" aria-pressed={discussion==='comments'} onClick={()=>setDiscussion('comments')}><MessageCircle size={15}/> Comments</button>
                <button type="button" className="task-secondary-button" aria-pressed={discussion==='activity'} onClick={()=>setDiscussion('activity')}><Activity size={15}/> Activity</button>
              </div>
              {discussion==='activity' && <input type="search" aria-label="Search task activity" placeholder="Search activity" value={activitySearch} onChange={event=>setActivitySearch(event.target.value)}/>}
            </header>
            <div hidden={discussion!=='comments'}><TaskConversationPanel key={task.id} workspaceId={workspaceId} taskId={task.id} taskTitle={task.title} currentUserId={currentUserId} members={members} compact/></div>
            {discussion==='activity' && <div className="task-popup-activity" aria-label="Task activity">
              {activity.isPending && <p role="status">Loading activity…</p>}
              {(activity.isError || timeEntries.isError) && <p role="alert">Some activity could not be loaded. <button type="button" className="task-secondary-button" onClick={()=>{void activity.refetch();if(timeEntries.isError)void timeEntries.refetch()}}>Retry</button></p>}
              {!!events.length && <ol>{events.map(event=><li key={event.id}><div><b>{event.label}</b><span>{event.actor_name}</span></div>
                <time dateTime={event.created_at}>{formatDate(event.created_at)}</time>
                {event.details && <p>{event.label==='Due date changed' && Number.isFinite(Date.parse(event.details)) ? formatDate(event.details) : event.details}</p>}
              </li>)}</ol>}
              {!events.length && !activity.isPending && !activity.isError && <p>{activityTerm?'No matching activity.':'No activity recorded yet.'}</p>}
            </div>}
          </section>
          <TaskBrdSection key={task.id + workspaceId} taskId={task.id} workspaceId={workspaceId}/>
        </main>
        <aside className="task-read-sidebar">
          <h2>Task properties</h2>
          <div className="task-read-property task-read-status-property"><span>Status</span><div className="task-popup-status-actions"><TaskStatusPicker value={draft.status} options={statusOptions} disabled={changeTaskStatus.isPending} requiresAssignee={!draft.assignee_ids.length} onChange={value=>changeTaskStatus.mutate({target:draft,status:value})} label={`Status for ${draft.title}`}/></div></div>
          {!draft.assignee_ids.length && <small className="task-team-membership-note">Assign a person to change status.</small>}
          <ReadProperty label="Assignee" value={assignedMembers.map(member => member.full_name || member.email).join(', ') || 'Unassigned'} onEdit={()=>openInline('assignee')}/>
          {sidebarInline("assignee")}
          <ReadProperty label="Accountable person" value={draft.accountable_person_name ? `${draft.accountable_person_name} · ${draft.accountability_source === 'MANUAL' ? 'Manual override' : 'Reporting manager'}` : 'Needs assignment'}/>
          <ReadProperty label="Priority" value={draft.priority} onEdit={()=>openInline("priority")}/>
          {sidebarInline("priority")}
          <ReadProperty label="Target date" value={draft.due_at ? formatTargetDate(draft.due_at) : 'No target date'} onEdit={()=>openInline("schedule")}/>
          {sidebarInline("schedule")}
          {draft.scheduled_work_days ? <>
            <ReadProperty label="Workday schedule" value={draft.scheduled_work_days+' business '+(draft.scheduled_work_days===1?'day':'days')}/>
            <ReadProperty label="Planned start" value={draft.planned_start_date||'Not set'}/>
            <ReadProperty label="Planned due" value={draft.planned_due_at?formatDate(draft.planned_due_at):'Not set'}/>
          </> : null}
          {(draft.actual_start_at||draft.scheduled_work_days) ? <ReadProperty label="Actual start" value={draft.actual_start_at?formatDate(draft.actual_start_at):'Not started'}/> : null}
          {draft.completed_at&&<ReadProperty label="Completed" value={formatDate(draft.completed_at)}/>}
          <ReadProperty label="Team" value={selectedTeam?.name || 'No team'}/>
          {canManageCollaboration&&<TaskCollaboratingTeams key={workspaceId+':'+task.id} taskId={task.id} workspaceId={workspaceId} ownTeamId={task.team_id} teams={teams}/>}
          <ReadProperty label="Reviewers" value={selectedReviewers.map(member => member.full_name || member.email).join(', ') || 'None'}/>
          <div className="task-read-property"><span>Work progress</span><b>{displayProgress}%</b><div className="task-read-progress" role="progressbar" aria-label="Work progress" aria-valuenow={displayProgress}><i style={{ width: `${displayProgress}%` }}/></div></div>
          <ReadProperty label="Time estimate" value={draft.time_estimate_minutes ? formatDuration(draft.time_estimate_minutes, workdayMinutes) : 'Not estimated'}/>
          <ReadProperty label="Tags" value={draft.tags?.join(", ") || "No tags"} onEdit={()=>openInline("tags")}/>
          {sidebarInline("tags")}
          <div className="task-read-time"><header><h3>Time tracking</h3><span>{taskTimer.data?.task_id === task.id ? 'Timer running' : minutesLogged ? formatDuration(minutesLogged, workdayMinutes)+' logged' : 'Ready'}</span></header>{taskTimer.data?.task_id === task.id ? <div className="task-read-time-actions"><b>{(() => { const total = Math.max(0, Math.floor((clockTick - new Date(taskTimer.data.started_at).getTime()) / 1000)); return `${Math.floor(total / 3600)}h ${Math.floor((total % 3600) / 60)}m` })()}</b><button className="task-secondary-button" onClick={() => stopTimer.mutate()} disabled={stopTimer.isPending}>Stop timer</button></div> : <><input aria-label="Timer note" placeholder="What are you working on?" value={timerNote} onChange={event => setTimerNote(event.target.value)}/><button className="task-secondary-button" onClick={() => startTimer.mutate()} disabled={startTimer.isPending}>Start timer</button></>}
            <form className="task-read-log-time" onSubmit={event => { event.preventDefault(); if (Number(timeMinutes) > 0) logTime.mutate() }}><input aria-label="Minutes worked" type="number" min="1" placeholder="Minutes" value={timeMinutes} onChange={event => setTimeMinutes(event.target.value)}/><input aria-label="Time entry note" placeholder="Work note" value={timeNote} onChange={event => setTimeNote(event.target.value)}/><button type="submit" disabled={Number(timeMinutes) <= 0 || logTime.isPending}>Log time</button></form>
            <div className="task-read-work-logs">{(timeEntries.data || []).slice(0, 4).map(entry => <div key={entry.id}><span>{entry.note || 'Work logged'}</span><b>{entry.duration_minutes}m</b></div>)}{timeEntries.isLoading ? <small>Loading work logs…</small> : timeEntries.isError ? <small>Work logs unavailable.</small> : !timeEntries.data?.length && <small>No work logs yet.</small>}</div>
          </div>
        </aside>
      </div>
    </section>
    {blockedStatusNotice&&<BlockedStatusDialog notice={blockedStatusNotice} candidates={candidates} statuses={statuses} onClose={()=>setBlockedStatusNotice(null)} onOpenTask={onOpenTask} onUpdateStatus={(target,status)=>changeTaskStatus.mutateAsync({target,status})} onReturnToTaskList={()=>{onRefresh();setBlockedStatusNotice(null);onClose()}}/>}
  </Panel>

  return <Panel ref={(element:HTMLElement|null)=>{panelRef.current=element}} {...panelAttrs}>
    <section className="task-workspace" aria-label={`Task details: ${task.title}`}>
      <header className="task-workspace-header">
        <div className="task-workspace-crumbs">
          <button className="task-icon-button" aria-label="Back to task list" onClick={onClose}><ArrowLeft size={18}/></button>
          <span>{draft.work_list_name || selectedTeam?.name || (draft.work_list ? 'Workspace task' : 'Personal List')}</span><span className="task-crumb-separator">/</span><strong>{draft.work_list ? 'Task' : 'Personal work'}</strong>
          <button className="task-copy-id" aria-label="Copy task ID" title={task.id} onClick={() => void copyTaskId()}><Copy size={14}/> {task.id.slice(0, 8)}</button>
        </div>
        <div className="task-workspace-actions"><button className="task-edit-button" onClick={() => setIsEditing(false)}><ArrowLeft size={15}/> Back to details</button>{resizeControl}<button className="task-icon-button" aria-label="Close task details" onClick={onClose}><X size={18}/></button></div>
      </header>

      <div className="task-workspace-body task-workspace-edit-body">
        <main className="task-detail-main">
          <label className="task-edit-name">
            <span>Task name</span>
            <input className="task-detail-title" aria-label="Task title" value={draft.title} maxLength={240} onChange={event => update('title', event.target.value)} />
          </label>

          <div className="task-detail-properties task-edit-core" role="group" aria-label="Task basics">
            <label className="task-property"><span><Circle size={16}/> Task type</span><select aria-label="Task type" value={draft.task_type || 'TASK'} onChange={event => update('task_type', event.target.value as NonNullable<Task['task_type']>)}><option value="TASK">Task</option><option value="MILESTONE">Milestone</option><option value="FORM_RESPONSE">Form response</option><option value="MEETING_NOTE">Meeting note</option></select></label>
            <div className="task-property"><span><Circle size={16}/> Status</span><TaskStatusPicker value={draft.status} options={statusOptions} disabled={changeTaskStatus.isPending} requiresAssignee={!draft.assignee_ids.length} onChange={value=>update('status',value)} label={`Status for ${draft.title}`}/></div>
            {assignmentEditor}
            <div className="task-property task-accountability-property">
              <span><UserRound size={16}/> Accountable person</span>
              <div className="task-accountability-control">
                <select aria-label="Accountable person" aria-describedby="task-accountability-note" value={draft.accountability_source==='MANUAL' ? draft.accountable_person_id || '' : ''} onChange={event => setAccountablePerson(event.target.value)}>
                  <option value="">{automaticManagerName ? automaticManagerName + ' (automatic)' : 'Use reporting manager'}</option>
                  {members.filter(member => member.state === 'ACTIVE').map(member => <option key={member.user_id} value={member.user_id}>{member.full_name || member.email}</option>)}
                </select>
                <small id="task-accountability-note" aria-live="polite">
                  {draft.accountability_source === 'MANUAL' ? 'Manual override' : automaticManagerName
                    ? <>Automatically filled from the reporting hierarchy: <strong>{automaticManagerName}</strong></>
                    : draft.assignee_ids.length ? 'No shared active reporting manager. Choose an accountable person or update the reporting hierarchy in Teams.'
                      : 'Assign someone to fill this from their reporting hierarchy.'}
                </small>
              </div>
            </div>
            <label className="task-property"><span><CalendarDays size={16}/> Target date</span><input aria-label="Task target date" type="date" disabled={Boolean(draft.scheduled_work_days)} value={draft.due_at?.slice(0, 10) || ''} onInput={event => updateDueDate(event.currentTarget.value)} onChange={event => updateDueDate(event.target.value)}/></label>
            <label className="task-property"><span><Circle size={16}/> Priority</span><select aria-label="Task priority" value={draft.priority} onChange={event => update('priority', event.target.value as Task['priority'])}>{priorities.map(value => <option key={value} value={value}>{value[0] + value.slice(1).toLowerCase()}</option>)}</select></label>
            <label className="task-property"><span><Tag size={16}/> Tags</span><input aria-label="Task tags" value={draftTags} placeholder="Add tags" onChange={event => {setDraftTags(event.target.value);update('tags',event.target.value.split(',').map(tag => tag.trim()).filter(Boolean))}}/></label>
            <label className="task-property"><span><ListChecks size={16}/> Time estimate</span><TimeAmountInput label="Task estimate" defaultUnit="hours" value={draft.time_estimate_minutes??null} workdayMinutes={workdayMinutes} min={0} onChange={value=>update('time_estimate_minutes',value)}/></label>
            <div className="task-property"><span><Circle size={16}/> Work progress</span><span className="task-progress-value"><b>{displayProgress}%</b><span className="task-progress-track"><i style={{ width: `${displayProgress}%` }}/></span></span></div>
          </div>
          {selectedTeam&&(teamMembers.isLoading?<p className="task-team-membership-note">Loading {selectedTeam.name} members…</p>:teamMembers.isError?<p className="task-team-membership-note warning">Could not load team members. <button type="button" onClick={()=>void teamMembers.refetch()}>Retry</button></p>:outsideTeamIds.length>0?<p className="task-team-membership-note warning">Remove assignees and reviewers outside {selectedTeam.name} before saving. New selections are limited to team members.</p>:<p className="task-team-membership-note">Assignees and reviewers are selected from {selectedTeam.name} members.</p>)}

          <label className="task-description-field"><span>Description</span><textarea aria-label="Task description" placeholder="Add a description, acceptance criteria, or useful context…" value={draft.description || ''} onChange={event => update('description', event.target.value)}/></label>

          <details className="task-planning-details">
            <summary><span>Planning &amp; review</span><span>Schedule, buffers · 1 day = {Number((workdayMinutes/60).toFixed(2))} work hours <ChevronDown size={15}/></span></summary>
            <div className="task-detail-properties task-detail-properties-secondary">
            <div className="task-property"><span><UserRound size={16}/> Reviewers</span><details className="task-picker"><summary>{selectedReviewers.length ? selectedReviewers.map(member => member.full_name).join(', ') : 'Add reviewers'} <ChevronDown size={14}/></summary><div className="task-picker-menu">{selectableMembers.map(member => <label key={member.user_id}><input type="checkbox" aria-label={`Reviewer ${member.full_name || member.email}`} checked={(draft.reviewer_ids || []).includes(member.user_id)} disabled={Boolean(selectedTeam&&!teamMemberIds.has(member.user_id)&&!draft.reviewer_ids?.includes(member.user_id))} onChange={() => toggleReviewer(member.user_id)}/><span className="task-member-avatar">{initials(member.full_name || member.email)}</span><span>{member.full_name || member.email}</span></label>)}</div></details></div>
            <label className="task-property"><span><UserRound size={16}/> Review policy</span><select aria-label="Review policy" value={draft.review_policy || 'NONE'} onChange={event => update('review_policy', event.target.value as NonNullable<Task['review_policy']>)}><option value="NONE">No review</option><option value="ANY">Any reviewer</option><option value="ALL">All reviewers</option><option value="QUORUM">Quorum</option></select></label>
            {draft.review_policy === 'QUORUM' && <label className="task-property"><span><UserRound size={16}/> Required approvals</span><span className="task-estimate-input"><input aria-label="Review quorum" type="number" min="1" max={Math.max(1, selectedReviewers.length)} value={draft.review_quorum || 1} onChange={event => update('review_quorum', Math.max(1, Number(event.target.value) || 1))}/><small>reviewers</small></span></label>}
            {draft.scheduled_work_days && <>
              <div className="task-property"><span>Workday schedule</span><b>{draft.scheduled_work_days} business {draft.scheduled_work_days===1?'day':'days'}</b></div>
              <div className="task-property"><span>Planned due</span><b>{draft.planned_due_at?formatDate(draft.planned_due_at):'Not set'}</b></div>
              <div className="task-property"><span>Actual start</span><b>{draft.actual_start_at?formatDate(draft.actual_start_at):'Not started'}</b></div>
            </>}
            <label className="task-property"><span><CalendarDays size={16}/> Planned start</span><input aria-label="Planned start" type="date" disabled={Boolean(draft.scheduled_work_days&&draft.actual_start_at)} value={draft.planned_start_date || draft.planned_start_at?.slice(0,10) || ''} onInput={event=>update('planned_start_date',event.currentTarget.value || null)} onChange={event=>update('planned_start_date',event.target.value || null)}/></label>
            <label className="task-property"><span><ListChecks size={16}/> Planned duration</span>{draft.scheduled_work_days?<span className="task-property-value">{formatDuration(draft.planned_duration_minutes??null,workdayMinutes)}</span>:<TimeAmountInput label="Planned duration" value={draft.planned_duration_minutes??null} workdayMinutes={workdayMinutes} min={1} onChange={value=>update('planned_duration_minutes',value)}/>}</label>
            <div className="task-property"><span><CalendarDays size={16}/> Forecast start</span><span className="task-property-value">{draft.forecast_start_at ? formatDate(draft.forecast_start_at) : 'Set a planned start or forecastable dependency'}</span></div>
            <div className="task-property"><span><CalendarDays size={16}/> Forecast finish</span><span className="task-property-value">{draft.forecast_end_at ? formatDate(draft.forecast_end_at) : 'Set a planned start and duration'}</span></div>
            <label className="task-property"><span><CalendarDays size={16}/> Dependency buffer</span><TimeAmountInput label="Dependency buffer" value={draft.dependency_buffer_minutes??0} workdayMinutes={workdayMinutes} min={0} onChange={value=>update('dependency_buffer_minutes',value??0)}/></label>
            </div>
          </details>

          {customFieldEditor}

          <div className="task-detail-section">
            <header><h2>Reviews</h2><span>{reviews.data?.length || 0}</span></header>
            {draft.review_policy && draft.review_policy !== 'NONE' && <button className="task-secondary-button" onClick={() => requestReview.mutate()} disabled={requestReview.isPending || !selectedReviewers.length || reviews.data?.some(cycle => cycle.state === 'PENDING')}>{requestReview.isPending ? 'Requesting…' : reviews.data?.some(cycle => cycle.state === 'PENDING') ? 'Review pending' : 'Request review'}</button>}
            {(reviews.data || []).map((cycle:TaskReviewCycle) => {
              const myDecision = cycle.decisions.some(decision => decision.reviewer_id === currentUserId)
              const canReview = cycle.state === 'PENDING' && cycle.reviewer_ids.includes(currentUserId) && !myDecision
              return <article className="task-review-cycle" key={cycle.id}><div className="task-review-cycle-heading"><strong>{cycle.policy === 'QUORUM' ? `Quorum (${cycle.quorum_required})` : `${cycle.policy.toLowerCase()} reviewer${cycle.policy === 'ALL' ? 's' : ''}`}</strong><span className={`task-review-state ${cycle.state.toLowerCase()}`}>{cycle.state.replaceAll('_', ' ').toLowerCase()}</span></div><small>Requested by {cycle.requested_by_name} · {new Date(cycle.created_at).toLocaleDateString()}</small>{cycle.decisions.map(decision => <div className="task-review-decision" key={decision.id}><b>{decision.reviewer_name}</b><span>{decision.decision === 'APPROVE' ? 'approved' : 'requested changes'}{decision.note ? ` · ${decision.note}` : ''}</span></div>)}{canReview && <div className="task-review-actions"><input aria-label="Review note" placeholder="Note (required for requested changes)" value={reviewNote} onChange={event => setReviewNote(event.target.value)}/><button onClick={() => decideReview.mutate({ cycle: cycle.id, decision: 'APPROVE' })} disabled={decideReview.isPending}>Approve</button><button onClick={() => decideReview.mutate({ cycle: cycle.id, decision: 'CHANGES_REQUESTED' })} disabled={decideReview.isPending || !reviewNote.trim()}>Request changes</button></div>}</article>
            })}
          </div>
          <div className="task-detail-section">
            <header><h2>Weighted work plan</h2><span>{workItems.data?.progress_percent ?? draft.progress_percent ?? 0}% complete · {workItems.data?.planned_percent ?? 0}% planned</span></header>
            {workItems.isLoading&&<p className="task-team-membership-note">Loading weighted work plan…</p>}
            {workItems.isError&&<p className="task-team-membership-note warning">Could not load the work plan. <button type="button" onClick={()=>void workItems.refetch()}>Retry</button></p>}
            {(workItems.data?.results||[]).map((item:TaskWorkItem)=><div className="task-dependency-row task-work-item-row" key={item.id}>
              <input aria-label={`Complete ${item.title}`} type="checkbox" checked={item.is_completed} disabled={updateWorkItem.isPending} onChange={event=>updateWorkItem.mutate({item,change:{is_completed:event.target.checked}})}/>
              <span className={item.is_completed?'is-done':''}>{item.title} <b>{item.weight_percent}%</b></span>
              <input aria-label={`${item.title} target date`} type="date" value={item.target_at?.slice(0,10)||''} disabled={updateWorkItem.isPending} onChange={event=>updateWorkItem.mutate({item,change:{target_at:event.target.value?new Date(`${event.target.value}T12:00:00`).toISOString():null}})}/>
              <small>{item.is_completed?'completed':item.target_at?`target ${new Date(item.target_at).toLocaleDateString()}`:'no target date'}</small>
            </div>)}
            {workItems.data?.planned_percent!==undefined&&workItems.data.planned_percent<100&&<p className="task-team-membership-note">Plan coverage is {workItems.data.planned_percent}%. Add work items until the total reaches 100% before marking this task complete.</p>}
            {!(workItems.data?.results.length)&&!draft.subtasks?.length&&Number(draft.progress_percent||0)>0&&<p className="task-team-membership-note warning">This task already has manual progress. Weighted slices must be planned before manual progress updates to avoid rewriting the progress baseline.</p>}
            {!(workItems.data?.results.length)&&Number(draft.progress_percent||0)===0&&<form className="task-inline-add task-work-plan-generator" onSubmit={event=>{event.preventDefault();if(Number(workSlicePercent)>0&&Number(workSlicePercent)<=100)generateWorkPlan.mutate()}}><label>Split plan into<input aria-label="Work slice percent" type="number" min="1" max="100" value={workSlicePercent} onChange={event=>setWorkSlicePercent(event.target.value)}/><span>% slices</span></label><small>{Math.ceil(100/Math.max(1,Number(workSlicePercent)||25))} slices{(draft.planned_start_date||draft.planned_start_at)&&(draft.due_at||draft.forecast_end_at)?' · targets spread across the task schedule':' · add a planned start and due date to schedule the targets'}</small><button type="submit" className="task-secondary-button" disabled={Number(workSlicePercent)<=0||Number(workSlicePercent)>100||generateWorkPlan.isPending}>{generateWorkPlan.isPending?'Creating…':'Generate work plan'}</button></form>}
            {(!(workItems.data?.results.length)&&Number(draft.progress_percent||0)===0||Boolean(workItems.data?.results.length))&&<form className="task-inline-add task-work-item-form" onSubmit={event=>{event.preventDefault();if(workItemTitle.trim()&&Number(workItemWeight)>0)addWorkItem.mutate()}}>
              <input aria-label="Work item title" placeholder="Deliverable or work slice" value={workItemTitle} onChange={event=>setWorkItemTitle(event.target.value)}/>
              <label><input aria-label="Work item weight percent" type="number" min="1" max={Math.max(1,100-(workItems.data?.planned_percent||0))} value={workItemWeight} onChange={event=>setWorkItemWeight(event.target.value)}/><span>%</span></label>
              <input aria-label="Work item target date" type="date" value={workItemTargetDate} onChange={event=>setWorkItemTargetDate(event.target.value)}/>
              <button type="submit" aria-label="Add weighted work item" disabled={!workItemTitle.trim()||Number(workItemWeight)<=0||Number(workItemWeight)>100-(workItems.data?.planned_percent||0)||addWorkItem.isPending}><Plus size={16}/></button>
            </form>}
            <p className="task-team-membership-note">Progress comes from completed work-item weights. Target dates are planning checkpoints; arriving at a date never completes work automatically.</p>
          </div>
          <div className="task-detail-section">
            <header><h2>Progress updates</h2><span>{progressUpdates.data?.length || 0}</span></header>
            {(progressUpdates.data || []).map((entry:TaskProgressUpdate)=><div className="task-dependency-row" key={entry.id}><Circle size={15}/><span><b>{entry.progress_percent}%</b> · {entry.note}</span><small>{new Date(entry.created_at).toLocaleDateString()}</small></div>)}
            {draft.subtasks?.length ? <p className="task-team-membership-note">Work progress combines each subtask and checkpoint equally.</p> : workItems.data?.results.length?<p className="task-team-membership-note">Progress is calculated from the weighted work plan. Complete or reopen a work item to record a progress update.</p>:<form className="task-inline-add task-progress-form" onSubmit={event=>{event.preventDefault();if(progressNote.trim())updateProgress.mutate()}}><input aria-label="Updated progress percent" type="number" min="0" max="100" value={progressPercent} onChange={event=>setProgressPercent(event.target.value)}/><input aria-label="Progress update note" placeholder="What changed since the last update?" value={progressNote} onChange={event=>setProgressNote(event.target.value)}/><button type="submit" aria-label="Record progress update" disabled={!progressNote.trim()||updateProgress.isPending}><Plus size={16}/></button></form>}
          </div>
          <div className="task-detail-section">
            <header><h2>Progress checkpoints</h2><span>{checkpoints.data?.length||0}</span></header>
            {(checkpoints.data||[]).map((checkpoint:TaskCheckpoint)=><div className="task-dependency-row task-checkpoint-row" key={checkpoint.id}><Circle size={15}/><span>{checkpoint.target_percent}% · {checkpoint.title}</span><input aria-label={`${checkpoint.title} target date`} type="date" value={checkpoint.target_at?.slice(0,10)||''} onChange={event=>updateCheckpoint.mutate({checkpointId:checkpoint.id,target_at:event.target.value?new Date(`${event.target.value}T12:00:00`).toISOString():null})}/><small>{checkpoint.state.toLowerCase().replaceAll('_',' ')}</small></div>)}
            <form className="task-inline-add task-checkpoint-form" onSubmit={event=>{event.preventDefault();if(checkpointTitle.trim())addCheckpoint.mutate()}}><input aria-label="Checkpoint title" placeholder="Checkpoint deliverable" value={checkpointTitle} onChange={event=>setCheckpointTitle(event.target.value)}/><input aria-label="Checkpoint target percent" type="number" min="1" max="100" value={checkpointPercent} onChange={event=>setCheckpointPercent(event.target.value)}/><input aria-label="Checkpoint target date" type="date" value={checkpointTargetDate} onChange={event=>setCheckpointTargetDate(event.target.value)}/><button type="submit" aria-label="Add checkpoint" disabled={!checkpointTitle.trim()||addCheckpoint.isPending}><Plus size={16}/></button></form>
          </div>
          <div className="task-detail-section">
            <header><h2>Actual time</h2><span>{Math.round((timeEntries.data||[]).reduce((sum: number, entry: TaskTimeEntry)=>sum+entry.duration_minutes,0)/60*10)/10} h logged</span></header>
            <div className="task-property task-edit-timer"><span><ListChecks size={16}/> Track time</span><span className="task-timer-control">{taskTimer.data?.task_id === task.id ? <><b>{(() => { const total = Math.max(0, Math.floor((clockTick - new Date(taskTimer.data.started_at).getTime()) / 1000)); return `${Math.floor(total / 3600)}h ${Math.floor((total % 3600) / 60)}m ${total % 60}s` })()}</b><button type="button" className="task-secondary-button" onClick={() => stopTimer.mutate()} disabled={stopTimer.isPending}>Stop</button></> : taskTimer.data ? <small>Timer running on another task</small> : <><input aria-label="Timer note" placeholder="What are you working on?" value={timerNote} onChange={event => setTimerNote(event.target.value)}/><input aria-label="Timer tags, comma separated" placeholder="Tags" value={timerTags} onChange={event=>setTimerTags(event.target.value)}/><label className="task-time-billable"><input type="checkbox" checked={timerBillable} onChange={event=>setTimerBillable(event.target.checked)}/> Billable</label><button type="button" className="task-secondary-button" onClick={() => startTimer.mutate()} disabled={startTimer.isPending}>Start</button></>}</span></div>
            {(timeEntries.data||[]).map((entry:TaskTimeEntry)=><div className="task-dependency-row" key={entry.id}><ListChecks size={15}/><span>{entry.duration_minutes} min · {entry.note||'Work logged'}{entry.is_billable?' · Billable':''}{entry.tags?.length?` · ${entry.tags.join(', ')}`:''}</span><small>{new Date(entry.started_at).toLocaleDateString()}</small></div>)}
            <form className="task-inline-add task-time-entry-form" onSubmit={event=>{event.preventDefault();if(Number(timeMinutes)>0)logTime.mutate()}}><input aria-label="Minutes worked" type="number" min="1" placeholder="Minutes worked" value={timeMinutes} onChange={event=>setTimeMinutes(event.target.value)}/><input aria-label="Time entry note" placeholder="What did you work on?" value={timeNote} onChange={event=>setTimeNote(event.target.value)}/><input aria-label="Time entry tags, comma separated" placeholder="Tags" value={timeTags} onChange={event=>setTimeTags(event.target.value)}/><label className="task-time-billable"><input type="checkbox" checked={timeBillable} onChange={event=>setTimeBillable(event.target.checked)}/> Billable</label><button type="submit" aria-label="Log time" disabled={Number(timeMinutes)<=0||logTime.isPending}><Plus size={16}/></button></form>
          </div>
          <div className="task-detail-section">
            <header><h2>Checklist</h2><span>{(draft.checklist || []).filter(item => item.done).length}/{(draft.checklist || []).length} complete</span></header>
            <div className="task-checklist-items">{(draft.checklist || []).map((item, index) => <label key={`${item.text}-${index}`}><input type="checkbox" checked={item.done} onChange={() => updateChecklist(index)}/><span className={item.done ? 'is-done' : ''}>{item.text}</span></label>)}</div>
            <form className="task-inline-add" onSubmit={event=>{event.preventDefault();addChecklistItem()}}><input aria-label="New checklist item" placeholder="Add a checklist item" value={checklistText} onChange={event=>setChecklistText(event.target.value)}/><button type="submit" aria-label="Add checklist item" disabled={!checklistText.trim()}><Plus size={16}/></button></form>
          </div>

          <div className="task-detail-section">
            <header className="task-subtasks-heading"><h2>Subtasks</h2><span>{draft.subtasks?.length || 0}</span><TaskSubtaskActions parentTitle={draft.title} onAdd={() => onCreateSubtask(task)}/></header>
            {(draft.subtasks || []).length > 0 && <TaskSubtaskTree tasks={draft.subtasks} onOpenTask={onOpenTask} onAddSubtask={onCreateSubtask} onStatusChange={(target,value)=>changeTaskStatus.mutate({target,status:value})} fallbackStatuses={statusOptions} isSaving={changeTaskStatus.isPending}/>}

          </div>

          {dependencyEditor}

          <div className="task-detail-section">
            <header><h2>Deployment history</h2><span>{deployments.data?.length || 0}</span></header>
            {(deployments.data || []).map(attempt=><div className="task-dependency-row" key={attempt.id}><Circle size={15}/><span><b>{attempt.outcome}</b>{attempt.environment ? ` · ${attempt.environment}` : ''}{attempt.version ? ` · ${attempt.version}` : ''}{attempt.note ? ` · ${attempt.note}` : ''}</span><small>{formatDate(attempt.attempted_at)}</small></div>)}
            {currentMember && ['OWNER','ADMIN'].includes(currentMember.role) && <form className="task-inline-add task-deployment-form" onSubmit={event=>{event.preventDefault();recordDeployment.mutate()}}><select aria-label="Deployment outcome" value={deploymentOutcome} onChange={event=>setDeploymentOutcome(event.target.value as TaskDeploymentAttempt['outcome'])}><option value="SUCCEEDED">Succeeded</option><option value="FAILED">Failed</option></select><input aria-label="Deployment environment" placeholder="Environment" value={deploymentEnvironment} onChange={event=>setDeploymentEnvironment(event.target.value)}/><input aria-label="Deployment version" placeholder="Version / build" value={deploymentVersion} onChange={event=>setDeploymentVersion(event.target.value)}/><input aria-label="Deployment note" placeholder="Result details" value={deploymentNote} onChange={event=>setDeploymentNote(event.target.value)}/><button type="submit" aria-label="Record deployment result" disabled={recordDeployment.isPending}><Plus size={16}/></button></form>}
            <small>Deployment results are manually recorded here; this does not run a deploy pipeline.</small>
          </div>

          <div className="task-detail-section task-assignment-history">
            <header><h2>Assignment history</h2><span>{assignmentHistory.data?.length || 0} changes</span></header>
            {assignmentHistory.isLoading&&<p className="task-team-membership-note">Loading assignment history…</p>}
            {assignmentHistory.isError&&<p className="task-team-membership-note warning">Assignment history could not be loaded. <button type="button" onClick={()=>void assignmentHistory.refetch()}>Retry</button></p>}
            {(assignmentHistory.data||[]).map(event=><article className="task-schedule-revision" key={event.id}>
              <div className="task-schedule-revision-heading"><strong>{event.actor_name} changed task assignments</strong><span>{formatDate(event.created_at)}</span></div>
              <p><b>Before:</b> {assignmentSummary(event.metadata.before)}</p>
              <p><b>After:</b> {assignmentSummary(event.metadata.after)}</p>
            </article>)}
            {!assignmentHistory.isLoading&&!assignmentHistory.isError&&!(assignmentHistory.data||[]).length&&<p className="task-team-membership-note">Assignment changes will appear here, including team, people, reviewers, and allocations.</p>}
          </div>

          <div className="task-detail-section">
            <header><h2>Schedule history</h2><span>{scheduleRevisions.data?.length || 0} revisions</span></header>
            {scheduleRevisions.isLoading&&<p className="task-team-membership-note">Loading schedule history…</p>}
            {scheduleRevisions.isError&&<p className="task-team-membership-note warning">Could not load schedule history. <button type="button" onClick={()=>void scheduleRevisions.refetch()}>Retry</button></p>}
            {(scheduleRevisions.data||[]).slice().reverse().map((revision:TaskScheduleRevision)=><article className="task-schedule-revision" key={revision.id}>
              <div className="task-schedule-revision-heading"><strong>{revision.kind==='BASELINE'?'Original baseline':revision.kind==='PLAN_CHANGE'?'Plan updated':'Forecast recalculated'}</strong><span>r{revision.revision} · {new Date(revision.created_at).toLocaleString()}</span></div>
              <p>{revision.reason||revision.cause.replaceAll('_',' ').toLowerCase()}</p>
              <div className="task-schedule-revision-dates"><span>Planned start <b>{revision.planned_start_date|| (revision.planned_start_at?formatDate(revision.planned_start_at):'Not set')}</b></span><span>Forecast start <b>{revision.forecast_start_at?formatDate(revision.forecast_start_at):'Not ready'}</b></span><span>Forecast finish <b>{revision.forecast_finish_at?formatDate(revision.forecast_finish_at):'Not scheduled'}</b></span><span>Duration <b>{formatDuration(revision.planned_duration_minutes,workdayMinutes)}</b></span><span>Buffer <b>{formatDuration(revision.dependency_buffer_minutes,workdayMinutes)}</b></span></div>
            </article>)}
            {!scheduleRevisions.isLoading&&!scheduleRevisions.isError&&!scheduleRevisions.data?.length&&<p className="task-team-membership-note">Schedule history appears once a planned start, due date, or duration is saved.</p>}
          </div>

          <footer className="task-detail-savebar"><span>{teamMembers.isError?'Team membership could not be loaded. Retry before saving.':outsideTeamIds.length?'Resolve team membership for assignees/reviewers before saving.':!allocationsValid?'Assignee effort allocations must total 100%.':accountabilityRequired?'Select an accountable person or configure the reporting manager.':save.isError ? 'Changes could not be saved.' : 'Changes are saved when you click Save.'}</span><button className="task-primary-button" disabled={save.isPending || teamMembers.isLoading || teamMembers.isError || outsideTeamIds.length>0 || !allocationsValid || accountabilityRequired || !draft.title.trim()} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Save changes'}</button></footer>
        </main>

      </div>
    </section>
    {blockedStatusNotice&&<BlockedStatusDialog notice={blockedStatusNotice} candidates={candidates} statuses={statuses} onClose={()=>setBlockedStatusNotice(null)} onOpenTask={onOpenTask} onUpdateStatus={(target,status)=>changeTaskStatus.mutateAsync({target,status})} onReturnToTaskList={()=>{onRefresh();setBlockedStatusNotice(null);onClose()}}/>}
  </Panel>
}

function ReadProperty({ label, value, onEdit }: { label: string; value: string; onEdit?:()=>void }) {
  return <div className="task-read-property"><span>{label}</span>{onEdit ? <button type="button" className="task-popup-property-link" aria-label={'Edit '+label.toLowerCase()} onClick={onEdit}>{value}<Pencil size={12} aria-hidden="true"/></button> : <b>{value}</b>}</div>
}

function TaskSubtaskActions({ parentTitle, onAdd, onOpen, onComment }: { parentTitle: string; onAdd: () => void; onOpen?: () => void; onComment?: () => void }) {
  const details = useRef<HTMLDetailsElement>(null)
  const close = () => {
    if (!details.current) return
    details.current.open = false
    details.current.querySelector('summary')?.focus({ preventScroll: true })
  }
  return <details ref={details} className="task-subtask-actions"
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false }}
    onKeyDown={event => {
      if (event.key === 'Escape' && event.currentTarget.open) {
        event.preventDefault()
        event.stopPropagation()
        close()
      }
    }}>
    <summary aria-label={`Subtask actions for ${parentTitle}`} title="Subtask actions"><Ellipsis size={18} aria-hidden="true"/></summary>
    <div className="task-subtask-action-panel">
      <button type="button" aria-haspopup="dialog" onClick={() => { close(); onAdd() }}><Plus size={14} aria-hidden="true"/> Add subtask</button>
      {onOpen && <button type="button" onClick={() => { close(); onOpen() }}>Open subtask</button>}
      {onComment && <button type="button" onClick={() => { close(); onComment() }}><MessageCircle size={14} aria-hidden="true"/> Comment</button>}
    </div>
  </details>
}

function TaskSubtaskTree({ tasks, onOpenTask, onComment, onAddSubtask, onStatusChange, fallbackStatuses, isSaving, depth = 0 }: { tasks: Task[]; onOpenTask: (task: Task) => void; onComment?: (task: Task) => void; onAddSubtask: (parent: Task) => void; onStatusChange:(task:Task,status:string)=>void; fallbackStatuses:TaskStatusOption[]; isSaving:boolean; depth?: number }) {
  return <div className="task-subtask-tree">{tasks.map(subtask => <div className="task-subtask-tree-node" key={subtask.id}>
    <div className="task-subtask-tree-row" style={{ marginLeft: `${depth * 22}px` }}><button className="task-subtask-row" onClick={() => onOpenTask(subtask)}><Circle size={15} style={{color:taskStatusColor(subtask)}}/><span>{subtask.title}</span></button><TaskStatusPicker value={subtask.status} options={subtask.available_statuses?.length?subtask.available_statuses:fallbackStatuses} disabled={isSaving} requiresAssignee={!subtask.assignee_ids?.length} onChange={value=>onStatusChange(subtask,value)} label={`Status for ${subtask.title}`}/><TaskSubtaskActions parentTitle={subtask.title} onAdd={() => onAddSubtask(subtask)} onOpen={() => onOpenTask(subtask)} onComment={onComment && (() => onComment(subtask))}/></div>
    {(subtask.subtasks || []).length > 0 && <TaskSubtaskTree tasks={subtask.subtasks} onOpenTask={onOpenTask} onComment={onComment} onAddSubtask={onAddSubtask} onStatusChange={onStatusChange} fallbackStatuses={fallbackStatuses} isSaving={isSaving} depth={depth + 1}/>}
  </div>)}</div>
}
