import { createElement, useEffect, useRef } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { toast } from 'sonner'
import type { InboxItem } from './homeService'
import './taskInboxAlerts.css'

const LIMIT = 250
const readSeen = (key: string) => {
  try {
    const items: unknown = JSON.parse(localStorage.getItem(key) || '[]')
    return Array.isArray(items) ? items.filter((id): id is string => typeof id === 'string').slice(-LIMIT) : []
  } catch { return [] }
}

export function markTaskAlertSeen(key: string, taskId: string) {
  try {
    localStorage.setItem(key, JSON.stringify([...readSeen(key).filter(id => id !== taskId), taskId].slice(-LIMIT)))
  } catch { /* Storage might be unavailable; the mounted feed also deduplicates. */ }
}

export const taskAlertKey = (userId: string, workspaceId: string) => 'workday:task-alerts:' + userId + ':' + workspaceId

type TaskAlert = {
  taskName: string
  eventLabel: string
  id: string
  open: () => void
}

export function showTaskAlert({ taskName, eventLabel, id, open }: TaskAlert) {
  const title = taskName.trim() || 'Untitled task'
  const link = createElement('button', {
    type: 'button',
    className: 'task-alert-open',
    'aria-label': 'Open task: ' + title,
    onClick: () => {
      open()
      toast.dismiss(id)
    },
  }, createElement('span', null, title), createElement(ArrowUpRight, { size: 17, 'aria-hidden': true }))

  toast(link, {
    id,
    description: eventLabel,
    duration: 7500,
    position: 'bottom-right',
    className: 'task-alert-toast',
  })
}

export function useTaskInboxAlerts(items: InboxItem[] | undefined, key: string, open: (item: InboxItem) => void) {
  const current = useRef({key: '', startedAt: 0, seen: new Set<string>()})
  useEffect(() => {
    if (current.current.key !== key) current.current = {key, startedAt: Date.now(), seen: new Set()}
    if (!items || !key) return
    const stored = new Set(readSeen(key))
    for (const row of [...items].reverse()) {
      if (row.kind !== 'TASK_CREATED' || !row.task_id || row.is_read || row.state !== 'PRIMARY') continue
      const id = row.task_id
      if (current.current.seen.has(id) || stored.has(id)) continue
      current.current.seen.add(id)
      if (!(Date.parse(row.created_at) >= current.current.startedAt) || document.visibilityState === 'hidden') continue
      markTaskAlertSeen(key, id)
      showTaskAlert({
        id: key + ':' + id,
        taskName: row.summary,
        eventLabel: row.title,
        open: () => open(row),
      })
    }
  }, [items, key, open])
}
