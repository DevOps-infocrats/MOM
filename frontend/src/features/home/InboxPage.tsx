import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Archive, ArrowUpRight, Bell, CheckCheck, Circle, Clock3, CircleAlert, Inbox, ListTodo, SlidersHorizontal } from 'lucide-react'
import type { InboxItem } from './homeService'
import './InboxPage.css'

const folders = [
  { id: 'PRIMARY', label: 'Primary', icon: Inbox },
  { id: 'OTHER', label: 'Other', icon: Bell },
  { id: 'LATER', label: 'Later', icon: Clock3 },
  { id: 'CLEARED', label: 'Cleared', icon: Archive },
] as const

export function inboxTaskPath(taskId: string, workspaceId: string, folder: InboxItem['state'] = 'PRIMARY', blockerId?: string|null) {
  const params = new URLSearchParams({ state: folder, task: taskId, workspace: workspaceId })
  if(blockerId)params.set('blocker',blockerId)
  return '/workspace/inbox?' + params
}

function NotificationContent({ item, showSource }: { item: InboxItem; showSource?: boolean }) {
  const date = new Date(item.created_at)
  const hasDate = Number.isFinite(date.getTime())
  const taskCreated = item.kind === 'TASK_CREATED'
  return <>
    <span className="wi-icon">{item.kind==='TASK_BLOCKER' ? <CircleAlert size={19} aria-hidden="true" /> : taskCreated ? <ListTodo size={19} aria-hidden="true" /> : <Bell size={19} aria-hidden="true" />}</span>
    <span className="wi-copy">
      {taskCreated && <span className="wi-type">{item.title}</span>}
      <strong>{taskCreated ? item.summary || item.title : item.title}</strong>
      {!taskCreated && item.summary && <span className="wi-summary">{item.summary}</span>}
      {showSource && item.workspace_name && <span className="wi-summary">{item.workspace_name}</span>}
    </span>
    <span className="wi-meta">
      {!item.is_read && <span className="wi-unread"><Circle size={8} fill="currentColor" aria-hidden="true" />Unread</span>}
      {hasDate && <time dateTime={date.toISOString()}>{new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date)}</time>}
    </span>
    {item.task_id && <ArrowUpRight className="wi-arrow" size={18} aria-hidden="true" />}
  </>
}

type Props = {
  folder: string
  items: InboxItem[]
  total: number
  unread: number
  filter: string
  onFilter: (value: string) => void
  workspaceId: string
  pushControl?: ReactNode
  loading: boolean
  failed: boolean
  openingTask?: boolean
  taskFailed?: boolean
  onRetryTask?: () => void
  onRetry: () => void
  onRead: (item: InboxItem) => void
  onMove: (item: InboxItem, folder: 'LATER' | 'CLEARED') => void
  onClearAll: () => void
}

export default function InboxPage({ folder, items, total, unread, filter, onFilter, workspaceId, pushControl, loading, failed, openingTask, taskFailed, onRetryTask, onRetry, onRead, onMove, onClearAll }: Props) {
  const label = folders.find(entry => entry.id === folder)?.label || 'Primary'
  return <section className="wi-page" aria-labelledby="wi-title">
    <header className="wi-heading">
      <div className="wi-heading-copy">
        <span className="wi-heading-icon"><Inbox size={24} aria-hidden="true" /></span>
        <div><h1 id="wi-title">Inbox</h1></div>
      </div>
      {pushControl && <div className="wi-push">{pushControl}</div>}
    </header>
    <div className="wi-panel">
      <nav className="wi-folders" aria-label="Inbox folders">
        {folders.map(({ id, label: name, icon: Icon }) => <Link key={id} to={'/workspace/inbox?state=' + id} aria-current={id === folder ? 'page' : undefined}>
          <Icon size={16} aria-hidden="true" /><span>{name}</span>
        </Link>)}
      </nav>
      <div className="wi-toolbar">
        <div><strong>{label}</strong><span>{unread} unread · {total} {total === 1 ? 'update' : 'updates'}</span></div>
        <div className="wi-tools">
          <label><SlidersHorizontal size={15} aria-hidden="true" /><select aria-label="Filter inbox" value={filter} onChange={event => onFilter(event.target.value)}>
            <option value="ALL">All updates</option><option value="UNREAD">Unread</option><option value="READ">Read</option>
          </select></label>
          {folder !== 'CLEARED' && <button type="button" className="wi-action" disabled={!total} onClick={onClearAll}>Clear all</button>}
        </div>
      </div>
      {taskFailed && <div className="wi-loading" role="alert">Couldn’t open this task. It may have been removed or you may no longer have access. <button type="button" className="wi-action" onClick={onRetryTask}>Try again</button></div>}
      {openingTask && <p className="wi-loading" role="status">Opening task…</p>}
      {loading ? <p className="wi-loading" role="status">Loading notifications…</p> :
        failed && !total ? <div className="wi-empty" role="alert"><Bell size={24} aria-hidden="true" /><strong>Couldn’t load notifications</strong><button type="button" className="wi-action" onClick={onRetry}>Try again</button></div> :
          items.length ? <ul className="wi-list">{items.map(item => <li key={item.id} className={item.is_read ? 'wi-row' : 'wi-row wi-row-new'}>
            {item.task_id ? <Link className="wi-content wi-link" to={inboxTaskPath(item.task_id, item.workspace_id || workspaceId, item.state, item.blocker_id)} aria-label={'Open task: ' + (item.kind === 'TASK_CREATED' ? item.summary || item.title : item.title)}>
              <NotificationContent item={item} showSource={item.kind === 'TASK_BLOCKER' && Boolean(item.workspace_id && item.workspace_id !== workspaceId)} /></Link> : <div className="wi-content"><NotificationContent item={item} /></div>}
            <div className="wi-row-actions">
              <button type="button" className="wi-action" onClick={() => onRead(item)}>{item.is_read ? 'Mark unread' : 'Mark read'}</button>
              {item.state !== 'LATER' && item.state !== 'CLEARED' && <button type="button" className="wi-action" onClick={() => onMove(item, 'LATER')}>Later</button>}
              {item.state !== 'CLEARED' && <button type="button" className="wi-action" onClick={() => onMove(item, 'CLEARED')}>Clear</button>}
            </div>
          </li>)}</ul> : <div className="wi-empty"><CheckCheck size={24} aria-hidden="true" /><strong>{filter === 'ALL' ? 'Inbox zero' : 'No matching updates'}</strong><p>{filter === 'ALL' ? 'Updates in this folder will appear here.' : 'Choose All updates to see everything in this folder.'}</p></div>}
    </div>
  </section>
}
