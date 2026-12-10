import type { Task } from '../../home/homeService'
import type { WorkspaceMember } from '../../workspaces/workspaceService'

export function taskAssignees(task: Task, members: ReadonlyMap<string, WorkspaceMember>) {
  const detailByUser = new Map(task.assignee_details?.map(detail => [detail.id, detail.name]))
  return [...new Set(task.assignee_ids)].map(id => {
    const member = members.get(id)
    return { id, name: detailByUser.get(id)?.trim() || member?.full_name?.trim() || member?.email || 'Workspace member' }
  })
}
