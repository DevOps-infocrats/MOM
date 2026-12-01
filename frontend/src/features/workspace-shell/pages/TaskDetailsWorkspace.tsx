import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, CalendarDays, ChevronDown, Circle, Copy, Link2, ListChecks, MessageSquare, Plus, Send, Tag, UserRound, X } from 'lucide-react'
import { toast } from 'sonner'
import { homeApi, type Comment, type Task, type TaskStatus, type TaskCheckpoint, type TaskWorkItem, type TaskTimeEntry, type TaskProgressUpdate, type TaskReviewCycle, type TaskCustomField, type TaskDependencyEdge, type TaskDeploymentAttempt, type TaskScheduleRevision, type TaskAssignmentSnapshot } from '../../home/homeService'
import { TaskStatusPicker } from './TaskStatusPicker'
import { workspaceApi, type WorkspaceMember, type WorkspaceTeam } from '../../workspaces/workspaceService'
import './TaskDetailsWorkspace.css'

type Props = {
  task: Task
  currentUserId: string
  teams: WorkspaceTeam[]
  members: WorkspaceMember[]
  candidates: Task[]
  statuses: TaskStatus[]
  onClose: () => void
  onSaved: (task: Task) => void
  onOpenTask: (task: Task) => void
  onRefresh: () => void
}

const priorities: Task['priority'][] = ['URGENT', 'HIGH', 'NORMAL', 'LOW']

function initials(value: string) {
  return value.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map(part => part[0].toUpperCase()).join('') || 'U'
}

function formatDate(value: string) {
  return new Date(value).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
}

function taskStatusLabel(status: string) {
  const defaults: Record<string, string> = { TODO: 'Assigned', IN_PROGRESS: 'In Progress', DEPLOYED: 'Deployed', TESTING: 'Testing', DONE: 'Done', CLOSED: 'Closed' }
  return defaults[status] || status.replaceAll('_', ' ')
}

