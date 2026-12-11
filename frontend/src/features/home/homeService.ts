import { http } from '../../core/api/http'

function postTask(path: string, payload: TaskCreatePayload, workspaceId?: string, files?: File[]) {
  const headers: Record<string, string> = workspaceId ? { 'X-Workspace-ID': workspaceId } : {}
  if (!files?.length) return http.post<Task>(path, payload, { headers })
  const body = new FormData()
  body.set('task', JSON.stringify(payload))
  files.forEach(file => body.append('attachments', file))
  return http.post<Task>(path, body, { headers: { ...headers, 'Content-Type': 'multipart/form-data' }, timeout: 120000 })
}

export type TaskStatusOption = { code: string; name: string; category: 'NOT_STARTED'|'ACTIVE'|'DONE'|'CLOSED'; color: string; position: number }
export type TaskCreatePayload = Partial<Task> & { checkpoint_titles?: string[]; watcher_overrides?: Record<string, "VIEW"|"MANAGE"|"EXCLUDE"> }
export type Task = { source?: { space_id:string; space_name:string; list_id:string; list_name:string; project?:{id:string;name:string}|null }|null; can_update_assigned_status?: boolean; linked_assignment?: { sourceId:string; sourceName:string; role:"ASSIGNED"|"ACCOUNTABLE"|"CREATED"|"PROJECT_LINK"; projectName?:string; projectId?:string; sharedReadOnly?:boolean; canUpdate:boolean; asSourceManager?:boolean }; visible_collaboration_team_ids?: string[]; id: string; owner_id?: string; workspace_id?:string; workspace_name?:string; workspace_time_zone?:string; assignee_details?:{id:string;name:string}[]; team_id?:string|null; team_name?:string|null; accountable_person_id?:string|null; accountable_person_name?:string|null; accountability_source?:'NONE'|'MANAGER'|'MANUAL'; accountability_mode_changed?:boolean; created_at?: string; updated_at?: string; title: string; description: string; status: string; available_statuses?: TaskStatusOption[]; completed_at?: string|null; priority: 'URGENT'|'HIGH'|'NORMAL'|'LOW'; task_type?: 'TASK'|'MILESTONE'|'FORM_RESPONSE'|'MEETING_NOTE'; time_estimate_minutes?: number|null; tags?: string[]; checklist?: {text:string;done:boolean}[]; dependency_ids?: string[]; dependency_edges?:TaskDependencyEdge[]; dependency_buffer_minutes?: number; schedule_buffer_days?: number; is_blocked?: boolean; is_waiting_buffer?:boolean; readiness_state?:'WAITING_DEPENDENCY'|'WAITING_BUFFER'|'CONFLICT'|'READY'; ready_at?: string|null; forecast_start_at?:string|null; forecast_end_at?: string|null; work_list?: string|null; work_list_name?: string|null; work_group?: string|null; list_ids?: string[]; due_at: string|null; planned_start_date?: string|null; planned_start_at?: string|null; planned_duration_minutes?: number|null; scheduled_work_days?:number|null; planned_due_at?:string|null; actual_start_at?:string|null; progress_percent?: number; progress_breakdown?: { checkpoints:number; completed_checkpoints:number; subtasks?:number }; parent: string|null; assignee_ids: string[]; assignee_allocations?: {user_id:string;allocation_percent:number}[]; agent_assignee_ids?:string[]; agent_assignee_allocations?:{agent_id:string;allocation_percent:number}[]; assigned_agents?:{id:string;name:string;kind:string;state:string;allocation_percent:number}[]; reviewer_ids?: string[]; review_policy?: 'NONE'|'ANY'|'ALL'|'QUORUM'; review_quorum?: number; subtasks: Task[] }
export type TaskDependencyEdge = { id:string; predecessor_id:string; predecessor_title?:string; relation_type:'FS'|'FF'|'IN'; release_condition:'COMPLETE'|'APPROVED'|'DEPLOYED'; buffer_override_minutes:number|null; position:number }
export type TaskDeploymentAttempt = { id:string; outcome:'SUCCEEDED'|'FAILED'; environment:string; version:string; note:string; actor_id:string; attempted_at:string }
export type TaskScheduleRevision = { id:string; revision:number; kind:'BASELINE'|'PLAN_CHANGE'|'FORECAST'; planned_start_date:string|null; planned_start_at:string|null; due_at:string|null; planned_duration_minutes:number|null; dependency_buffer_minutes:number; forecast_start_at:string|null; forecast_finish_at:string|null; cause:string; cause_task_id:string|null; actor_id:string|null; reason:string; created_at:string }
export type TaskAssignmentSnapshot = {team_id:string|null;team_name:string|null;assignees:{user_id:string;name:string;allocation_percent:number}[];reviewer_ids:{user_id:string;name:string}[];agents:{agent_id:string;name:string;allocation_percent:number}[]}
export type TaskAssignmentEvent = {id:string;actor_id:string|null;actor_name:string;action:string;metadata:{before:TaskAssignmentSnapshot;after:TaskAssignmentSnapshot};created_at:string}
export type InboxItem = { workspace_id?: string; workspace_name?: string; id: string; kind?: 'GENERAL'|'TASK_CREATED'|'TASK_BLOCKER'; task_id?: string|null; blocker_id?: string|null; title: string; summary: string; state: 'PRIMARY'|'OTHER'|'LATER'|'CLEARED'; is_read: boolean; created_at: string }
export type Post = { id: string; title: string; body: string; channel: string; post_type: string; scheduled_for: string|null; mentioned_user_ids:string[]; mention_all:boolean; created_at: string }
export type MeetingAgendaItem = {id:string;meeting:string;title:string;details:string;owner_id:string|null;owner_name:string|null;planned_minutes:number|null;state:'OPEN'|'DISCUSSED'|'DEFERRED';position:number;capture_timestamp?:string}
export type MeetingDecision = {id:string;meeting:string;agenda_item:string|null;text:string;rationale:string;owner_id?:string|null;owner_name?:string|null;decided_on?:string|null;recorded_by:string|null;recorded_by_name:string|null}
export type MeetingActionItem = {id:string;meeting:string;agenda_item:string|null;title:string;description:string;team_id:string|null;team_name:string|null;assignee_ids:string[];reviewer_ids:string[];dependency_ids:string[];assignees_detail:{id:string;name:string;email:string}[];reviewers_detail:{id:string;name:string;email:string}[];due_at:string|null;time_estimate_minutes:number|null;priority:'URGENT'|'HIGH'|'NORMAL'|'LOW';state:'OPEN'|'CONVERTED'|'CANCELLED';task:string|null;linked_task:{id:string;title:string;status:string;completed_at:string|null;due_at:string|null;progress_percent:number}|null}
export type MeetingAttendee = {user_id?:string|null;email:string;name?:string|null;role:'REQUIRED'|'OPTIONAL'}
export type MeetingTemplate='BLANK'|'WEEKLY_REVIEW'|'STANDUP'|'RETROSPECTIVE'|'ONE_ON_ONE'|'CLIENT_CALL'
export type Meeting = { owner_id?:string; time_zone?:string; duration_minutes?:number; location_or_link?:string; template?:MeetingTemplate; project_id?:string|null; sharing?:'WORKSPACE'|'ATTENDEES'; attendees?:MeetingAttendee[]; notes_rich?:string;capture_teams_notes?:boolean;teams_notes_checked_at?:string|null; id: string; title: string; starts_at: string; ends_at: string; notes: string; summary:string; mom_status:'PREPARING'|'IN_PROGRESS'|'DRAFT'|'IN_REVIEW'|'PUBLISHED'|'ARCHIVED';published_at:string|null;participants:string[];teams_event_id:string|null;teams_join_url:string;teams_web_url:string;teams_last_synced_at:string|null;zoom_meeting_id:string|null;zoom_join_url:string;zoom_last_synced_at:string|null;google_event_id:string|null;google_meet_url:string;google_last_synced_at:string|null;agenda_items:MeetingAgendaItem[];decisions:MeetingDecision[];action_items:MeetingActionItem[] }
export type TeamsConnectionStatus = {configured:boolean;redirect_uri?:string;connected:boolean;account:{name:string;email:string}|null;connected_at:string|null;last_synced_at:string|null;scopes:string[];transcripts_enabled?:boolean}
export type ZoomConnectionStatus = TeamsConnectionStatus
export type Comment = { id: string; task: string; author: string; assignee: string|null; parent: string|null; body: string; resolved_at: string|null; is_read: boolean; created_at: string }
export type TaskCheckpoint = { id:string; sequence:number; target_percent:number; title:string; target_at:string|null; state:"UPCOMING"|"IN_PROGRESS"|"SUBMITTED"|"ACCEPTED"|"CHANGES_REQUESTED"; created_at:string }
export type TaskWorkItem = { id:string; sequence:number; title:string; weight_percent:number; target_at:string|null; is_completed:boolean; completed_at:string|null; completed_by_id:string|null; created_at:string; updated_at:string }
export type TaskWorkPlan = { results:TaskWorkItem[]; planned_percent:number; progress_percent:number }
export type TaskWorkItemComment = { id: string; body: string; author_name: string; created_at: string }
export type TaskWorkItemComments = { results: TaskWorkItemComment[]; can_comment: boolean }
export type TaskWorkItemResult = { work_item:TaskWorkItem; planned_percent:number; progress_percent:number }
export type TaskTimeEntry = { id:string; user_id:string; duration_minutes:number; note:string; is_billable?:boolean; tags?:string[]; started_at:string; created_at:string }
export type TaskTimer = { id:string; task_id:string; user_id:string; started_at:string; note:string; is_billable?:boolean; tags?:string[] }
export type TaskCustomField = { id:string; name:string; field_type:'TEXT'|'NUMBER'|'DATE'|'DROPDOWN'|'CHECKBOX'; options:string[]; value:string|number|boolean|null }
export type TaskFieldDefinitionInput = Pick<TaskCustomField,'name'|'field_type'|'options'>
export type TaskProgressUpdate = { id:string; progress_percent:number; note:string; author_id:string; created_at:string }
export type TaskReviewCycle = { id:string; task:string; requested_by_name:string; reviewer_ids:string[]; policy:'ANY'|'ALL'|'QUORUM'; quorum_required:number; state:'PENDING'|'APPROVED'|'CHANGES_REQUESTED'; decisions:{id:string;reviewer_id:string;reviewer_name:string;decision:'APPROVE'|'CHANGES_REQUESTED';note:string;created_at:string}[]; created_at:string; closed_at:string|null }
export type TaskStatus = { id:string; name:string; color:string; category?:'NOT_STARTED'|'ACTIVE'|'DONE'|'CLOSED'; position:number }
export type OverviewSummary = { counts: { open_tasks: number; overdue_tasks: number; completed_tasks: number; unread_inbox: number }; recent_tasks: Task[]; upcoming_meetings: Meeting[]; task_statuses: TaskStatus[] }
export type OverviewWidget = { key:string; type:string; settings:Record<string,unknown> }
export type OverviewPreferences = { widgets:OverviewWidget[]; configured:boolean; updated_at?:string }
export type OverviewWorkspace = {id:string;name:string;time_zone:string;role:string}
export type OverviewTaskPage = OverviewSummary & {workspaces:OverviewWorkspace[];count:number;task_count:number;limit:number;offset:number;next_offset:number|null;results:Task[]}
export type OverviewTaskViewConfiguration = {view?:'TABLE'|'GANTT'|'CALENDAR'|'KANBAN';workspace_filter?:string;search?:string;status?:string;priority?:string;assignee?:string;sort?:'UPDATED'|'TARGET_DATE'|'TITLE'|'PRIORITY';calendar_date?:string;gantt_scale?:'DAY'|'WEEK'|'MONTH';priority_colors?:Partial<Record<Task['priority'],string>>}
export type OverviewTaskViewPreference = {scope:'ALL_WORKSPACES'|'WORKSPACE';configuration:OverviewTaskViewConfiguration;configured:boolean;updated_at?:string}
type Page<T> = { results: T[] }
const rows = <T,>(data: T[]|Page<T>) => Array.isArray(data) ? data : data.results

