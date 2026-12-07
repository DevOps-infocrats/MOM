import { useId, useState } from 'react'
import './TeamRoster.css'

export type ReportingActor = {
  id: string
  name: string
  managerId: string
  active: boolean
}

export function availableManagers(actors: ReportingActor[], subjectId: string) {
  const byId = new Map(actors.map(actor => [actor.id, actor]))
  return actors.filter(actor => {
    if (!actor.active) return false
    const seen = new Set<string>()
    let cursor = actor.id
    while (cursor) {
      if (cursor === subjectId || seen.has(cursor)) return false
      seen.add(cursor)
      cursor = byId.get(cursor)?.managerId || ''
    }
    return true
  }).sort((a, b) => a.name.localeCompare(b.name))
}

export default function ReportingManagerEditor({ scope, subjectName, subjectId, currentId, currentName, actors, canEdit, save }: {
  scope: string
  subjectName: string
  subjectId: string
  currentId: string
  currentName: string
  actors: ReportingActor[]
  canEdit: boolean
  save: (managerId: string | null) => Promise<unknown>
}) {
  const id = useId()
  const [draft, setDraft] = useState(currentId)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const options = availableManagers(actors, subjectId)
  const changed = draft !== currentId
  const newManager = options.find(actor => actor.id === draft)
  return <form className="profile-manager reporting-editor" aria-label={scope} onSubmit={async event => {
    event.preventDefault()
    if (!canEdit || busy || !changed || (draft && !newManager)) return
    setBusy(true)
    setError('')
    try { await save(draft || null); setSaved(true) }
    catch (reason) {
      const data = (reason as { response?: { data?: Record<string, unknown> } })?.response?.data
      const message = [data?.manager_id, data?.manager_agent_id, data?.detail].flat().find(value => typeof value === 'string')
      setError(typeof message === 'string' ? message : 'Could not save the reporting line. Please try again.')
    } finally { setBusy(false) }
  }}>
    <label htmlFor={id}>{scope}</label>
    <select id={id} aria-describedby={id + '-hint'} disabled={!canEdit || busy} value={draft} onChange={event => {
      setDraft(event.target.value); setError(''); setSaved(false)
    }}>
      <option value="">No manager</option>
      {currentId && !options.some(actor => actor.id === currentId) && <option value={currentId}>{currentName || 'Current manager'} (unavailable)</option>}
      {options.map(actor => <option key={actor.id} value={actor.id}>{actor.name}</option>)}
    </select>
    <small id={id + '-hint'}>Changes this reporting line only. Workspace access and other reporting lines stay the same.</small>
    {changed && <p>{newManager ? <>{subjectName} will report to <strong>{newManager.name}</strong>.</> : !draft ? <>{subjectName} will have no manager in this scope.</> : 'This manager is no longer available. Choose another.'}</p>}
    {error && <p role="alert">{error}</p>}
    {saved && !changed && <p role="status">Reporting line updated.</p>}
    {canEdit && changed && <div className="reporting-editor-actions">
      <button type="button" className="teams-button subtle" disabled={busy} onClick={() => {setDraft(currentId); setError('')}}>Cancel</button>
      <button type="submit" className="teams-button primary" disabled={busy || Boolean(draft && !newManager)}>{busy ? 'Saving…' : 'Save reporting line'}</button>
    </div>}
  </form>
}