function appendTaskSubtask(items: Task[], parentId: string, child: Task): Task[] {
  return items.map(item => item.id === parentId
    ? { ...item, subtasks: [...(item.subtasks || []), child] }
    : { ...item, subtasks: appendTaskSubtask(item.subtasks || [], parentId, child) })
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

export default function TaskDetailsWorkspace({ task, currentUserId, teams, members, candidates, statuses, onClose, onSaved, onOpenTask, onRefresh }: Props) {
  const [draft, setDraft] = useState(task)
  const [isEditing, setIsEditing] = useState(false)
  const [commentText, setCommentText] = useState('')
  const [checklistText, setChecklistText] = useState('')
  const [subtaskTitle, setSubtaskTitle] = useState('')
  const [commentFilter, setCommentFilter] = useState('')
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
  const [deploymentOutcome, setDeploymentOutcome] = useState<TaskDeploymentAttempt['outcome']>('SUCCEEDED')
  const [deploymentEnvironment, setDeploymentEnvironment] = useState('')
  const [deploymentVersion, setDeploymentVersion] = useState('')
  const [deploymentNote, setDeploymentNote] = useState('')
  const [progressPercent, setProgressPercent] = useState(String(task.progress_percent ?? 0))
  const [progressNote, setProgressNote] = useState('')
  const [reviewNote, setReviewNote] = useState('')
  const queryClient = useQueryClient()

  useEffect(() => { setDraft(task); setProgressPercent(String(task.progress_percent ?? 0)); setIsEditing(false) }, [task])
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
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [onClose])
  const checkpoints = useQuery({ queryKey: ['home-task-checkpoints', task.id], queryFn: () => homeApi.checkpoints(task.id) })
  const workItems = useQuery({ queryKey: ['home-task-work-items', task.id], queryFn: () => homeApi.workItems(task.id) })
  const timeEntries = useQuery({ queryKey: ['home-task-time-entries', task.id], queryFn: () => homeApi.timeEntries(task.id) })
  const taskTimer = useQuery({ queryKey: ['home-task-timer', task.id], queryFn: () => homeApi.taskTimer(task.id), refetchInterval: 15000 })
  const customFields = useQuery({ queryKey: ['home-task-custom-fields', task.id], queryFn: () => homeApi.customFields(task.id) })
  const dependencyEdges = useQuery({ queryKey: ['home-task-dependency-edges', task.id], queryFn: () => homeApi.dependencyEdges(task.id) })
  const deployments = useQuery({ queryKey: ['home-task-deployments', task.id], queryFn: () => homeApi.deployments(task.id) })
  const scheduleRevisions = useQuery({ queryKey: ['home-task-schedule-revisions', task.id], queryFn: () => homeApi.scheduleRevisions(task.id) })
  const assignmentHistory = useQuery({ queryKey: ['home-task-assignment-history', task.id], queryFn: () => homeApi.assignmentHistory(task.id) })
  useEffect(() => {
    if (!taskTimer.data) return
    const interval = window.setInterval(() => setClockTick(Date.now()), 1000)
    return () => window.clearInterval(interval)
  }, [taskTimer.data?.id])
  const progressUpdates = useQuery({ queryKey: ['home-task-progress-updates', task.id], queryFn: () => homeApi.progressUpdates(task.id) })
  const reviews = useQuery({ queryKey: ['home-task-reviews', task.id], queryFn: () => homeApi.reviews(task.id) })
  const selectedTeam = teams.find(team => team.id === draft.team_id)
  const teamMembers = useQuery({
    queryKey: ['workspace-team-members', selectedTeam?.workspace, selectedTeam?.id],
    queryFn: () => workspaceApi.teamMembers(selectedTeam!.workspace, selectedTeam!.id),
    enabled: Boolean(selectedTeam),
  })
  const comments = useQuery({
    queryKey: ['home-task-comments', task.id],
    queryFn: () => homeApi.taskComments(task.id),
  })
  const save = useMutation({
    mutationFn: () => homeApi.updateTask({ ...draft, agent_assignee_ids: [], agent_assignee_allocations: [] }),
    onSuccess: async updated => {
      setDraft(updated)
      setIsEditing(false)
      onSaved(updated)
      await queryClient.invalidateQueries({ queryKey: ['home-task-schedule-revisions', task.id] })
      await queryClient.invalidateQueries({ queryKey: ['home-task-assignment-history', task.id] })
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
    mutationFn: ({ item, change }: { item:TaskWorkItem; change:Partial<Pick<TaskWorkItem,'title'|'weight_percent'|'target_at'|'is_completed'>> }) => homeApi.updateWorkItem(task.id, item.id, change),
    onSuccess: async result => { setDraft(current => ({ ...current, progress_percent: result.progress_percent })); onSaved({ ...task, progress_percent: result.progress_percent }); await queryClient.invalidateQueries({ queryKey: ['home-task-work-items', task.id] }); await queryClient.invalidateQueries({ queryKey: ['home-task-progress-updates', task.id] }); await queryClient.invalidateQueries({ queryKey: ['home-tasks'] }); toast.success('Work plan updated') },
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
  const postComment = useMutation({
    mutationFn: () => homeApi.saveComment({ task: task.id, parent: null, body: commentText.trim(), assignee: null }),
    onSuccess: async () => {
      setCommentText('')
      await queryClient.invalidateQueries({ queryKey: ['home-task-comments', task.id] })
      await queryClient.invalidateQueries({ queryKey: ['home-comments'] })
      toast.success('Comment posted')
    },
    onError: () => toast.error('Could not post this comment.'),
  })
  const addSubtask = useMutation({
    mutationFn: ({ parentId, title }: { parentId: string; title: string }) => homeApi.addSubtask(parentId, title),
    onSuccess: async (created, { parentId }) => {
      setSubtaskTitle('')
      setDraft(current => current.id === parentId
        ? { ...current, subtasks: [...(current.subtasks || []), created] }
        : { ...current, subtasks: appendTaskSubtask(current.subtasks || [], parentId, created) })
      await queryClient.invalidateQueries({ queryKey: ['home-tasks'] })
      onRefresh()
      toast.success('Subtask added')
    },
    onError: () => toast.error('Could not add the subtask.'),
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

  const taskComments = (comments.data || []).filter(comment => comment.body.toLowerCase().includes(commentFilter.trim().toLowerCase()))
  const assignedMembers = members.filter(member => draft.assignee_ids.includes(member.user_id))
  const assigneeAllocations = draft.assignee_allocations || []
  const allocationTotal = assigneeAllocations.reduce((sum, row) => sum + row.allocation_percent, 0)
  const allocationsValid = assignedMembers.length === assigneeAllocations.length && (!assignedMembers.length || allocationTotal === 100)
  const selectedReviewers = members.filter(member => (draft.reviewer_ids || []).includes(member.user_id))
  const teamMemberIds = new Set((teamMembers.data || []).map(member => member.user_id))
  const outsideTeamIds = selectedTeam ? [...draft.assignee_ids, ...(draft.reviewer_ids || [])].filter((id, index, all) => all.indexOf(id) === index && !teamMemberIds.has(id)) : []
  const selectableMembers = selectedTeam ? members.filter(member => teamMemberIds.has(member.user_id) || draft.assignee_ids.includes(member.user_id) || (draft.reviewer_ids || []).includes(member.user_id)) : members
  const currentMember = members.find(member => member.user_id === currentUserId)
  const blockedByIncomplete = (draft.dependency_ids || []).some(id => {
    const dependency = candidates.find(candidate => candidate.id === id)
    return dependency && !dependency.completed_at && !dependency.available_statuses?.some(option => option.code === dependency.status && ['DONE', 'CLOSED'].includes(option.category))
  }) || draft.readiness_state === 'WAITING_DEPENDENCY' || draft.readiness_state === 'WAITING_BUFFER' || draft.readiness_state === 'CONFLICT'
  const update = <K extends keyof Task>(key: K, value: Task[K]) => setDraft(current => ({ ...current, [key]: value }))
  const updateDueDate = (value: string) => update('due_at', value ? new Date(`${value}T12:00:00`).toISOString() : null)
  const updateChecklist = (index: number) => update('checklist', (draft.checklist || []).map((item, itemIndex) => itemIndex === index ? { ...item, done: !item.done } : item))
  const addChecklistItem = () => {
    const value = checklistText.trim()
    if (!value) return
    update('checklist', [...(draft.checklist || []), { text: value, done: false }])
    setChecklistText('')
  }
  const toggleAssignee = (id: string) => setDraft(current => {
    const assignee_ids = current.assignee_ids.includes(id) ? current.assignee_ids.filter(currentId => currentId !== id) : [...current.assignee_ids, id]
    const base=assignee_ids.length?Math.floor(100/assignee_ids.length):0, remainder=assignee_ids.length?100%assignee_ids.length:0
    return { ...current, assignee_ids, assignee_allocations: assignee_ids.map((user_id, index) => ({ user_id, allocation_percent: base + (index < remainder ? 1 : 0) })), agent_assignee_ids: [], agent_assignee_allocations: [] }
  })
  const updateAssigneeAllocation = (userId: string, allocationPercent: number) => update('assignee_allocations', assigneeAllocations.map(row => row.user_id === userId ? { ...row, allocation_percent: allocationPercent } : row))
  const toggleReviewer = (id: string) => setDraft(current => ({ ...current, reviewer_ids: (current.reviewer_ids || []).includes(id) ? (current.reviewer_ids || []).filter(currentId => currentId !== id) : [...(current.reviewer_ids || []), id] }))
  const toggleDependency = (id: string) => update('dependency_ids', (draft.dependency_ids || []).includes(id) ? (draft.dependency_ids || []).filter(current => current !== id) : [...(draft.dependency_ids || []), id])
  const copyTaskId = async () => {
    try {
      await navigator.clipboard.writeText(task.id)
      toast.success('Task ID copied')
    } catch {
      toast.error('Clipboard access is unavailable in this browser.')
    }
  }
  const commentAuthor = (comment: Comment) => members.find(member => member.user_id === comment.author)?.full_name || (comment.author === currentUserId ? 'You' : 'Workspace member')

  const addNestedSubtask = (parentId: string, title: string) => addSubtask.mutateAsync({ parentId, title })

  if (!isEditing) return <div className="task-workspace-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <section className="task-workspace task-workspace-read" aria-label={`Task details: ${task.title}`}>
      <header className="task-workspace-header">
        <div className="task-workspace-crumbs"><button className="task-icon-button" aria-label="Back to task list" onClick={onClose}><ArrowLeft size={18}/></button><span>{draft.work_list || selectedTeam?.name || 'Workspace'}</span><span className="task-crumb-separator">/</span><strong>{draft.title}</strong><button className="task-copy-id" onClick={() => void copyTaskId()}><Copy size={14}/> {task.id.slice(0, 8)}</button></div>
        <div className="task-workspace-actions"><button className="task-edit-button" onClick={() => setIsEditing(true)}>Edit</button><button className="task-icon-button" aria-label="Close task details" onClick={onClose}><X size={18}/></button></div>
      </header>
      <div className="task-read-body">
        <main className="task-read-main">
          <div className="task-read-badges">{(draft.work_list || selectedTeam?.name) && <span>{draft.work_list || selectedTeam?.name}</span>}<span className={`task-read-status ${draft.status.toLowerCase()}`}>{taskStatusLabel(draft.status)}</span><span className={`task-read-priority ${draft.priority.toLowerCase()}`}>{draft.priority}</span></div>
          <h1>{draft.title}</h1>
          {draft.description?.trim() && <section className="task-read-section"><h2>Description</h2><div className="task-read-description">{draft.description}</div></section>}
          {(draft.checklist || []).length > 0 && <section className="task-read-section"><header><h2>Subtasks checklist</h2><span>{(draft.checklist || []).filter(item => item.done).length} of {(draft.checklist || []).length} complete ({Math.round((draft.checklist || []).filter(item => item.done).length / (draft.checklist || []).length * 100)}%)</span></header><div className="task-read-progress"><i style={{ width: `${Math.round((draft.checklist || []).filter(item => item.done).length / (draft.checklist || []).length * 100)}%` }}/></div><div className="task-read-checklist">{(draft.checklist || []).map((item, index) => <label key={`${item.text}-${index}`}><input type="checkbox" checked={item.done} readOnly/><span className={item.done ? 'is-done' : ''}>{item.text}</span></label>)}</div></section>}
          {(draft.readiness_state === 'WAITING_DEPENDENCY' || draft.readiness_state === 'WAITING_BUFFER' || draft.readiness_state === 'CONFLICT') && <div className="task-dependency-warning">{draft.readiness_state === 'WAITING_BUFFER' ? `Waiting for dependency buffer${draft.ready_at ? ` until ${formatDate(draft.ready_at)}` : ''}.` : draft.readiness_state === 'CONFLICT' ? 'Schedule conflict: review this task’s dependencies.' : 'Blocked until its dependencies are complete.'}</div>}
          <section className="task-read-section"><header><h2>Subtasks</h2><span>{draft.subtasks?.length || 0}</span></header>{(draft.subtasks || []).length > 0 && <TaskSubtaskTree tasks={draft.subtasks} onOpenTask={onOpenTask} onAddSubtask={addNestedSubtask}/>}<TaskSubtaskAddForm parentTitle={draft.title} onAdd={title => addNestedSubtask(task.id, title)}/></section>
          <section className="task-read-section task-read-comments"><header><h2>Comments</h2><span>{comments.data?.length || 0}</span><input aria-label="Search comments" value={commentFilter} onChange={event => setCommentFilter(event.target.value)} placeholder="Search comments"/></header>{comments.isLoading&&<p>Loading comments…</p>}{comments.isError&&<p role="alert">Comments could not be loaded. <button onClick={() => void comments.refetch()}>Retry</button></p>}{(comments.data || []).filter(comment => comment.body.toLowerCase().includes(commentFilter.trim().toLowerCase())).map(comment => <article className="task-comment" key={comment.id}><div className="task-comment-avatar">{initials(commentAuthor(comment))}</div><div><b>{commentAuthor(comment)}</b><small>{formatDate(comment.created_at)}</small><p>{comment.body}</p></div></article>)}<form className="task-comment-composer" onSubmit={event => { event.preventDefault(); if (commentText.trim()) postComment.mutate() }}><textarea aria-label="Write a comment" placeholder="Write a comment…" value={commentText} onChange={event => setCommentText(event.target.value)}/><button type="submit" disabled={!commentText.trim() || postComment.isPending}><Send size={15}/> Comment</button></form></section>
        </main>
        <aside className="task-read-sidebar">
          <h2>Task properties</h2>
          <ReadProperty label="Status" value={taskStatusLabel(draft.status)}/>
          <ReadProperty label="Assignee" value={assignedMembers.map(member => member.full_name || member.email).join(', ') || 'Unassigned'}/>
          <ReadProperty label="Priority" value={draft.priority}/>
          <ReadProperty label="Due date" value={draft.due_at ? formatDate(draft.due_at) : 'No due date'}/>
          <ReadProperty label="Team" value={selectedTeam?.name || 'No team'}/>
          <ReadProperty label="Reviewers" value={selectedReviewers.map(member => member.full_name || member.email).join(', ') || 'None'}/>
          <div className="task-read-property"><span>Work progress</span><b>{draft.progress_percent ?? 0}%</b><div className="task-read-progress"><i style={{ width: `${draft.progress_percent ?? 0}%` }}/></div></div>
          <ReadProperty label="Time estimate" value={draft.time_estimate_minutes ? `${Math.floor(draft.time_estimate_minutes / 60)}h ${draft.time_estimate_minutes % 60}m` : 'Not estimated'}/>
          {!!draft.tags?.length && <div className="task-read-property"><span>Tags</span><div className="task-read-tags">{draft.tags.map(tag => <span key={tag}>{tag}</span>)}</div></div>}
          <div className="task-read-time"><header><h3>Time tracking</h3><span>{taskTimer.data?.task_id === task.id ? 'Timer running' : 'Ready'}</span></header>{taskTimer.data?.task_id === task.id ? <div className="task-read-time-actions"><b>{(() => { const total = Math.max(0, Math.floor((clockTick - new Date(taskTimer.data.started_at).getTime()) / 1000)); return `${Math.floor(total / 3600)}h ${Math.floor((total % 3600) / 60)}m` })()}</b><button className="task-secondary-button" onClick={() => stopTimer.mutate()} disabled={stopTimer.isPending}>Stop timer</button></div> : <><input aria-label="Timer note" placeholder="What are you working on?" value={timerNote} onChange={event => setTimerNote(event.target.value)}/><button className="task-secondary-button" onClick={() => startTimer.mutate()} disabled={startTimer.isPending}>Start timer</button></>}
            <form className="task-read-log-time" onSubmit={event => { event.preventDefault(); if (Number(timeMinutes) > 0) logTime.mutate() }}><input aria-label="Minutes worked" type="number" min="1" placeholder="Minutes" value={timeMinutes} onChange={event => setTimeMinutes(event.target.value)}/><input aria-label="Time entry note" placeholder="Work note" value={timeNote} onChange={event => setTimeNote(event.target.value)}/><button type="submit" disabled={Number(timeMinutes) <= 0 || logTime.isPending}>Log time</button></form>
            <div className="task-read-work-logs">{(timeEntries.data || []).slice(0, 4).map(entry => <div key={entry.id}><span>{entry.note || 'Work logged'}</span><b>{entry.duration_minutes}m</b></div>)}{!timeEntries.data?.length && <small>No work logs yet.</small>}</div>
          </div>
        </aside>
      </div>
    </section>
  </div>

  return <div className="task-workspace-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <section className="task-workspace" aria-label={`Task details: ${task.title}`}>
      <header className="task-workspace-header">
        <div className="task-workspace-crumbs">
          <button className="task-icon-button" aria-label="Back to task list" onClick={onClose}><ArrowLeft size={18}/></button>
          <span>{draft.work_list ? 'Workspace task' : 'Personal List'}</span><span className="task-crumb-separator">/</span><strong>{draft.work_list ? 'Task' : 'Personal work'}</strong>
          <button className="task-copy-id" onClick={() => void copyTaskId()}><Copy size={14}/> {task.id.slice(0, 8)}</button>
        </div>
        <div className="task-workspace-actions"><button className="task-edit-button" onClick={() => setIsEditing(false)}><ArrowLeft size={15}/> Back to details</button><button className="task-icon-button" aria-label="Close task details" onClick={onClose}><X size={18}/></button></div>
      </header>

      <div className="task-workspace-body">
        <main className="task-detail-main">
          <div className="task-detail-title-row">
            <span className="task-kind-icon"><Circle size={17}/></span>
            <input className="task-detail-title" aria-label="Task title" value={draft.title} onChange={event => update('title', event.target.value)} />
          </div>

          <div className="task-detail-properties">
            <label className="task-property"><span><Circle size={16}/> Task type</span><select aria-label="Task type" value={draft.task_type || 'TASK'} onChange={event => update('task_type', event.target.value as NonNullable<Task['task_type']>)}><option value="TASK">Task</option><option value="MILESTONE">Milestone</option><option value="FORM_RESPONSE">Form response</option><option value="MEETING_NOTE">Meeting note</option></select></label>
            <div className="task-property"><span><Circle size={16}/> Status</span><TaskStatusPicker value={draft.status} options={statusOptions} onChange={value => update('status', value)} blocked={blockedByIncomplete}/></div>
            <div className="task-assignment-property"><span><UserRound size={16}/> Assign</span><details className="task-assignment-picker"><summary>{selectedTeam?.name ? `${selectedTeam.name} · ` : ''}{assignedMembers.length ? assignedMembers.map(member => member.full_name || member.email).join(', ') : 'Select a team and members'} <ChevronDown size={14}/></summary><div className="task-assignment-menu"><label className="task-assignment-team"><span>Team</span><select aria-label="Task team" value={draft.team_id || ''} onChange={event => update('team_id', event.target.value || null)}><option value="">No team</option>{teams.map(team => <option key={team.id} value={team.id}>{team.name}</option>)}</select></label><section className="task-assignment-members"><header><b>{selectedTeam ? `${selectedTeam.name} members` : 'Workspace members'}</b><small>{assignedMembers.length} selected</small></header>{teamMembers.isLoading&&selectedTeam&&<p>Loading team members…</p>}{teamMembers.isError&&selectedTeam&&<p className="warning">Could not load team members. <button type="button" onClick={()=>void teamMembers.refetch()}>Retry</button></p>}{!teamMembers.isLoading&&!teamMembers.isError&&selectableMembers.map(member => <label key={member.user_id}><input type="checkbox" aria-label={member.full_name || member.email} checked={draft.assignee_ids.includes(member.user_id)} onChange={() => toggleAssignee(member.user_id)}/><span className="task-member-avatar">{initials(member.full_name || member.email)}</span><span>{member.full_name || member.email}</span></label>)}{!teamMembers.isLoading&&!teamMembers.isError&&!selectableMembers.length&&<p>{selectedTeam?'No active members are available in this team.':'No active workspace members are available.'}</p>}</section>{assignedMembers.length>0&&<div className="task-assignee-allocations"><header><b>Effort allocation</b><span className={allocationsValid?'':'invalid'}>{allocationTotal}% / 100%</span></header>{assignedMembers.map(member=>{const allocation=assigneeAllocations.find(row=>row.user_id===member.user_id)?.allocation_percent??0;return <label key={member.user_id}><span>{member.full_name||member.email}</span><span className="task-assignee-allocation-input"><input type="number" min="1" max="100" aria-label={`${member.full_name||member.email} effort allocation percent`} value={allocation} onChange={event=>updateAssigneeAllocation(member.user_id,Math.max(1,Math.min(100,Number(event.target.value)||1)))}/><small>%</small></span></label>})}</div>}</div></details></div>
            <label className="task-property"><span><CalendarDays size={16}/> Due date</span><input aria-label="Task due date" type="date" value={draft.due_at?.slice(0, 10) || ''} onInput={event => updateDueDate(event.currentTarget.value)} onChange={event => updateDueDate(event.target.value)}/></label>
            <label className="task-property"><span><Circle size={16}/> Priority</span><select aria-label="Task priority" value={draft.priority} onChange={event => update('priority', event.target.value as Task['priority'])}>{priorities.map(value => <option key={value} value={value}>{value[0] + value.slice(1).toLowerCase()}</option>)}</select></label>
            <label className="task-property"><span><Tag size={16}/> Tags</span><input aria-label="Task tags" value={(draft.tags || []).join(', ')} placeholder="Add tags" onChange={event => update('tags', event.target.value.split(',').map(tag => tag.trim()).filter(Boolean))}/></label>
            <label className="task-property"><span><ListChecks size={16}/> Time estimate</span><span className="task-estimate-input"><input aria-label="Task estimate in minutes" type="number" min="0" value={draft.time_estimate_minutes ?? ''} placeholder="Minutes" onChange={event => update('time_estimate_minutes', event.target.value ? Number(event.target.value) : null)}/><small>min</small></span></label>
            <div className="task-property"><span><ListChecks size={16}/> Track time</span><span className="task-timer-control">{taskTimer.data?.task_id === task.id ? <><b>{(() => { const total = Math.max(0, Math.floor((clockTick - new Date(taskTimer.data.started_at).getTime()) / 1000)); return `${Math.floor(total / 3600)}h ${Math.floor((total % 3600) / 60)}m ${total % 60}s` })()}</b><button type="button" className="task-secondary-button" onClick={() => stopTimer.mutate()} disabled={stopTimer.isPending}>Stop</button></> : taskTimer.data ? <small>Timer running on another task</small> : <><input aria-label="Timer note" placeholder="What are you working on?" value={timerNote} onChange={event => setTimerNote(event.target.value)}/><input aria-label="Timer tags, comma separated" placeholder="Tags" value={timerTags} onChange={event=>setTimerTags(event.target.value)}/><label className="task-time-billable"><input type="checkbox" checked={timerBillable} onChange={event=>setTimerBillable(event.target.checked)}/> Billable</label><button type="button" className="task-secondary-button" onClick={() => startTimer.mutate()} disabled={startTimer.isPending}>Start</button></>}</span></div>
            <div className="task-property"><span><Circle size={16}/> Work progress</span><span className="task-progress-value"><b>{draft.progress_percent ?? 0}%</b><span className="task-progress-track"><i style={{ width: `${draft.progress_percent ?? 0}%` }}/></span></span></div>
          </div>
          {selectedTeam&&(teamMembers.isLoading?<p className="task-team-membership-note">Loading {selectedTeam.name} members…</p>:teamMembers.isError?<p className="task-team-membership-note warning">Could not load team members. <button type="button" onClick={()=>void teamMembers.refetch()}>Retry</button></p>:outsideTeamIds.length>0?<p className="task-team-membership-note warning">Remove assignees and reviewers outside {selectedTeam.name} before saving. New selections are limited to team members.</p>:<p className="task-team-membership-note">Assignees and reviewers are selected from {selectedTeam.name} members.</p>)}

          <details className="task-planning-details" open>
            <summary><span>Planning &amp; review</span><span>Schedule, buffers, and approvals <ChevronDown size={15}/></span></summary>
            <div className="task-detail-properties task-detail-properties-secondary">
            <div className="task-property"><span><UserRound size={16}/> Reviewers</span><details className="task-picker"><summary>{selectedReviewers.length ? selectedReviewers.map(member => member.full_name).join(', ') : 'Add reviewers'} <ChevronDown size={14}/></summary><div className="task-picker-menu">{selectableMembers.map(member => <label key={member.user_id}><input type="checkbox" aria-label={`Reviewer ${member.full_name || member.email}`} checked={(draft.reviewer_ids || []).includes(member.user_id)} onChange={() => toggleReviewer(member.user_id)}/><span className="task-member-avatar">{initials(member.full_name || member.email)}</span><span>{member.full_name || member.email}</span></label>)}</div></details></div>
            <label className="task-property"><span><UserRound size={16}/> Review policy</span><select aria-label="Review policy" value={draft.review_policy || 'NONE'} onChange={event => update('review_policy', event.target.value as NonNullable<Task['review_policy']>)}><option value="NONE">No review</option><option value="ANY">Any reviewer</option><option value="ALL">All reviewers</option><option value="QUORUM">Quorum</option></select></label>
            {draft.review_policy === 'QUORUM' && <label className="task-property"><span><UserRound size={16}/> Required approvals</span><span className="task-estimate-input"><input aria-label="Review quorum" type="number" min="1" max={Math.max(1, selectedReviewers.length)} value={draft.review_quorum || 1} onChange={event => update('review_quorum', Math.max(1, Number(event.target.value) || 1))}/><small>reviewers</small></span></label>}
            <label className="task-property"><span><CalendarDays size={16}/> Planned start</span><input aria-label="Planned start" type="date" value={draft.planned_start_date || draft.planned_start_at?.slice(0,10) || ''} onInput={event=>update('planned_start_date',event.currentTarget.value || null)} onChange={event=>update('planned_start_date',event.target.value || null)}/></label>
            <label className="task-property"><span><ListChecks size={16}/> Planned duration</span><span className="task-estimate-input"><input aria-label="Planned duration in minutes" type="number" min="1" value={draft.planned_duration_minutes??''} placeholder="Minutes" onChange={event=>update('planned_duration_minutes',event.target.value?Number(event.target.value):null)}/><small>min</small></span></label>
            <div className="task-property"><span><CalendarDays size={16}/> Forecast start</span><span className="task-property-value">{draft.forecast_start_at ? formatDate(draft.forecast_start_at) : 'Set a planned start or forecastable dependency'}</span></div>
            <div className="task-property"><span><CalendarDays size={16}/> Forecast finish</span><span className="task-property-value">{draft.forecast_end_at ? formatDate(draft.forecast_end_at) : 'Set a planned start and duration'}</span></div>
            <label className="task-property"><span><CalendarDays size={16}/> Dependency buffer</span><span className="task-estimate-input"><input aria-label="Dependency buffer in minutes" type="number" min="0" value={draft.dependency_buffer_minutes??0} onChange={event=>update('dependency_buffer_minutes',Math.max(0,Number(event.target.value)||0))}/><small>min</small></span></label>
            </div>
          </details>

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
              <div className="task-schedule-revision-dates"><span>Planned start <b>{revision.planned_start_date|| (revision.planned_start_at?formatDate(revision.planned_start_at):'Not set')}</b></span><span>Forecast start <b>{revision.forecast_start_at?formatDate(revision.forecast_start_at):'Not ready'}</b></span><span>Forecast finish <b>{revision.forecast_finish_at?formatDate(revision.forecast_finish_at):'Not scheduled'}</b></span><span>Duration <b>{revision.planned_duration_minutes==null?'Not set':`${revision.planned_duration_minutes} min`}</b></span><span>Buffer <b>{revision.dependency_buffer_minutes} min</b></span></div>
            </article>)}
            {!scheduleRevisions.isLoading&&!scheduleRevisions.isError&&!scheduleRevisions.data?.length&&<p className="task-team-membership-note">Schedule history appears once a planned start, due date, or duration is saved.</p>}
          </div>

          <label className="task-description-field"><span>Description</span><textarea aria-label="Task description" placeholder="Add a description, acceptance criteria, or useful context…" value={draft.description || ''} onChange={event => update('description', event.target.value)}/></label>

          <div className="task-detail-section task-custom-fields">
            <header><h2>Custom fields</h2><span>{customFields.data?.length || 0}</span></header>
            {(customFields.data || []).map(field => <label className="task-property" key={field.id}><span>{field.name}</span>{field.field_type === 'CHECKBOX' ? <input aria-label={field.name} type="checkbox" checked={field.value === true} onChange={event => saveCustomField.mutate({ fieldId: field.id, value: event.target.checked })}/> : field.field_type === 'DROPDOWN' ? <select aria-label={field.name} value={String(field.value ?? '')} onChange={event => saveCustomField.mutate({ fieldId: field.id, value: event.target.value || null })}><option value="">Select…</option>{field.options.map(option => <option key={option} value={option}>{option}</option>)}</select> : <input aria-label={field.name} type={field.field_type === 'NUMBER' ? 'number' : field.field_type === 'DATE' ? 'date' : 'text'} defaultValue={field.value == null ? '' : String(field.value)} onBlur={event => { const raw = event.target.value; const value = raw === '' ? null : field.field_type === 'NUMBER' ? Number(raw) : raw; if (value !== field.value) saveCustomField.mutate({ fieldId: field.id, value }) }}/>}</label>)}
            <details className="task-add-field"><summary><Plus size={15}/> Add fields</summary><form onSubmit={event => { event.preventDefault(); if (newFieldName.trim()) createField.mutate() }}><input aria-label="New custom field name" placeholder="Field name" value={newFieldName} onChange={event => setNewFieldName(event.target.value)}/><select aria-label="New custom field type" value={newFieldType} onChange={event => setNewFieldType(event.target.value as TaskCustomField['field_type'])}><option value="TEXT">Text</option><option value="NUMBER">Number</option><option value="DATE">Date</option><option value="DROPDOWN">Dropdown</option><option value="CHECKBOX">Checkbox</option></select>{newFieldType === 'DROPDOWN' && <input aria-label="Custom field options" placeholder="Options, separated by commas" value={newFieldOptions} onChange={event => setNewFieldOptions(event.target.value)}/>}<button type="submit" className="task-secondary-button" disabled={!newFieldName.trim() || createField.isPending || (newFieldType === 'DROPDOWN' && !newFieldOptions.trim())}>{createField.isPending ? 'Adding…' : 'Add field'}</button></form></details>
          </div>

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
            {!(workItems.data?.results.length)&&Number(draft.progress_percent||0)>0&&<p className="task-team-membership-note warning">This task already has manual progress. Weighted slices must be planned before manual progress updates to avoid rewriting the progress baseline.</p>}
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
            {workItems.data?.results.length?<p className="task-team-membership-note">Progress is calculated from the weighted work plan. Complete or reopen a work item to record a progress update.</p>:<form className="task-inline-add task-progress-form" onSubmit={event=>{event.preventDefault();if(progressNote.trim())updateProgress.mutate()}}><input aria-label="Updated progress percent" type="number" min="0" max="100" value={progressPercent} onChange={event=>setProgressPercent(event.target.value)}/><input aria-label="Progress update note" placeholder="What changed since the last update?" value={progressNote} onChange={event=>setProgressNote(event.target.value)}/><button type="submit" aria-label="Record progress update" disabled={!progressNote.trim()||updateProgress.isPending}><Plus size={16}/></button></form>}
          </div>
          <div className="task-detail-section">
            <header><h2>Progress checkpoints</h2><span>{checkpoints.data?.length||0}</span></header>
            {(checkpoints.data||[]).map((checkpoint:TaskCheckpoint)=><div className="task-dependency-row task-checkpoint-row" key={checkpoint.id}><Circle size={15}/><span>{checkpoint.target_percent}% · {checkpoint.title}</span><input aria-label={`${checkpoint.title} target date`} type="date" value={checkpoint.target_at?.slice(0,10)||''} onChange={event=>updateCheckpoint.mutate({checkpointId:checkpoint.id,target_at:event.target.value?new Date(`${event.target.value}T12:00:00`).toISOString():null})}/><small>{checkpoint.state.toLowerCase().replaceAll('_',' ')}</small></div>)}
            <form className="task-inline-add task-checkpoint-form" onSubmit={event=>{event.preventDefault();if(checkpointTitle.trim())addCheckpoint.mutate()}}><input aria-label="Checkpoint title" placeholder="Checkpoint deliverable" value={checkpointTitle} onChange={event=>setCheckpointTitle(event.target.value)}/><input aria-label="Checkpoint target percent" type="number" min="1" max="100" value={checkpointPercent} onChange={event=>setCheckpointPercent(event.target.value)}/><input aria-label="Checkpoint target date" type="date" value={checkpointTargetDate} onChange={event=>setCheckpointTargetDate(event.target.value)}/><button type="submit" aria-label="Add checkpoint" disabled={!checkpointTitle.trim()||addCheckpoint.isPending}><Plus size={16}/></button></form>
          </div>
          <div className="task-detail-section">
            <header><h2>Actual time</h2><span>{Math.round((timeEntries.data||[]).reduce((sum: number, entry: TaskTimeEntry)=>sum+entry.duration_minutes,0)/60*10)/10} h logged</span></header>
            {(timeEntries.data||[]).map((entry:TaskTimeEntry)=><div className="task-dependency-row" key={entry.id}><ListChecks size={15}/><span>{entry.duration_minutes} min · {entry.note||'Work logged'}{entry.is_billable?' · Billable':''}{entry.tags?.length?` · ${entry.tags.join(', ')}`:''}</span><small>{new Date(entry.started_at).toLocaleDateString()}</small></div>)}
            <form className="task-inline-add task-time-entry-form" onSubmit={event=>{event.preventDefault();if(Number(timeMinutes)>0)logTime.mutate()}}><input aria-label="Minutes worked" type="number" min="1" placeholder="Minutes worked" value={timeMinutes} onChange={event=>setTimeMinutes(event.target.value)}/><input aria-label="Time entry note" placeholder="What did you work on?" value={timeNote} onChange={event=>setTimeNote(event.target.value)}/><input aria-label="Time entry tags, comma separated" placeholder="Tags" value={timeTags} onChange={event=>setTimeTags(event.target.value)}/><label className="task-time-billable"><input type="checkbox" checked={timeBillable} onChange={event=>setTimeBillable(event.target.checked)}/> Billable</label><button type="submit" aria-label="Log time" disabled={Number(timeMinutes)<=0||logTime.isPending}><Plus size={16}/></button></form>
          </div>
          <div className="task-detail-section">
            <header><h2>Checklist</h2><span>{(draft.checklist || []).filter(item => item.done).length}/{(draft.checklist || []).length} complete</span></header>
            <div className="task-checklist-items">{(draft.checklist || []).map((item, index) => <label key={`${item.text}-${index}`}><input type="checkbox" checked={item.done} onChange={() => updateChecklist(index)}/><span className={item.done ? 'is-done' : ''}>{item.text}</span></label>)}</div>
            <form className="task-inline-add" onSubmit={event => { event.preventDefault(); addChecklistItem() }}><input aria-label="New checklist item" placeholder="Add checklist item" value={checklistText} onChange={event => setChecklistText(event.target.value)}/><button type="submit" aria-label="Add checklist item" disabled={!checklistText.trim()}><Plus size={16}/></button></form>
          </div>

          <div className="task-detail-section">
            <header><h2>Subtasks</h2><span>{draft.subtasks?.length || 0}</span></header>
            {(draft.subtasks || []).length > 0 && <TaskSubtaskTree tasks={draft.subtasks} onOpenTask={onOpenTask} onAddSubtask={addNestedSubtask}/>}
            <form className="task-inline-add" onSubmit={event => { event.preventDefault(); if (subtaskTitle.trim()) addSubtask.mutate({parentId:task.id,title:subtaskTitle.trim()}) }}><input aria-label="New subtask title" placeholder="Add a subtask" value={subtaskTitle} onChange={event => setSubtaskTitle(event.target.value)}/><button type="submit" aria-label="Create subtask" disabled={!subtaskTitle.trim() || addSubtask.isPending}><Plus size={16}/></button></form>
          </div>

          <div className="task-detail-section">
            <header><h2>Dependencies</h2><span>{(draft.dependency_ids || []).length}</span></header>
            {draft.readiness_state === 'WAITING_DEPENDENCY' && <p className="task-dependency-warning" role="status">Waiting for each predecessor's release condition.</p>}
            {draft.readiness_state === 'WAITING_BUFFER' && <p className="task-dependency-warning" role="status">Buffer period in progress. Earliest start: {draft.ready_at ? formatDate(draft.ready_at) : 'calculating'}.</p>}
            {draft.readiness_state === 'CONFLICT' && <p className="task-dependency-warning" role="alert">Schedule conflict: a predecessor release condition is no longer satisfied after this task started. Review the task plan before continuing.</p>}
            {draft.ready_at && <p className="task-dependency-ready">Forecast ready {formatDate(draft.ready_at)} · includes {draft.dependency_buffer_minutes || 0} min buffer</p>}
            {(draft.dependency_ids || []).map(id => {
              const linked = candidates.find(candidate => candidate.id === id)
              const edge = dependencyEdges.data?.find(item=>item.predecessor_id===id)
              return <div className="task-edge-config" key={id}><div className="task-dependency-row"><Link2 size={15}/><span>{linked?.title || edge?.predecessor_title || 'Linked task'}</span><button aria-label={`Remove dependency ${linked?.title || edge?.predecessor_title || 'linked task'}`} onClick={() => { toggleDependency(id); removeDependency.mutate(id) }}><X size={14}/></button></div>{edge && <div className="task-edge-options"><label>Release when<select aria-label={`Release condition for ${linked?.title || edge.predecessor_title || 'dependency'}`} value={edge.release_condition} onChange={event=>saveDependencyEdge.mutate({...edge,release_condition:event.target.value as TaskDependencyEdge['release_condition']})}><option value="COMPLETE">Task is complete</option><option value="APPROVED">Task is approved</option><option value="DEPLOYED">Deployment succeeds</option></select></label><label>Buffer override<input aria-label={`Buffer override for ${linked?.title || edge.predecessor_title || 'dependency'}`} type="number" min="0" placeholder={`${draft.dependency_buffer_minutes||0} min default`} defaultValue={edge.buffer_override_minutes??''} onBlur={event=>{const value=event.target.value===''?null:Number(event.target.value);if(value!==edge.buffer_override_minutes)saveDependencyEdge.mutate({...edge,buffer_override_minutes:value})}}/><small>minutes</small></label></div>}</div>
            })}
            <details className="task-dependency-picker"><summary><Plus size={15}/> Relate an item or add dependency</summary><div className="task-picker-menu">{candidates.filter(candidate => candidate.id !== task.id).map(candidate => <label key={candidate.id}><input type="checkbox" checked={(draft.dependency_ids || []).includes(candidate.id)} onChange={() => toggleDependency(candidate.id)}/><span>{candidate.title}</span></label>)}</div></details>
          </div>

          <div className="task-detail-section">
            <header><h2>Deployment history</h2><span>{deployments.data?.length || 0}</span></header>
            {(deployments.data || []).map(attempt=><div className="task-dependency-row" key={attempt.id}><Circle size={15}/><span><b>{attempt.outcome}</b>{attempt.environment ? ` · ${attempt.environment}` : ''}{attempt.version ? ` · ${attempt.version}` : ''}{attempt.note ? ` · ${attempt.note}` : ''}</span><small>{formatDate(attempt.attempted_at)}</small></div>)}
            {currentMember && ['OWNER','ADMIN'].includes(currentMember.role) && <form className="task-inline-add task-deployment-form" onSubmit={event=>{event.preventDefault();recordDeployment.mutate()}}><select aria-label="Deployment outcome" value={deploymentOutcome} onChange={event=>setDeploymentOutcome(event.target.value as TaskDeploymentAttempt['outcome'])}><option value="SUCCEEDED">Succeeded</option><option value="FAILED">Failed</option></select><input aria-label="Deployment environment" placeholder="Environment" value={deploymentEnvironment} onChange={event=>setDeploymentEnvironment(event.target.value)}/><input aria-label="Deployment version" placeholder="Version / build" value={deploymentVersion} onChange={event=>setDeploymentVersion(event.target.value)}/><input aria-label="Deployment note" placeholder="Result details" value={deploymentNote} onChange={event=>setDeploymentNote(event.target.value)}/><button type="submit" aria-label="Record deployment result" disabled={recordDeployment.isPending}><Plus size={16}/></button></form>}
            <small>Deployment results are manually recorded here; this does not run a deploy pipeline.</small>
          </div>

          <footer className="task-detail-savebar"><span>{teamMembers.isError?'Team membership could not be loaded. Retry before saving.':outsideTeamIds.length?'Resolve team membership for assignees/reviewers before saving.':!allocationsValid?'Assignee effort allocations must total 100%.':save.isError ? 'Changes could not be saved.' : 'Changes are saved when you click Save.'}</span><button className="task-primary-button" disabled={save.isPending || teamMembers.isLoading || teamMembers.isError || outsideTeamIds.length>0 || !allocationsValid || !draft.title.trim()} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Save changes'}</button></footer>
        </main>

        <aside className="task-comments-panel">
          <header><div><MessageSquare size={17}/><h2>Comments</h2><span>{comments.data?.length || 0}</span></div><input aria-label="Search comments" value={commentFilter} onChange={event => setCommentFilter(event.target.value)} placeholder="Search"/></header>
          <div className="task-comments-list" aria-live="polite">
            {comments.isLoading && <p className="task-comments-message">Loading comments…</p>}
            {comments.isError && <div className="task-comments-message" role="alert">Comments could not be loaded. <button onClick={() => void comments.refetch()}>Retry</button></div>}
            {!comments.isLoading && !comments.isError && taskComments.length === 0 && <div className="task-comments-empty"><MessageSquare size={26}/><strong>{commentFilter ? 'No matching comments' : 'Start the conversation'}</strong><p>Share a progress update, ask a question, or call out a blocker.</p></div>}
            {taskComments.map(comment => <article className="task-comment" key={comment.id}><span className="task-comment-avatar">{initials(commentAuthor(comment))}</span><div><header><b>{commentAuthor(comment)}</b><time>{formatDate(comment.created_at)}</time></header><p>{comment.body}</p></div></article>)}
          </div>
          <form className="task-comment-composer" onSubmit={event => { event.preventDefault(); if (commentText.trim()) postComment.mutate() }}>
            <textarea aria-label="Write a comment" placeholder="Write a comment…" value={commentText} onChange={event => setCommentText(event.target.value)}/>
            <div><span>Comments notify task participants.</span><button type="submit" aria-label="Post comment" disabled={!commentText.trim() || postComment.isPending}><Send size={16}/>{postComment.isPending ? 'Posting…' : 'Send'}</button></div>
          </form>
        </aside>
      </div>
    </section>
  </div>
}

function ReadProperty({ label, value }: { label: string; value: string }) {
  return <div className="task-read-property"><span>{label}</span><b>{value}</b></div>
}

function TaskSubtaskAddForm({ parentTitle, onAdd }: { parentTitle: string; onAdd: (title: string) => Promise<unknown> }) {
  const [title, setTitle] = useState('')
  const [isSaving, setIsSaving] = useState(false)
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const value = title.trim()
    if (!value || isSaving) return
    setIsSaving(true)
    try {
      await onAdd(value)
      setTitle('')
    } catch {
      // The task mutation reports the failure to the user.
    } finally {
      setIsSaving(false)
    }
  }
  return <details className="task-subtask-add"><summary><Plus size={14}/> Add subtask</summary><form onSubmit={event => void submit(event)}><input aria-label={`Subtask title under ${parentTitle}`} placeholder={`Add a subtask to ${parentTitle}`} value={title} onChange={event => setTitle(event.target.value)}/><button type="submit" aria-label={`Create subtask under ${parentTitle}`} disabled={!title.trim() || isSaving}><Plus size={15}/></button></form></details>
}

function TaskSubtaskTree({ tasks, onOpenTask, onAddSubtask, depth = 0 }: { tasks: Task[]; onOpenTask: (task: Task) => void; onAddSubtask: (parentId: string, title: string) => Promise<unknown>; depth?: number }) {
  return <div className="task-subtask-tree">{tasks.map(subtask => <div className="task-subtask-tree-node" key={subtask.id}>
    <div className="task-subtask-tree-row" style={{ marginLeft: `${depth * 22}px` }}><button className="task-subtask-row" onClick={() => onOpenTask(subtask)}><Circle size={15}/><span>{subtask.title}</span><small>{taskStatusLabel(subtask.status)}</small></button><TaskSubtaskAddForm parentTitle={subtask.title} onAdd={title => onAddSubtask(subtask.id, title)}/></div>
    {(subtask.subtasks || []).length > 0 && <TaskSubtaskTree tasks={subtask.subtasks} onOpenTask={onOpenTask} onAddSubtask={onAddSubtask} depth={depth + 1}/>}
  </div>)}</div>
}
