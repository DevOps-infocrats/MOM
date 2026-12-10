import type { Workspace, WorkspacePermissionKey, WorkRole } from './workspaceService'

export const features = {
  use_tasks:'Tasks', create_tasks:'Create tasks', edit_tasks:'Edit tasks', delete_tasks:'Delete tasks',
  use_spaces:'Spaces', use_projects:'Projects', use_planner:'Planner', use_meetings:'Meetings',
  use_inbox:'Inbox', use_posts:'Posts', use_comments:'Replies and assigned comments', use_chat:'Chat',
  use_connectors:'Connectors', use_teams:'Teams and people directory', use_reporting:'Dashboard and reporting', use_docs:'Docs file library',
} as const
export const sidebar = {
  overview:'Overview', my_tasks:'My Tasks', spaces:'Spaces', projects:'Projects', planner:'Planner',
  meetings:'Meetings', inbox:'Inbox', posts:'Posts', replies:'Replies', assigned_comments:'Assigned Comments',
  chat:'Chat', connectors:'Connectors', teams:'Teams', members:'All Members', reporting:'Dashboard & reporting',
  performance:'Performance Insights', ai:'AI (placeholder)', docs:'Docs', more:'More',
  settings:'Settings shortcut', task_shortcuts:'Task shortcuts',
} as const
export type SurfacePermission = keyof typeof features | `show_${keyof typeof sidebar}`
export function surfaceDefault(permission: WorkspacePermissionKey, preset?: WorkRole | null) {
  if(permission in features) return preset!=='DEVELOPER'||['use_tasks','use_teams','use_inbox'].includes(permission)
  return permission.startsWith('show_')||permission==='comment_tasks'
}

const routes: Record<string, [WorkspacePermissionKey, keyof typeof sidebar]> = {
  overview:['use_tasks','overview'], 'my-tasks':['use_tasks','my_tasks'], spaces:['use_spaces','spaces'],
  projects:['use_projects','projects'], planner:['use_planner','planner'], meetings:['use_meetings','meetings'],
  inbox:['use_inbox','inbox'], posts:['use_posts','posts'], replies:['use_comments','replies'],
  'assigned-comments':['use_comments','assigned_comments'], chat:['use_chat','chat'],
  connectors:['use_connectors','connectors'], teams:['use_teams','teams'], members:['use_teams','members'],
  docs:['use_docs','docs'], dashboard:['use_reporting','reporting'], 'delivery-insights':['view_delivery_insights','performance'],
}

export function featureAllowed(workspace: Workspace | null | undefined, key: WorkspacePermissionKey) {
  if (!workspace || workspace.role==='OWNER') return true
  return workspace.effective_permissions?.[key] ?? surfaceDefault(key, workspace.work_role)
}

export function canOpenFeature(workspace: Workspace | null | undefined, route: string) {
  const entry=routes[route]
  if(!entry || (workspace?.access_scope&&route==='spaces'))return true
  if(['planner','replies','assigned-comments'].includes(route)&&!featureAllowed(workspace,'use_tasks'))return false
  return featureAllowed(workspace,entry[0])
}

export function canShowNavigation(workspace: Workspace | null | undefined, route: string) {
  if(workspace?.access_scope&&route==='spaces')return true
  const item=routes[route]?.[1] ?? route.replaceAll('-','_')
  return canOpenFeature(workspace,route)&&(!(item in sidebar)||featureAllowed(workspace,('show_'+item) as SurfacePermission))
}
