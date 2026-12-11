import { useQuery } from '@tanstack/react-query'
import { http } from '../../../core/api/http'
import type { Task } from '../../home/homeService'

export type PersonalAssignment = {
  id: string; title: string; status: string; workspace_id: string; workspace_name: string
  owner_id?: string | null
  project_name?: string
  project_id?: string
  shared_read_only?: boolean
  relationship: 'ASSIGNED' | 'ACCOUNTABLE' | 'CREATED' | 'PROJECT_LINK'; can_update: boolean; update_as_source_manager?: boolean
  status_options: NonNullable<Task['available_statuses']>
  priority?: Task['priority']; due_at?: string | null; updated_at?: string; completed_at?: string | null
  assignee_details?: Task['assignee_details']; accountable_person_id?: string | null
  workspace_time_zone?: string; planned_start_date?: string | null
}

export function assignmentRow(task: PersonalAssignment, destination: string): Task {
  return {
    ...task, owner_id: task.owner_id || undefined, workspace_id: destination, description: '', parent: null, subtasks: [],
    due_at: task.due_at ?? null, priority: task.priority ?? 'NORMAL',
    available_statuses: task.status_options, assignee_ids: task.assignee_details?.map(p => p.id) ?? [],
    linked_assignment: { sourceId: task.workspace_id, sourceName: task.workspace_name, role: task.relationship, projectName: task.project_name, projectId: task.project_id, sharedReadOnly: task.shared_read_only, canUpdate: task.can_update, asSourceManager: task.update_as_source_manager },
  }
}

export function usePersonalAssignments(workspaceId: string, userId: string, enabled: boolean) {
  return useQuery({
    queryKey: ['personal-assignments', userId, workspaceId],
    queryFn: async () => (await http.get<{ results: PersonalAssignment[] }>('/home/personal-assignments/', {
      headers: { 'X-Workspace-ID': workspaceId },
    })).data.results,
    enabled,
    refetchInterval: 15000,
  })
}

export function useProjectOverviewLinks(workspaceId:string,userId:string,enabled:boolean) {
  return useQuery({
    queryKey:['project-overview-links',userId,workspaceId],
    queryFn:async()=> (await http.get<{results:PersonalAssignment[]}>('/project-planning/overview/references/',{
      headers:{'X-Workspace-ID':workspaceId},
    })).data.results,
    enabled, retry:false, refetchInterval:15000,
  })
}

export async function updateAssignedTaskStatus(taskId: string, status: string, workspaceId: string): Promise<string> {
  const { data } = await http.patch<{ status: string }>('/home/tasks/' + taskId + '/assigned-status/', { status },
    { headers: { 'X-Workspace-ID': workspaceId } })
  return data.status
}

export async function updatePersonalAssignment(task: Task): Promise<Task> {
  if (!task.linked_assignment?.canUpdate) throw new Error('This assignment is read-only.')
  if (task.linked_assignment.asSourceManager) {
    const { data } = await http.patch<Task>('/home/tasks/' + task.id + '/', { status: task.status },
      { headers: { 'X-Workspace-ID': task.linked_assignment.sourceId } })
    return { ...task, status: data.status, completed_at: data.completed_at, progress_percent: data.progress_percent }
  }
  return { ...task, status: await updateAssignedTaskStatus(task.id, task.status, task.linked_assignment.sourceId) }
}
