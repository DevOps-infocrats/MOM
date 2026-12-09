import type { Workspace } from '../workspaces/workspaceService'

export function canManageWorkspaceMaster(workspace: Workspace | null | undefined, permission: 'manage_roles' | 'manage_members') {
  if (!workspace) return false
  return workspace.effective_permissions?.[permission] ?? (workspace.role === 'OWNER' || workspace.role === 'ADMIN')
}
