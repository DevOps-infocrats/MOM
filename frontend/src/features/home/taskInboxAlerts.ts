import { useEffect, useRef } from 'react'
import { toast } from 'sonner'
import type { InboxItem } from './homeService'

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
      toast(row.title, {
        id: key + ':' + id,
        description: row.summary,
        position: 'bottom-right',
        action: {label: 'Open task', onClick: () => open(row)},
      })
    }
  }, [items, key, open])
}
