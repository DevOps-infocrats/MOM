import type { Task, TaskStatusOption } from './homeService'

export const TASK_STATUS_COLORS = {
  blocked: '#df4357',
  active: '#ed9b36',
  complete: '#24a879',
} as const

export function statusCategoryColor(category?: string, label = ''): string {
  const normalizedCategory = (category || '').toUpperCase()
  const normalizedLabel = label.toLowerCase()
  if (normalizedCategory === 'DONE' || normalizedCategory === 'CLOSED' || /done|complete|closed/.test(normalizedLabel)) {
    return TASK_STATUS_COLORS.complete
  }
  if (/blocked|stuck|waiting|hold/.test(`${normalizedCategory} ${normalizedLabel}`)) {
    return TASK_STATUS_COLORS.blocked
  }
  return TASK_STATUS_COLORS.active
}

export function taskStatusColor(task: Pick<Task, 'status' | 'completed_at' | 'is_blocked' | 'is_waiting_buffer' | 'available_statuses'>): string {
  if (task.completed_at) return TASK_STATUS_COLORS.complete
  if (task.is_blocked || task.is_waiting_buffer) return TASK_STATUS_COLORS.blocked
  const status = task.available_statuses?.find(option => option.code === task.status)
  return statusCategoryColor(status?.category, status?.name || task.status)
}

export function statusOptionColor(status: Pick<TaskStatusOption, 'category' | 'name'>): string {
  return statusCategoryColor(status.category, status.name)
}
