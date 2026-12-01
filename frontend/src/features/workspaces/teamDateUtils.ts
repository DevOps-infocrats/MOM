export function dateKeyInTimeZone(date: Date, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timeZone || undefined,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const value = (type: Intl.DateTimeFormatPartTypes) => parts.find(part => part.type === type)?.value || ''
  return `${value('year')}-${value('month')}-${value('day')}`
}

export function workspaceDateKey(value: string | null | undefined, timeZone?: string): string | null {
  if (!value) return null
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : dateKeyInTimeZone(date, timeZone)
}

type TaskScheduleFields = {
  planned_start_date?: string | null
  planned_start_at?: string | null
  forecast_start_at?: string | null
  ready_at?: string | null
  due_at?: string | null
  forecast_end_at?: string | null
}

export function taskScheduleWindow(task: TaskScheduleFields, timeZone?: string) {
  const plannedStart = task.planned_start_date || workspaceDateKey(task.planned_start_at, timeZone)
  const forecastStart = workspaceDateKey(task.forecast_start_at, timeZone)
  const readyStart = workspaceDateKey(task.ready_at, timeZone)
  const dueDate = workspaceDateKey(task.due_at, timeZone)
  const forecastEnd = workspaceDateKey(task.forecast_end_at, timeZone)
  const start = forecastStart || (readyStart && (!plannedStart || readyStart > plannedStart) ? readyStart : plannedStart) || dueDate || forecastEnd
  const end = forecastEnd || dueDate || start
  return { start, end }
}

export function isTaskOverdueByWorkspaceDate(dueAt: string | null | undefined, isComplete: boolean, timeZone?: string, now = new Date()): boolean {
  const dueDate = workspaceDateKey(dueAt, timeZone)
  return Boolean(dueDate && !isComplete && dueDate < dateKeyInTimeZone(now, timeZone))
}

export function formatWorkspaceDate(value: string | null | undefined, timeZone?: string): string {
  if (!value) return 'No due date'
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value)
  const date = new Date(dateOnly ? `${value}T12:00:00Z` : value)
  if (Number.isNaN(date.getTime())) return 'Invalid date'
  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(dateOnly ? { timeZone: 'UTC' } : timeZone ? { timeZone } : {}),
  })
}