export const homeApi = {
  overview: async () => (await http.get('/home/overview/')).data as OverviewSummary,
  overviewAllTasks: async (params:Record<string,string|number|undefined>={}) => (await http.get('/home/overview/all-tasks/',{params, ...(typeof params.workspace === 'string' ? {headers:{'X-Workspace-ID':params.workspace}} : {})})).data as OverviewTaskPage,
  overviewTaskViewPreference: async (scope:'ALL_WORKSPACES'|'WORKSPACE',workspaceId?:string) => (await http.get('/home/overview/task-view-preferences/',{params:{scope},...(workspaceId?{headers:{'X-Workspace-ID':workspaceId}}:{})})).data as OverviewTaskViewPreference,
  saveOverviewTaskViewPreference: async (scope:'ALL_WORKSPACES'|'WORKSPACE',configuration:OverviewTaskViewConfiguration,workspaceId?:string) => (await http.put('/home/overview/task-view-preferences/',{configuration},{params:{scope},...(workspaceId?{headers:{'X-Workspace-ID':workspaceId}}:{})})).data as OverviewTaskViewPreference,
  overviewPreferences: async () => (await http.get('/home/overview/preferences/')).data as OverviewPreferences,
  saveOverviewPreferences: async (widgets:OverviewWidget[]) => (await http.put('/home/overview/preferences/',{widgets})).data as OverviewPreferences,
  tasks: async () => rows<Task>((await http.get('/home/tasks/')).data),
  statuses: async () => rows<TaskStatus>((await http.get('/home/task-statuses/')).data),
  addStatus: async (input:Pick<TaskStatus,'name'|'category'|'color'> & Partial<Pick<TaskStatus,'position'>>) => (await http.post('/home/task-statuses/',input)).data as TaskStatus,
  updateStatus: async (id:string,input:Partial<Pick<TaskStatus,'name'|'category'|'color'|'position'>>) => (await http.patch(`/home/task-statuses/${id}/`,input)).data as TaskStatus,
  reorderStatuses: async (ids:string[]) => rows<TaskStatus>((await http.post('/home/task-statuses/reorder/',{ids})).data),
  deleteStatus: async (id:string) => http.delete(`/home/task-statuses/${id}/`),
  taskForWorkspace: async (id:string, workspaceId:string) => (await http.get('/home/tasks/'+encodeURIComponent(id)+'/', {headers:{'X-Workspace-ID':workspaceId}})).data as Task,
  tasksForWorkspace: async (workspaceId:string) => rows<Task>((await http.get('/home/tasks/', {headers:{'X-Workspace-ID':workspaceId}})).data),
  statusesForWorkspace: async (workspaceId:string) => rows<TaskStatus>((await http.get('/home/task-statuses/', {headers:{'X-Workspace-ID':workspaceId}})).data),
  saveProjectTask: async (projectId: string, task: TaskCreatePayload, workspaceId:string, files?: File[]) => (await postTask('/project-planning/projects/'+projectId+'/tasks/compose/', task, workspaceId, files)).data,
  saveTask: async (task: TaskCreatePayload, workspaceId?:string, files?: File[]) => (await postTask('/home/tasks/', task, workspaceId, files)).data,
  updateTask: async (task: Task, workspaceId?:string) => { const {assigned_agents,accountability_mode_changed,...payload}=task; if(!accountability_mode_changed){delete payload.accountable_person_id;delete payload.accountability_source} return (await http.patch(`/home/tasks/${task.id}/`, {...payload,agent_assignee_ids:task.agent_assignee_ids??assigned_agents?.map(agent=>agent.id)??[]},workspaceId?{headers:{'X-Workspace-ID':workspaceId}}:{})).data as Task },
  taskActivity: async (id:string, workspaceId:string) => (await http.get(`/home/tasks/${id}/activity/`, {headers:{'X-Workspace-ID':workspaceId}})).data as { id:string; label:string; details:string; actor_name:string; created_at:string }[],
  updateTaskStatus: async (id:string,status:string,workspaceId?:string) => (await http.patch(`/home/tasks/${id}/`,{status},workspaceId?{headers:{'X-Workspace-ID':workspaceId}}:{})).data as Task,
  moveTask: async (id: string, work_list: string|null, work_group: string|null = null) => (await http.patch(`/home/tasks/${id}/`, { work_list, work_group })).data as Task,
  dependencyEdges: async (id:string) => rows<TaskDependencyEdge>((await http.get(`/home/tasks/${id}/dependency-edges/`)).data),
  saveDependencyEdge: async (id:string, edge:Pick<TaskDependencyEdge,'predecessor_id'|'relation_type'|'release_condition'|'buffer_override_minutes'> & Partial<Pick<TaskDependencyEdge,'position'>>) => (await http.post(`/home/tasks/${id}/dependency-edges/`,edge)).data as TaskDependencyEdge,
  reorderDependencyEdges: async (id:string, predecessor_ids:string[]) => rows<TaskDependencyEdge>((await http.post(`/home/tasks/${id}/dependency-edges/reorder/`,{predecessor_ids})).data),
  removeDependencyEdge: async (id:string, predecessor_id:string) => http.delete(`/home/tasks/${id}/dependency-edges/`,{data:{predecessor_id}}),
  deployments: async (id:string) => rows<TaskDeploymentAttempt>((await http.get(`/home/tasks/${id}/deployments/`)).data),
  recordDeployment: async (id:string, attempt:Pick<TaskDeploymentAttempt,'outcome'|'environment'|'version'|'note'>) => (await http.post(`/home/tasks/${id}/deployments/`,attempt)).data as TaskDeploymentAttempt,
  scheduleRevisions: async (id:string) => rows<TaskScheduleRevision>((await http.get(`/home/tasks/${id}/schedule-revisions/`)).data),
  assignmentHistory: async (id:string) => rows<TaskAssignmentEvent>((await http.get(`/home/tasks/${id}/assignment-history/`)).data),
  addTaskToList: async (id: string, listId: string) => (await http.post(`/home/tasks/${id}/add-to-list/`, { list_id: listId })).data as Task,
  removeTaskFromList: async (id: string, listId: string) => (await http.post(`/home/tasks/${id}/remove-from-list/`, { list_id: listId })).data as Task,
  deleteTask: async (id: string) => http.delete(`/home/tasks/${id}/`),
  canDeleteTodo: async (id: string, workspace: string) => (await http.get<{can_delete:boolean}>(`/home/tasks/${id}/delete-todo/`,{headers:{'X-Workspace-ID':workspace}})).data.can_delete,
  deleteTodo: async (id: string, workspace: string) => http.delete(`/home/tasks/${id}/delete-todo/`,{headers:{'X-Workspace-ID':workspace}}),
  checkpoints: async (id:string) => rows<TaskCheckpoint>((await http.get(`/home/tasks/${id}/checkpoints/`)).data),
  addCheckpoint: async (id:string, checkpoint:Partial<TaskCheckpoint>) => (await http.post(`/home/tasks/${id}/checkpoints/`,checkpoint)).data as TaskCheckpoint,
  updateCheckpoint: async (id:string, checkpointId:string, change:Partial<Pick<TaskCheckpoint,"target_at">>) => (await http.patch(`/home/tasks/${id}/checkpoints/`,{checkpoint_id:checkpointId,...change})).data as TaskCheckpoint,
  workItems: async (id:string, workspaceId?:string) => (await http.get(`/home/tasks/${id}/work-items/`, workspaceId ? { headers: { 'X-Workspace-ID': workspaceId } } : undefined)).data as TaskWorkPlan,
  generateWorkPlan: async (id:string, input:{slice_percent:number;start_date?:string;end_date?:string}) => (await http.post(`/home/tasks/${id}/work-plan/generate/`,input)).data as TaskWorkPlan,
  addWorkItem: async (id:string, item:Pick<TaskWorkItem,'sequence'|'title'|'weight_percent'|'target_at'>) => (await http.post(`/home/tasks/${id}/work-items/`,item)).data as TaskWorkItemResult,
  workItemComments: async (taskId:string, itemId:string, workspaceId:string) => (await http.get(`/home/tasks/${taskId}/work-items/${itemId}/comments/`, { headers: { 'X-Workspace-ID': workspaceId } })).data as TaskWorkItemComments,
  addWorkItemComment: async (taskId:string, itemId:string, body:string, workspaceId:string) => (await http.post(`/home/tasks/${taskId}/work-items/${itemId}/comments/`, { body }, { headers: { 'X-Workspace-ID': workspaceId } })).data as TaskWorkItemComment,
  updateWorkItem: async (id:string, workItemId:string, change:Partial<Pick<TaskWorkItem,'title'|'weight_percent'|'target_at'|'is_completed'>>, workspaceId?:string) => (await http.patch(`/home/tasks/${id}/work-items/`,{work_item_id:workItemId,...change},workspaceId ? { headers: { 'X-Workspace-ID': workspaceId } } : undefined)).data as TaskWorkItemResult,
  timeEntries: async (id:string) => rows<TaskTimeEntry>((await http.get(`/home/tasks/${id}/time-entries/`)).data),
  addTimeEntry: async (id:string, entry:{duration_minutes:number;note:string;is_billable:boolean;tags:string[];started_at?:string}) => (await http.post(`/home/tasks/${id}/time-entries/`,entry)).data as TaskTimeEntry,
  taskTimer: async (id:string) => (await http.get(`/home/tasks/${id}/timer/`)).data as TaskTimer|null,
  startTaskTimer: async (id:string, input:{note:string;is_billable:boolean;tags:string[]}) => (await http.post(`/home/tasks/${id}/timer/`,input)).data as TaskTimer,
  stopTaskTimer: async (id:string) => (await http.delete(`/home/tasks/${id}/timer/`)).data as TaskTimeEntry,
  customFields: async (id:string) => rows<TaskCustomField>((await http.get(`/home/tasks/${id}/custom-fields/`)).data),
  setCustomField: async (id:string, field_id:string, value:TaskCustomField['value']) => (await http.post(`/home/tasks/${id}/custom-fields/`,{field_id,value})).data as TaskCustomField,
  taskFieldDefinitions: async () => rows<TaskCustomField>((await http.get('/home/task-fields/')).data),
  createTaskField: async (field:TaskFieldDefinitionInput) => (await http.post('/home/task-fields/',field)).data as TaskCustomField,
  updateTaskField: async (id:string, field:TaskFieldDefinitionInput) => (await http.patch(`/home/task-fields/${id}/`,field)).data as TaskCustomField,
  deleteTaskField: async (id:string) => http.delete(`/home/task-fields/${id}/`),
  progressUpdates: async (id:string) => rows<TaskProgressUpdate>((await http.get(`/home/tasks/${id}/progress-updates/`)).data),
  addProgressUpdate: async (id:string, update:Pick<TaskProgressUpdate,"progress_percent"|"note">) => (await http.post(`/home/tasks/${id}/progress-updates/`,update)).data as TaskProgressUpdate,
  reviews: async (id:string) => rows<TaskReviewCycle>((await http.get(`/home/tasks/${id}/reviews/`)).data),
  requestReview: async (id:string) => (await http.post(`/home/tasks/${id}/reviews/`,{})).data as TaskReviewCycle,
  reviewDecision: async (id:string,cycleId:string, decision:'APPROVE'|'CHANGES_REQUESTED', note='') => (await http.post(`/home/tasks/${id}/review-cycles/${cycleId}/decision/`,{decision,note})).data as TaskReviewCycle,
  addSubtask: async (id:string,task:string|TaskCreatePayload,workspaceId?:string,files?:File[]) => (await postTask(`/home/tasks/${id}/subtasks/`,typeof task==='string'?{title:task,status:'TODO',priority:'NORMAL'}:task,workspaceId,files)).data,
  inbox: async (state: string, workspaceId?:string) => rows<InboxItem>((await http.get('/home/inbox/', { params: state ? {state} : {}, ...(workspaceId ? {headers:{'X-Workspace-ID':workspaceId}} : {}) })).data),
  moveInbox: async (id: string,state: InboxItem['state']) => http.post(`/home/inbox/${id}/state/`,{state}),
  setInboxRead: async (id:string,is_read:boolean) => http.post(`/home/inbox/${id}/read/`,{is_read}),
  clearInbox: async () => http.post('/home/inbox/clear_all/'),
  posts: async () => rows<Post>((await http.get('/home/posts/')).data),
  savePost: async (post: Partial<Post>) => (await http.post('/home/posts/',post)).data as Post,
  updatePost: async (post: Post) => (await http.patch(`/home/posts/${post.id}/`,post)).data as Post,
  deletePost: async (id:string) => http.delete(`/home/posts/${id}/`),
  meetings: async () => rows<Meeting>((await http.get('/home/meetings/')).data),
  teamsStatus: async () => (await http.get('/home/teams/status/')).data as TeamsConnectionStatus,
  startTeamsConnect: async (transcripts=false) => (await http.post('/home/teams/connect/', transcripts?{transcripts:true}:{}, {withCredentials:true})).data as {authorization_url:string},
  disconnectTeams: async () => http.post('/home/teams/disconnect/'),
  syncTeamsCalendar: async (start_at:string,end_at:string) => (await http.post('/home/teams/sync-calendar/',{start_at,end_at})).data as {imported:number;updated:number;synced_at:string},
  zoomStatus: async () => (await http.get('/home/zoom/status/')).data as ZoomConnectionStatus,
  startZoomConnect: async () => (await http.post('/home/zoom/connect/', {}, {withCredentials:true})).data as {authorization_url:string},
  disconnectZoom: async () => http.post('/home/zoom/disconnect/'),
  syncZoomMeetings: async () => (await http.post('/home/zoom/sync/')).data as {imported:number;updated:number;synced_at:string},
  connectorAccountStatus: async (provider:'gmail'|'github'|'figma'|'outlook-calendar'|'outlook-mail') => (await http.get(`/home/${provider}/status/`)).data as TeamsConnectionStatus,
  connectConnectorAccount: async (provider:'gmail'|'github'|'figma'|'outlook-calendar'|'outlook-mail') => (await http.post(`/home/${provider}/connect/`, {}, {withCredentials:true})).data as {authorization_url:string},
  disconnectConnectorAccount: (provider:'gmail'|'github'|'figma'|'outlook-calendar'|'outlook-mail') => http.post(`/home/${provider}/disconnect/`, {}),
  checkConnectorAccount: async (provider:'gmail'|'github'|'figma'|'outlook-calendar'|'outlook-mail') => (await http.post(`/home/${provider}/check/`, {})).data as {verified:boolean},
  googleCalendarStatus: async () => (await http.get('/home/google/status/')).data as TeamsConnectionStatus,
  startGoogleCalendarConnect: async () => (await http.post('/home/google/connect/', {}, {withCredentials:true})).data as {authorization_url:string},
  disconnectGoogleCalendar: async () => http.post('/home/google/disconnect/'),
  syncGoogleCalendar: async (start_at:string,end_at:string) => (await http.post('/home/google/sync/',{start_at,end_at})).data as {imported:number;updated:number;synced_at:string},
  scheduleTeamsMeeting: async (input:Partial<Meeting>&{title:string;starts_at:string;ends_at:string;participants:string[];idempotency_key:string}) => (await http.post('/home/teams/schedule/',input)).data as Meeting,
  saveMeeting: async (meeting: Partial<Meeting>) => (await http.post('/home/meetings/',meeting)).data as Meeting,
  updateMeeting: async (meeting: Partial<Meeting> & Pick<Meeting,'id'>) => (await http.patch(`/home/meetings/${meeting.id}/`,meeting)).data as Meeting,
  publishMeeting: async (id:string) => (await http.post(`/home/meetings/${id}/publish/`)).data as Meeting,
  deleteMeeting: async (id:string) => http.delete(`/home/meetings/${id}/`),
  saveAgendaItem: async (input:Partial<MeetingAgendaItem>) => (await http.post('/home/meeting-agenda-items/',input)).data as MeetingAgendaItem,
  updateAgendaItem: async (input:MeetingAgendaItem) => (await http.patch(`/home/meeting-agenda-items/${input.id}/`,input)).data as MeetingAgendaItem,
  deleteAgendaItem: async (id:string) => http.delete(`/home/meeting-agenda-items/${id}/`),
  reorderMeetingAgenda: async (id:string,agenda_ids:string[]) => (await http.post(`/home/meetings/${id}/reorder-agenda/`,{agenda_ids})).data as Meeting,
  convertAllMeetingActions: async (id:string) => (await http.post(`/home/meetings/${id}/create-all-tasks/`)).data as {created:number},
  saveDecision: async (input:Partial<MeetingDecision>) => (await http.post('/home/meeting-decisions/',input)).data as MeetingDecision,
  deleteDecision: async (id:string) => http.delete(`/home/meeting-decisions/${id}/`),
  saveActionItem: async (input:Partial<MeetingActionItem>) => (await http.post('/home/meeting-action-items/',input)).data as MeetingActionItem,
  updateActionItem: async (input:MeetingActionItem) => (await http.patch(`/home/meeting-action-items/${input.id}/`,input)).data as MeetingActionItem,
  deleteActionItem: async (id:string) => http.delete(`/home/meeting-action-items/${id}/`),
  cancelActionItem: async (id:string) => (await http.post(`/home/meeting-action-items/${id}/cancel/`)).data as MeetingActionItem,
  importTeamsAgenda: async (id:string) => (await http.post(`/home/meetings/${id}/import-teams-agenda/`,{}, {timeout:180000})).data as {ready:boolean;matched:number;added:number},
  convertMeetingAction: async (id:string,parentTaskId?:string) => (await http.post(`/home/meeting-action-items/${id}/create-task/`,parentTaskId?{parent_task_id:parentTaskId}:{})).data as {action_item:MeetingActionItem;task:Task},
  comments: async (section?: string, read?: boolean, authorId?: string, teamId?: string) => rows<Comment>((await http.get('/home/comments/', { params: {...(section ? {section} : {}), ...(read === undefined ? {} : {read}), ...(authorId ? {author: authorId} : {}), ...(teamId ? {team_id:teamId} : {})} })).data),
  taskComments: async (taskId: string) => rows<Comment>((await http.get('/home/comments/', { params: { task: taskId } })).data),
  saveComment: async (comment: Partial<Comment>) => (await http.post('/home/comments/', comment)).data as Comment,
  setCommentRead: async (id:string,is_read:boolean) => http.post(`/home/comments/${id}/read/`,{is_read}),
  resolveComment: async (id: string) => http.post(`/home/comments/${id}/resolve/`),
}
