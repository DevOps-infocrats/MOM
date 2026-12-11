import type { Task } from '../../home/homeService'
import type { WorkspaceMember } from '../../workspaces/workspaceService'

export function taskAssignees(task: Task, members: ReadonlyMap<string, WorkspaceMember>) {
  const detailByUser = new Map(task.assignee_details?.map(detail => [detail.id, detail.name]))
  return [...new Set(task.assignee_ids)].map(id => {
    const member = members.get(id)
    return { id, name: detailByUser.get(id)?.trim() || member?.full_name?.trim() || member?.email || 'Workspace member' }
  })
}

export function reportingManagerIds(members: readonly WorkspaceMember[], actorId?: string) {
  const active = new Map(members.filter(member => member.state === 'ACTIVE').map(member => [member.user_id, member]))
  const managers = new Set<string>()
  let id = actorId ? active.get(actorId)?.manager_id : undefined
  while (id && id !== actorId && !managers.has(id)) {
    const manager = active.get(id)
    if (!manager) break
    managers.add(id)
    id = manager.manager_id
  }
  return managers
}
