import { useState } from 'react'
import { Plus, Search } from 'lucide-react'
import type { TeamPerson } from './workspaceService'
import './TeamRoster.css'

const name = (person: TeamPerson) => person.full_name || person.email

export default function TeamRoster({ teamName, people, canManage, canAdd=true, busy, onAdd, onSelect, onRemove, onChart }: {
  teamName: string
  people: TeamPerson[]
  canManage: boolean
  canAdd?: boolean
  busy: boolean
  onAdd: () => void
  onSelect: (userId: string) => void
  onRemove: (userId: string) => Promise<unknown>
  onChart: () => void
}) {
  const [search, setSearch] = useState('')
  const [onlyUnassigned, setOnlyUnassigned] = useState(false)
  const [pendingRemoval, setPendingRemoval] = useState<string | null>(null)
  const withoutManager = (person: TeamPerson) => !person.manager_id && !person.manager_agent_id
  const unassigned = people.filter(person => person.state === 'ACTIVE' && withoutManager(person)).length
  const visible = people.filter(person => {
    if (onlyUnassigned && (person.state !== 'ACTIVE' || !withoutManager(person))) return false
    return [name(person), person.email, person.job_title, person.role, person.department, person.manager_name, person.manager_agent_name]
      .some(value => value?.toLowerCase().includes(search.trim().toLowerCase()))
  }).sort((a, b) => name(a).localeCompare(name(b)))
  return <section className="teams-panel team-roster" aria-label="Team roster">
    <div className="teams-panel-heading">
      <div><h3>Team roster</h3><p>{teamName} · {people.length} {people.length === 1 ? 'member' : 'members'}. Team reporting is separate from workspace reporting.</p></div>
      <div className="team-roster-actions">
        <button className="teams-button subtle" onClick={onChart}>View team chart</button>
        {canManage && canAdd && <button className="teams-button primary" onClick={onAdd}><Plus size={15} /> Add member</button>}
      </div>
    </div>
    <div className="team-roster-filters">
      <label className="teams-search"><Search size={15} /><input aria-label="Search team roster" placeholder="Name, role, department, manager…" value={search} onChange={event => setSearch(event.target.value)} /></label>
      <label><input type="checkbox" checked={onlyUnassigned} onChange={event => setOnlyUnassigned(event.target.checked)} /> No manager ({unassigned})</label>
    </div>
    {visible.length ? <div className="teams-table-scroll"><table>
      <thead><tr><th scope="col">Member</th><th scope="col">Workspace role</th><th scope="col">Team manager</th>{canManage && <th scope="col">Membership</th>}</tr></thead>
      <tbody>{visible.map(person => <tr key={person.id}>
        <td><button className="team-row-person" onClick={() => onSelect(person.user_id)}>{name(person)}</button><small>{person.job_title || person.email}{person.state === 'SUSPENDED' ? ' · Suspended' : ''}</small></td>
        <td>{({ OWNER: 'Owner', ADMIN: 'Admin', MEMBER: 'Member' })[person.role]}</td>
        <td>{person.manager_agent_name || person.manager_name || (withoutManager(person) ? 'No manager' : 'Manager unavailable')}</td>
        {canManage && <td>{pendingRemoval === person.user_id ? <div className="team-roster-confirm">
          <span>Remove from {teamName}? Workspace access stays unchanged.</span>
          <button className="teams-button subtle" disabled={busy} onClick={() => setPendingRemoval(null)}>Cancel</button>
          <button className="teams-button subtle danger" disabled={busy} onClick={() => { void onRemove(person.user_id).then(() => setPendingRemoval(null), () => {}) }}>Confirm removal</button>
        </div> : <button className="teams-button subtle" aria-label={'Remove ' + name(person) + ' from team'} disabled={busy} onClick={() => setPendingRemoval(person.user_id)}>Remove</button>}</td>}
      </tr>)}</tbody>
    </table></div> : <div className="teams-empty" role="status">{people.length ? 'No members match your filters.' : 'No members on this team yet.'}</div>}
  </section>
}
