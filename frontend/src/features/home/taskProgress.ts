import type { Task } from './homeService'

type ProgressTask = Pick<Task, 'status' | 'completed_at' | 'available_statuses' | 'progress_percent'>

/** Completion is a workflow fact. Keep the recorded progress to restore on reopen. */
export function visibleTaskProgress(task: ProgressTask): number {
  const status = task.available_statuses?.find(option => option.code === task.status)
  const complete = status ? status.category === 'DONE' || status.category === 'CLOSED'
    : Boolean(task.completed_at) || /^(DONE|CLOSED|COMPLETED)$/.test(task.status.toUpperCase())
  return complete ? 100 : task.progress_percent ?? 0
}
