import { http } from '../../core/api/http'

export type TaskStatusOption = { code: string; name: string; category: 'NOT_STARTED'|'ACTIVE'|'DONE'|'CLOSED'; color: string; position: number }
export type Task = { id: string; owner_id?: string; team_id?:string|null; team_name?:string|null; created_at?: string; updated_at?: string; title: string; description: string; status: string; available_statuses?: TaskStatusOption[]; completed_at?: string|null; priority: 'URGENT'|'HIGH'|'NORMAL'|'LOW'; task_type?: 'TASK'|'MILESTONE'|'FORM_RESPONSE'|'MEETING_NOTE'; time_estimate_minutes?: number|null; tags?: string[]; checklist?: {text:string;done:boolean}[]; dependency_ids?: string[]; dependency_edges?:TaskDependencyEdge[]; dependency_buffer_minutes?: number; is_blocked?: boolean; is_waiting_buffer?:boolean; readiness_state?:'WAITING_DEPENDENCY'|'WAITING_BUFFER'|'CONFLICT'|'READY'; ready_at?: string|null; forecast_start_at?:string|null; forecast_end_at?: string|null; work_list?: string|null; work_group?: string|null; list_ids?: string[]; due_at: string|null; planned_start_date?: string|null; planned_start_at?: string|null; planned_duration_minutes?: number|null; progress_percent?: number; parent: string|null; assignee_ids: string[]; assignee_allocations?: {user_id:string;allocation_percent:number}[]; agent_assignee_ids?:string[]; agent_assignee_allocations?:{agent_id:string;allocation_percent:number}[]; assigned_agents?:{id:string;name:string;kind:string;state:string;allocation_percent:number}[]; reviewer_ids?: string[]; review_policy?: 'NONE'|'ANY'|'ALL'|'QUORUM'; review_quorum?: number; subtasks: Task[] }
export type TaskDependencyEdge = { id:string; predecessor_id:string; predecessor_title?:string; relation_type:'FS'; release_condition:'COMPLETE'|'APPROVED'|'DEPLOYED'; buffer_override_minutes:number|null }
export type TaskDeploymentAttempt = { id:string; outcome:'SUCCEEDED'|'FAILED'; environment:string; version:string; note:string; actor_id:string; attempted_at:string }
export type TaskScheduleRevision = { id:string; revision:number; kind:'BASELINE'|'PLAN_CHANGE'|'FORECAST'; planned_start_date:string|null; planned_start_at:string|null; due_at:string|null; planned_duration_minutes:number|null; dependency_buffer_minutes:number; forecast_start_at:string|null; forecast_finish_at:string|null; cause:string; cause_task_id:string|null; actor_id:string|null; reason:string; created_at:string }
export type TaskAssignmentSnapshot = {team_id:string|null;team_name:string|null;assignees:{user_id:string;name:string;allocation_percent:number}[];reviewer_ids:{user_id:string;name:string}[];agents:{agent_id:string;name:string;allocation_percent:number}[]}
export type TaskAssignmentEvent = {id:string;actor_id:string|null;actor_name:string;action:string;metadata:{before:TaskAssignmentSnapshot;after:TaskAssignmentSnapshot};created_at:string}
export type InboxItem = { id: string; title: string; summary: string; state: 'PRIMARY'|'OTHER'|'LATER'|'CLEARED'; is_read: boolean; created_at: string }
export type Post = { id: string; title: string; body: string; channel: string; post_type: string; scheduled_for: string|null; created_at: string }
export type Meeting = { id: string; title: string; starts_at: string; ends_at: string; notes: string }
export type Comment = { id: string; task: string; author: string; assignee: string|null; parent: string|null; body: string; resolved_at: string|null; is_read: boolean; created_at: string }
export type TaskCheckpoint = { id:string; sequence:number; target_percent:number; title:string; target_at:string|null; state:"UPCOMING"|"IN_PROGRESS"|"SUBMITTED"|"ACCEPTED"|"CHANGES_REQUESTED"; created_at:string }
export type TaskWorkItem = { id:string; sequence:number; title:string; weight_percent:number; target_at:string|null; is_completed:boolean; completed_at:string|null; completed_by_id:string|null; created_at:string; updated_at:string }
export type TaskWorkPlan = { results:TaskWorkItem[]; planned_percent:number; progress_percent:number }
export type TaskWorkItemResult = { work_item:TaskWorkItem; planned_percent:number; progress_percent:number }
export type TaskTimeEntry = { id:string; user_id:string; duration_minutes:number; note:string; is_billable?:boolean; tags?:string[]; started_at:string; created_at:string }
export type TaskTimer = { id:string; task_id:string; user_id:string; started_at:string; note:string; is_billable?:boolean; tags?:string[] }
export type TaskCustomField = { id:string; name:string; field_type:'TEXT'|'NUMBER'|'DATE'|'DROPDOWN'|'CHECKBOX'; options:string[]; value:string|number|boolean|null }
export type TaskFieldDefinitionInput = Pick<TaskCustomField,'name'|'field_type'|'options'>
export type TaskProgressUpdate = { id:string; progress_percent:number; note:string; author_id:string; created_at:string }
export type TaskReviewCycle = { id:string; task:string; requested_by_name:string; reviewer_ids:string[]; policy:'ANY'|'ALL'|'QUORUM'; quorum_required:number; state:'PENDING'|'APPROVED'|'CHANGES_REQUESTED'; decisions:{id:string;reviewer_id:string;reviewer_name:string;decision:'APPROVE'|'CHANGES_REQUESTED';note:string;created_at:string}[]; created_at:string; closed_at:string|null }
export type TaskStatus = { id:string; name:string; color:string; category?:'NOT_STARTED'|'ACTIVE'|'DONE'|'CLOSED'; position:number }
export type OverviewSummary = { counts: { open_tasks: number; overdue_tasks: number; completed_tasks: number; unread_inbox: number }; recent_tasks: Task[]; upcoming_meetings: Meeting[]; task_statuses: TaskStatus[] }
type Page<T> = { results: T[] }
const rows = <T,>(data: T[]|Page<T>) => Array.isArray(data) ? data : data.results

