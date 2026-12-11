import type { SurfacePermission } from './featureAccess'
import { http } from '../../core/api/http'

export type MemberAccessScope = 'WORKSPACE'|'SUBSPACE'|'PORTFOLIO'
export type WorkRole = 'MANAGEMENT'|'BUSINESS_ANALYST'|'DEVELOPER'
export type Workspace = { portal_admin?: boolean; primary_owner_id?: string; access_scope?: Exclude<MemberAccessScope,'WORKSPACE'>|null; work_role?: WorkRole|null; effective_permissions?: Partial<Record<WorkspacePermissionKey,boolean>>; id: string; name: string; slug: string; role: 'OWNER'|'ADMIN'|'MEMBER'; time_zone?: string; work_days?: number[]; workday_start?: string; workday_end?: string; holidays?: string[]; priority_colors?:Partial<Record<'URGENT'|'HIGH'|'NORMAL'|'LOW',string>>; created_at: string; updated_at: string }
export type WorkspaceMember = { access_scope?: Exclude<MemberAccessScope,'WORKSPACE'>|''; access_scope_id?: string|null; id: string; workspace_id: string; user_id: string; email: string; full_name: string; directory_name?:string; contact_email?:string; role: 'OWNER'|'ADMIN'|'MEMBER'; custom_role_id?:string|null; custom_role_name?:string|null; permission_overrides?:Partial<Record<WorkspacePermissionKey,boolean>>; state: 'ACTIVE'|'SUSPENDED'; manager_id?:string|null; manager_name?:string|null; manager_agent_id?:string|null; manager_agent_name?:string|null; employee_id?:string; phone_number?:string; job_title?:string; department?:string; location?:string; employment_type?:'FULL_TIME'|'PART_TIME'|'CONTRACT'|'INTERN'|'TEMPORARY'|''; start_date?:string|null; last_seen_at?:string|null; joined_at: string }
export type WorkspacePermissionKey=SurfacePermission|'manage_teams'|'manage_members'|'manage_roles'|'manage_tasks'|'manage_projects'|'manage_project_access'|'approve_reviews'|'view_analytics'|'manage_workspace'|'manage_chat'|'comment_tasks'|'view_delivery_insights'|'manage_delivery_insights'
export type WorkspaceRole={preset?:WorkRole|null;assignable?:boolean;id:string;workspace:string;name:string;description:string;parent:string|null;parent_name:string|null;permissions:Partial<Record<WorkspacePermissionKey,boolean>>;created_at:string;updated_at:string}
export type WorkspaceReportingHistory={id:string;employee_name:string;manager_name:string|null;effective_from:string;effective_until:string|null;changed_by_id:string|null}
export type WorkspaceTeam = { id: string; workspace: string; parent_id: string|null; parent_name: string|null; child_team_count: number; is_active?: boolean; name: string; description: string; member_count: number; is_member: boolean; created_by: string|null; created_at: string; updated_at: string }
export type WorkspaceAgent = { id:string; workspace_id:string; name:string; description:string; kind:'GENERAL'|'PROJECT_MANAGER'|'RESEARCHER'|'AUTOMATION'|'OTHER'; state:'ACTIVE'|'PAUSED'|'RETIRED'; capabilities:string[]; manager_agent_id?:string|null; manager_agent_name?:string|null; manager_member_id?:string|null; manager_member_name?:string|null; created_by_id:string|null; created_at:string; updated_at:string }
export type TeamPerson = { id: string; user_id: string; email: string; full_name: string; role: WorkspaceMember['role']; state:WorkspaceMember['state']; employee_id?:string; phone_number?:string; job_title?:string; designation_id?:string|null; department?:string; location?:string; employment_type?:WorkspaceMember['employment_type']; start_date?:string|null; manager_id?:string|null; manager_name?:string|null; manager_agent_id?:string|null; manager_agent_name?:string|null; added_at: string }
export type ManualWorkspaceMemberPayload = { access_scope?: MemberAccessScope; access_scope_id?: string|null; full_name:string; email:string; temporary_password?:string; employee_id:string; phone_number:string; job_title?:string; designation_id?:string|null; department?:string; location?:string; employment_type?:Exclude<NonNullable<WorkspaceMember['employment_type']>,''>|''; start_date?:string|null; role:'OWNER'|'ADMIN'|'MEMBER'; manager_user_id?:string|null; team_id?:string|null }
export type ManualWorkspaceMemberResult = { member:WorkspaceMember; team_member:TeamPerson|null; account_created:boolean; password_setup_email_sent:boolean }
export type TeamAgent = { id:string; agent_id:string; agent_name:string; agent_kind:WorkspaceAgent['kind']; agent_state:WorkspaceAgent['state']; manager_agent_id:string|null; manager_name:string|null; manager_member_id?:string|null; manager_member_name?:string|null; added_at:string }
export type MemberTaskPriority = { id:string; task_id:string; task_title:string; position:number; created_at:string }
export type MemberActivityEvent = { id:string; actor:string|null; actor_name:string; action:string; entity_type:string; entity_id:string; task_id:string|null; metadata:Record<string,unknown>; created_at:string }
export type TeamStandup = { id:string; team:string; user_id:string; user_name:string; date:string; yesterday:string; today:string; blockers:string; created_at:string; updated_at:string }
export type TeamBookmark = { id:string; team:string; created_by:string|null; created_by_name:string|null; task_id:string|null; task_title:string|null; label:string; url:string; created_at:string }
export type WorkspaceTimeOff = { id:string; workspace:string; membership_id:string; user_id:string; user_name:string; start_date:string; end_date:string; kind:'VACATION'|'SICK'|'PERSONAL'|'OTHER'; note:string; created_by:string|null; created_at:string; updated_at:string }
export type WorkspaceSavedTaskView = { id:string; workspace:string; owner:string; name:string; configuration:{view?:'LIST'|'BOARD'|'CALENDAR'|'TABLE'|'GANTT';search?:string;status?:string;priority?:string;sort?:'UPDATED'|'DUE'|'PRIORITY'|'TITLE';show_closed?:boolean;filter?:'all'|'assigned'|'accountable'|'today'|'personal'}; created_at:string; updated_at:string }
export type WorkspaceAvailability = { user_id:string; start_date:string; end_date:string }
export type TeamTimesheetEntry = { id:string; task_id:string; task_title:string; task_status:string; user_id:string; user_name:string; duration_minutes:number; note:string; is_billable:boolean; tags:string[]; started_at:string; created_at:string }
export type MemberInvitationProfile={full_name:string;mobile:string;designation:string;designation_id?:string|null;manager_user_id:string|null;custom_role_id:string|null}
export type WorkspaceInvitation = { id: string; email: string; role: 'ADMIN'|'MEMBER'; created_at: string; expires_at: string; accepted_at: string|null; revoked_at: string|null; onboarding?: boolean; team_name?: string; delivery_state?: 'PENDING'|'SENT'|'FAILED'|'PREVIEW'|'URL_REQUIRED'|''; last_delivery_attempt_at?: string|null; token?: string; email_sent?:boolean; account_setup_required?:boolean }
export type WorkspacePresence = { members:WorkspaceMember[]; online_window_seconds:number; observed_at:string }
export type WorkspacePresenceAnalytics = { date:string; time_zone:string; team_id:string|null; retention_days:number; members_seen:number; hourly:{hour:number;online_count:number}[] }
type Page<T> = { results: T[] }
const rows = <T,>(data: T[]|Page<T>) => Array.isArray(data) ? data : data.results

