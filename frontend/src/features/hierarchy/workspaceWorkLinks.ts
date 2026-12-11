import type { Task } from '../home/homeService'

export type WorkSection = 'portfolios' | 'projects' | 'tasks'

export function workHubHref(workspace: string, section?: WorkSection) {
  const query = new URLSearchParams({workspace})
  if (section) query.set('browse', section)
  return '/workspace/spaces?' + query
}

export function projectWorkHref(workspace: string, project?: string, task?: string) {
  const query = new URLSearchParams({workspace})
  if (project) query.set('project', project)
  if (task) query.set('task', task)
  return '/workspace/projects?' + query
}

export function taskLocationLabel(task: Task) {
  return task.linked_assignment?.projectName || task.source?.project?.name || task.source?.list_name || task.work_list_name || 'Workspace task'
}