export const homeApi = {
  overview: async () => (await http.get('/home/overview/')).data as OverviewSummary,
  tasks: async () => rows<Task>((await http.get('/home/tasks/')).data),
  statuses: async () => rows<TaskStatus>((await http.get('/home/task-statuses/')).data),
  addStatus: async (input:Pick<TaskStatus,'name'|'category'|'color'> & Partial<Pick<TaskStatus,'position'>>) => (await http.post('/home/task-statuses/',input)).data as TaskStatus,
  updateStatus: async (id:string,input:Partial<Pick<TaskStatus,'name'|'category'|'color'|'position'>>) => (await http.patch(`/home/task-statuses/${id}/`,input)).data as TaskStatus,
  reorderStatuses: async (ids:string[]) => rows<TaskStatus>((await http.post('/home/task-statuses/reorder/',{ids})).data),
  deleteStatus: async (id:string) => http.delete(`/home/task-statuses/${id}/`),
  saveTask: async (task: Partial<Task>) => (await http.post('/home/tasks/', task)).data as Task,
  updateTask: async (task: Task) => { const {assigned_agents,...payload}=task; return (await http.patch(`/home/tasks/${task.id}/`, {...payload,agent_assignee_ids:task.agent_assignee_ids??assigned_agents?.map(agent=>agent.id)??[]})).data as Task },
  moveTask: async (id: string, work_list: string|null, work_group: string|null = null) => (await http.patch(`/home/tasks/${id}/`, { work_list, work_group })).data as Task,
  dependencyEdges: async (id:string) => rows<TaskDependencyEdge>((await http.get(`/home/tasks/${id}/dependency-edges/`)).data),
  saveDependencyEdge: async (id:string, edge:Pick<TaskDependencyEdge,'predecessor_id'|'relation_type'|'release_condition'|'buffer_override_minutes'>) => (await http.post(`/home/tasks/${id}/dependency-edges/`,edge)).data as TaskDependencyEdge,
  removeDependencyEdge: async (id:string, predecessor_id:string) => http.delete(`/home/tasks/${id}/dependency-edges/`,{data:{predecessor_id}}),
  deployments: async (id:string) => rows<TaskDeploymentAttempt>((await http.get(`/home/tasks/${id}/deployments/`)).data),
  recordDeployment: async (id:string, attempt:Pick<TaskDeploymentAttempt,'outcome'|'environment'|'version'|'note'>) => (await http.post(`/home/tasks/${id}/deployments/`,attempt)).data as TaskDeploymentAttempt,
  scheduleRevisions: async (id:string) => rows<TaskScheduleRevision>((await http.get(`/home/tasks/${id}/schedule-revisions/`)).data),
  assignmentHistory: async (id:string) => rows<TaskAssignmentEvent>((await http.get(`/home/tasks/${id}/assignment-history/`)).data),
  addTaskToList: async (id: string, listId: string) => (await http.post(`/home/tasks/${id}/add-to-list/`, { list_id: listId })).data as Task,
  removeTaskFromList: async (id: string, listId: string) => (await http.post(`/home/tasks/${id}/remove-from-list/`, { list_id: listId })).data as Task,
  deleteTask: async (id: string) => http.delete(`/home/tasks/${id}/`),
  checkpoints: async (id:string) => rows<TaskCheckpoint>((await http.get(`/home/tasks/${id}/checkpoints/`)).data),
  addCheckpoint: async (id:string, checkpoint:Partial<TaskCheckpoint>) => (await http.post(`/home/tasks/${id}/checkpoints/`,checkpoint)).data as TaskCheckpoint,
  updateCheckpoint: async (id:string, checkpointId:string, change:Partial<Pick<TaskCheckpoint,"target_at">>) => (await http.patch(`/home/tasks/${id}/checkpoints/`,{checkpoint_id:checkpointId,...change})).data as TaskCheckpoint,
  workItems: async (id:string) => (await http.get(`/home/tasks/${id}/work-items/`)).data as TaskWorkPlan,
  generateWorkPlan: async (id:string, input:{slice_percent:number;start_date?:string;end_date?:string}) => (await http.post(`/home/tasks/${id}/work-plan/generate/`,input)).data as TaskWorkPlan,
  addWorkItem: async (id:string, item:Pick<TaskWorkItem,'sequence'|'title'|'weight_percent'|'target_at'>) => (await http.post(`/home/tasks/${id}/work-items/`,item)).data as TaskWorkItemResult,
  updateWorkItem: async (id:string, workItemId:string, change:Partial<Pick<TaskWorkItem,'title'|'weight_percent'|'target_at'|'is_completed'>>) => (await http.patch(`/home/tasks/${id}/work-items/`,{work_item_id:workItemId,...change})).data as TaskWorkItemResult,
  timeEntries: async (id:string) => rows<TaskTimeEntry>((await http.get(`/home/tasks/${id}/time-entries/`)).data),
  addTimeEntry: async (id:string, entry:{duration_minutes:number;note:string;is_billable:boolean;tags:string[];started_at?:string}) => (await http.post(`/home/tasks/${id}/time-entries/`,entry)).data as TaskTimeEntry,
  taskTimer: async (id:string) => (await http.get(`/home/tasks/${id}/timer/`)).data as TaskTimer|null,
  startTaskTimer: async (id:string, input:{note:string;is_billable:boolean;tags:string[]}) => (await http.post(`/home/tasks/${id}/timer/`,input)).data as TaskTimer,
  stopTaskTimer: async (id:string) => (await http.delete(`/home/tasks/${id}/timer/`)).data as TaskTimeEntry,
  customFields: async (id:string) => rows<TaskCustomField>((await http.get(`/home/tasks/${id}/custom-fields/`)).data),
  setCustomField: async (id:string, field_id:string, value:TaskCustomField['value']) => (await http.post(`/home/tasks/${id}/custom-fields/`,{field_id,value})).data as TaskCustomField,
  taskFieldDefinitions: async () => rows<TaskCustomField>((await http.get('/home/task-fields/')).data),
  createTaskField: async (field:TaskFieldDefinitionInput) => (await http.post('/home/task-fields/',field)).data as TaskCustomField,
  progressUpdates: async (id:string) => rows<TaskProgressUpdate>((await http.get(`/home/tasks/${id}/progress-updates/`)).data),
  addProgressUpdate: async (id:string, update:Pick<TaskProgressUpdate,"progress_percent"|"note">) => (await http.post(`/home/tasks/${id}/progress-updates/`,update)).data as TaskProgressUpdate,
  reviews: async (id:string) => rows<TaskReviewCycle>((await http.get(`/home/tasks/${id}/reviews/`)).data),
  requestReview: async (id:string) => (await http.post(`/home/tasks/${id}/reviews/`,{})).data as TaskReviewCycle,
  reviewDecision: async (id:string,cycleId:string, decision:'APPROVE'|'CHANGES_REQUESTED', note='') => (await http.post(`/home/tasks/${id}/review-cycles/${cycleId}/decision/`,{decision,note})).data as TaskReviewCycle,
  addSubtask: async (id:string,title:string) => (await http.post(`/home/tasks/${id}/subtasks/`,{title,status:'TODO',priority:'NORMAL'})).data as Task,
  inbox: async (state: string) => rows<InboxItem>((await http.get('/home/inbox/', { params: state ? {state} : {} })).data),
  moveInbox: async (id: string,state: InboxItem['state']) => http.post(`/home/inbox/${id}/state/`,{state}),
  setInboxRead: async (id:string,is_read:boolean) => http.post(`/home/inbox/${id}/read/`,{is_read}),
  clearInbox: async () => http.post('/home/inbox/clear_all/'),
  posts: async () => rows<Post>((await http.get('/home/posts/')).data),
  savePost: async (post: Partial<Post>) => (await http.post('/home/posts/',post)).data as Post,
  updatePost: async (post: Post) => (await http.patch(`/home/posts/${post.id}/`,post)).data as Post,
  deletePost: async (id:string) => http.delete(`/home/posts/${id}/`),
  meetings: async () => rows<Meeting>((await http.get('/home/meetings/')).data),
  saveMeeting: async (meeting: Partial<Meeting>) => (await http.post('/home/meetings/',meeting)).data as Meeting,
  updateMeeting: async (meeting: Meeting) => (await http.patch(`/home/meetings/${meeting.id}/`,meeting)).data as Meeting,
  deleteMeeting: async (id:string) => http.delete(`/home/meetings/${id}/`),
  comments: async (section?: string, read?: boolean, authorId?: string, teamId?: string) => rows<Comment>((await http.get('/home/comments/', { params: {...(section ? {section} : {}), ...(read === undefined ? {} : {read}), ...(authorId ? {author: authorId} : {}), ...(teamId ? {team_id:teamId} : {})} })).data),
  taskComments: async (taskId: string) => rows<Comment>((await http.get('/home/comments/', { params: { task: taskId } })).data),
  saveComment: async (comment: Partial<Comment>) => (await http.post('/home/comments/', comment)).data as Comment,
  setCommentRead: async (id:string,is_read:boolean) => http.post(`/home/comments/${id}/read/`,{is_read}),
  resolveComment: async (id: string) => http.post(`/home/comments/${id}/resolve/`),
}
