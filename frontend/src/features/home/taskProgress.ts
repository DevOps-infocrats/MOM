import type { Task } from './homeService'

type ProgressTask = Pick<Task, 'status' | 'completed_at' | 'available_statuses' | 'progress_percent' | 'progress_breakdown'> & { subtasks?: ProgressTask[] }

/** A terminal task contributes 100%, but reopening restores its underlying work. */
function exactTaskProgress(task: ProgressTask): number {
  const status = task.available_statuses?.find(option => option.code === task.status)
  const complete = status ? status.category === 'DONE' || status.category === 'CLOSED'
    : Boolean(task.completed_at) || /^(DONE|CLOSED|COMPLETED)$/.test(task.status.toUpperCase())
  if (complete) return 100
  const children = task.subtasks || []
  if (!children.length || (task.progress_breakdown?.subtasks !== undefined && task.progress_breakdown.subtasks > children.length)) {
    return task.progress_percent ?? 0
  }
  const { checkpoints, completed_checkpoints } = task.progress_breakdown ?? { checkpoints: 0, completed_checkpoints: 0 }
  return (completed_checkpoints * 100 + children.reduce((total, child) => total + exactTaskProgress(child), 0)) / (children.length + checkpoints)
}

export function visibleTaskProgress(task: ProgressTask): number {
  return Math.round(exactTaskProgress(task))
}