export type WorkspaceDesignation={id:string;name:string;is_active:boolean;created_at:string;updated_at:string}
export const workspaceApi = {
  setWorkspaceOwnerRole: async (workspaceId:string, memberId:string, role:WorkspaceMember['role']) =>
    (await http.patch<WorkspaceMember>(`/workspaces/${workspaceId}/members/${memberId}/ownership/`, {role})).data,
  designations: async (workspaceId:string,includeArchived=false) => rows<WorkspaceDesignation>((await http.get('/workspaces/'+workspaceId+'/designations/',{params:includeArchived?{include_archived:1}:{}})).data),
  createDesignation: async (workspaceId:string,name:string) => (await http.post('/workspaces/'+workspaceId+'/designations/',{name})).data as WorkspaceDesignation,
  updateDesignation: async (workspaceId:string,id:string,changes:Partial<Pick<WorkspaceDesignation,'name'|'is_active'>>) => (await http.patch('/workspaces/'+workspaceId+'/designations/'+id+'/',changes)).data as WorkspaceDesignation,

  list: async () => rows<Workspace>((await http.get('/workspaces/')).data),
  create: async (name: string) => (await http.post('/workspaces/', { name })).data as Workspace,
  update: async (id: string, changes: Partial<Workspace>) => (await http.patch(`/workspaces/${id}/`, changes)).data as Workspace,
  updatePriorityColors: async (id:string,priority_colors:Record<'URGENT'|'HIGH'|'NORMAL'|'LOW',string>) => (await http.put(`/workspaces/${id}/priority-colors/`,{priority_colors})).data as {priority_colors:Record<'URGENT'|'HIGH'|'NORMAL'|'LOW',string>},
  members: async (id: string) => rows<WorkspaceMember>((await http.get(`/workspaces/${id}/members/`)).data),
  roles: async (id:string) => rows<WorkspaceRole>((await http.get(`/workspaces/${id}/roles/`)).data),
  createRole: async (id:string,input:Pick<WorkspaceRole,'name'|'description'|'parent'|'permissions'>) => (await http.post(`/workspaces/${id}/roles/`,input)).data as WorkspaceRole,
  updateRole: async (id:string,roleId:string,input:Partial<Pick<WorkspaceRole,'name'|'description'|'parent'|'permissions'>>) => (await http.patch(`/workspaces/${id}/roles/${roleId}/`,input)).data as WorkspaceRole,
  deleteRole: async (id:string,roleId:string) => http.delete(`/workspaces/${id}/roles/${roleId}/`),
  updateMemberAccess: async (id:string,membershipId:string,changes:{custom_role_id?:string|null;permission_overrides?:Partial<Record<WorkspacePermissionKey,boolean>>}) => (await http.patch(`/workspaces/${id}/members/${membershipId}/`,changes)).data as WorkspaceMember,
  addMemberManually: async (id:string, payload:ManualWorkspaceMemberPayload) => (await http.post(`/workspaces/${id}/members/manual/`,payload)).data as ManualWorkspaceMemberResult,
  agents: async (id:string) => rows<WorkspaceAgent>((await http.get(`/workspaces/${id}/agents/`)).data),
  createAgent: async (id:string,input:Pick<WorkspaceAgent,'name'|'description'|'kind'|'capabilities'>) => (await http.post(`/workspaces/${id}/agents/`,input)).data as WorkspaceAgent,
  updateAgent: async (workspaceId:string,agentId:string,changes:Partial<Pick<WorkspaceAgent,'name'|'description'|'kind'|'state'|'capabilities'|'manager_agent_id'|'manager_member_id'>>) => (await http.patch(`/workspaces/${workspaceId}/agents/${agentId}/`,changes)).data as WorkspaceAgent,
  retireAgent: async (workspaceId:string,agentId:string) => http.delete(`/workspaces/${workspaceId}/agents/${agentId}/`),
  savedTaskViews: async (id:string) => rows<WorkspaceSavedTaskView>((await http.get(`/workspaces/${id}/task-views/`)).data),
  createSavedTaskView: async (id:string,name:string,configuration:WorkspaceSavedTaskView['configuration']) => (await http.post(`/workspaces/${id}/task-views/`,{name,configuration})).data as WorkspaceSavedTaskView,
  updateSavedTaskView: async (id:string,viewId:string,changes:Partial<Pick<WorkspaceSavedTaskView,'name'|'configuration'>>) => (await http.patch(`/workspaces/${id}/task-views/${viewId}/`,changes)).data as WorkspaceSavedTaskView,
  deleteSavedTaskView: async (id:string,viewId:string) => http.delete(`/workspaces/${id}/task-views/${viewId}/`),
  presence: async (id:string) => (await http.get(`/workspaces/${id}/presence/`)).data as WorkspacePresence,
  heartbeat: async (id:string) => (await http.post(`/workspaces/${id}/presence/`)).data as {last_seen_at:string},
  presenceAnalytics: async (id:string,date:string,teamId?:string) => (await http.get(`/workspaces/${id}/presence/analytics/`,{params:{date,...(teamId?{team_id:teamId}:{})}})).data as WorkspacePresenceAnalytics,
  invitations: async (id: string, teamId?: string) => rows<WorkspaceInvitation>((await http.get(`/workspaces/${id}/invitations/`, {params:{history:1,team_id:teamId}})).data),
  invite: async (id: string, email: string, role: 'ADMIN'|'MEMBER') => (await http.post(`/workspaces/${id}/invitations/`, { email, role })).data as WorkspaceInvitation,
  emailInvitation: async (id:string, email:string, role:'ADMIN'|'MEMBER', teamId?:string|null, profile?:MemberInvitationProfile) =>
    (await http.post(`/workspaces/${id}/member-invitations/`,{email,role,team_id:teamId||null,...(profile?{profile}:{})})).data as WorkspaceInvitation,
  resendInvitation: async (id:string, inviteId:string) =>
    (await http.post(`/workspaces/${id}/invitations/${inviteId}/resend/`)).data as WorkspaceInvitation,
  previewJoin: async (token:string) => (await http.post('/workspaces/join/', {token,preview:true})).data as {
    email:string;workspace:string;team:string;sign_in_required:boolean;profile_staged?:boolean;
    full_name?:string;phone_number?:string;sms_available?:boolean
  },
  requestInvitationCode: async (token:string, phone:string) =>
    (await http.post('/workspaces/join/', {token,phone,phone_action:'request'})).data as {challenge_id:string;resend_after:number},
  invitationCodeStatus: async (token:string, challenge_id:string) =>
    (await http.post('/workspaces/join/', {token,challenge_id,phone_action:'status'})).data.status as 'pending'|'accepted'|'failed',
  verifyInvitationCode: async (token:string, challenge_id:string, code:string) =>
    (await http.post('/workspaces/join/', {token,challenge_id,code,phone_action:'verify'})).data as {phone:string},
  finishJoin: async (token:string, details:{first_name?:string;last_name?:string;phone_number?:string;phone_verification_id?:string;password:string;password_confirm:string}) =>
    (await http.post('/workspaces/join/', {token,...details})).data as {workspace_id:string;phone_verified:boolean},
  acceptInvitation: async (token: string) => (await http.post('/workspaces/accept-invitation/', { token })).data as WorkspaceMember,
  revokeInvitation: async (workspaceId: string, invitationId: string) => (await http.post(`/workspaces/${workspaceId}/invitations/${invitationId}/revoke/`)).data as WorkspaceInvitation,
  updateMember: async (workspaceId: string, memberId: string, changes: { role?: 'ADMIN'|'MEMBER'; state?: 'ACTIVE'|'SUSPENDED'; employee_id?:string; phone_number?:string; department?:string; directory_name?:string; contact_email?:string; location?:string; employment_type?:WorkspaceMember['employment_type']; start_date?:string|null; designation_id?:string|null; manager_id?:string|null; manager_agent_id?:string|null }) => (await http.patch(`/workspaces/${workspaceId}/members/${memberId}/`, changes)).data as WorkspaceMember,
  reportingHistory: async (workspaceId:string,memberId:string) => rows<WorkspaceReportingHistory>((await http.get(`/workspaces/${workspaceId}/members/${memberId}/reporting-history/`)).data),
  removeMember: async (workspaceId: string, memberId: string) => http.post(`/workspaces/${workspaceId}/members/${memberId}/remove/`),
  memberTaskPriorities: async (workspaceId:string,membershipId:string) => rows<MemberTaskPriority>((await http.get(`/workspaces/${workspaceId}/members/${membershipId}/priorities/`)).data),
  memberActivity: async (workspaceId:string,membershipId:string,teamId?:string) => rows<MemberActivityEvent>((await http.get(`/workspaces/${workspaceId}/members/${membershipId}/activity/`,{params:teamId?{team_id:teamId}:{}})).data),
  addMemberTaskPriority: async (workspaceId:string,membershipId:string,taskId:string) => (await http.post(`/workspaces/${workspaceId}/members/${membershipId}/priorities/`,{task_id:taskId})).data as MemberTaskPriority,
  reorderMemberTaskPriority: async (workspaceId:string,membershipId:string,priorityId:string,position:number) => (await http.patch(`/workspaces/${workspaceId}/members/${membershipId}/priorities/${priorityId}/`,{position})).data as MemberTaskPriority,
  deleteMemberTaskPriority: async (workspaceId:string,membershipId:string,priorityId:string) => http.delete(`/workspaces/${workspaceId}/members/${membershipId}/priorities/${priorityId}/`),
  teams: async (workspaceId:string) => rows<WorkspaceTeam>((await http.get(`/workspaces/${workspaceId}/teams/`)).data),
  createTeam: async (workspaceId:string,input:Pick<WorkspaceTeam,'name'|'description'> & {parent_id?:string|null}) => (await http.post(`/workspaces/${workspaceId}/teams/`,input)).data as WorkspaceTeam,
  updateTeam: async (workspaceId:string,teamId:string,input:Partial<Pick<WorkspaceTeam,'name'|'description'|'parent_id'|'is_active'>>) => (await http.patch(`/workspaces/${workspaceId}/teams/${teamId}/`,input)).data as WorkspaceTeam,
  deleteTeam: async (workspaceId:string,teamId:string) => http.delete(`/workspaces/${workspaceId}/teams/${teamId}/`),
  teamMembers: async (workspaceId:string,teamId:string) => rows<TeamPerson>((await http.get(`/workspaces/${workspaceId}/teams/${teamId}/members/`)).data),
  addTeamMember: async (workspaceId:string,teamId:string,userId:string) => (await http.post(`/workspaces/${workspaceId}/teams/${teamId}/members/`,{user_id:userId})).data as TeamPerson,
  updateTeamMember: async (workspaceId:string,teamId:string,teamMembershipId:string,changes:{manager_id?:string|null;manager_agent_id?:string|null}) => (await http.patch(`/workspaces/${workspaceId}/teams/${teamId}/members/${teamMembershipId}/`,changes)).data as TeamPerson,
  removeTeamMember: async (workspaceId:string,teamId:string,userId:string) => http.delete(`/workspaces/${workspaceId}/teams/${teamId}/members/`,{data:{user_id:userId}}),
  teamAgents: async (workspaceId:string,teamId:string) => rows<TeamAgent>((await http.get(`/workspaces/${workspaceId}/teams/${teamId}/agents/`)).data),
  addTeamAgent: async (workspaceId:string,teamId:string,agentId:string) => (await http.post(`/workspaces/${workspaceId}/teams/${teamId}/agents/`,{agent_id:agentId})).data as TeamAgent,
  updateTeamAgent: async (workspaceId:string,teamId:string,membershipId:string,changes:{manager_agent_id?:string|null;manager_member_id?:string|null}) => (await http.patch(`/workspaces/${workspaceId}/teams/${teamId}/agents/${membershipId}/`,changes)).data as TeamAgent,
  removeTeamAgent: async (workspaceId:string,teamId:string,agentId:string) => http.delete(`/workspaces/${workspaceId}/teams/${teamId}/agents/`,{data:{agent_id:agentId}}),
  teamStandups: async (workspaceId:string,teamId:string,date?:string) => rows<TeamStandup>((await http.get(`/workspaces/${workspaceId}/teams/${teamId}/standups/`,{params:date?{date}:{}})).data),
  saveTeamStandup: async (workspaceId:string,teamId:string,input:Pick<TeamStandup,'date'|'yesterday'|'today'|'blockers'>) => (await http.post(`/workspaces/${workspaceId}/teams/${teamId}/standups/`,input)).data as TeamStandup,
  teamBookmarks: async (workspaceId:string,teamId:string) => rows<TeamBookmark>((await http.get(`/workspaces/${workspaceId}/teams/${teamId}/bookmarks/`)).data),
  addTeamBookmark: async (workspaceId:string,teamId:string,input:{label?:string;url?:string;task_id?:string|null}) => (await http.post(`/workspaces/${workspaceId}/teams/${teamId}/bookmarks/`,input)).data as TeamBookmark,
  deleteTeamBookmark: async (workspaceId:string,teamId:string,bookmarkId:string) => http.delete(`/workspaces/${workspaceId}/teams/${teamId}/bookmarks/${bookmarkId}/`),
  teamActivity: async (workspaceId:string,teamId:string) => rows<MemberActivityEvent>((await http.get(`/workspaces/${workspaceId}/teams/${teamId}/activity/`)).data),
  timeOff: async (workspaceId:string) => rows<WorkspaceTimeOff>((await http.get(`/workspaces/${workspaceId}/time-off/`)).data),
  availability: async (workspaceId:string,startDate:string,endDate:string,teamId?:string) => rows<WorkspaceAvailability>((await http.get(`/workspaces/${workspaceId}/availability/`,{params:{start_date:startDate,end_date:endDate,...(teamId?{team_id:teamId}:{})}})).data),
  teamTimesheet: async (workspaceId:string,startDate:string,endDate:string,teamId?:string,includeArchived=false) => {
    const results:TeamTimesheetEntry[]=[]
    let offset=0
    while(true){
      const page=(await http.get(`/workspaces/${workspaceId}/timesheet/`,{params:{start_date:startDate,end_date:endDate,limit:500,offset,include_archived:includeArchived,...(teamId?{team_id:teamId}:{})}})).data as {results:TeamTimesheetEntry[];total:number;next_offset:number|null}
      results.push(...page.results)
      if(page.next_offset===null)break
      offset=page.next_offset
    }
    return results
  },
  addTimeOff: async (workspaceId:string,input:Pick<WorkspaceTimeOff,'membership_id'|'start_date'|'end_date'|'kind'|'note'>) => (await http.post(`/workspaces/${workspaceId}/time-off/`,input)).data as WorkspaceTimeOff,
  deleteTimeOff: async (workspaceId:string,id:string) => http.delete(`/workspaces/${workspaceId}/time-off/${id}/`),
}
