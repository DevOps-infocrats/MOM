import { useState, type ReactNode } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, ShieldCheck, Trash2, UserRoundPen } from 'lucide-react'
import { toast } from 'sonner'
import ManualMemberWizard from './ManualMemberWizard'
import { workspaceApi, type Workspace, type WorkspaceAgent, type WorkspaceMember } from './workspaceService'
import './WorkspaceMembersPage.css'

const sortColumns = [
  ['employee_id', 'Emp ID'],
  ['full_name', 'Name'],
  ['job_title', 'Designation'],
  ['manager_name', 'Reports to'],
] as const
type SortKey = typeof sortColumns[number][0]
const sortValue = (member: WorkspaceMember, key: SortKey) =>
  key === 'full_name' ? member.directory_name || member.full_name || member.email : key === 'manager_name' ? member.manager_name || member.manager_agent_name || '' : member[key] || ''
const roleLabels = { OWNER: 'Owner', ADMIN: 'Admin', MEMBER: 'Member' }

type Row = { kind: 'member'; member: WorkspaceMember } | { kind: 'agent'; agent: WorkspaceAgent }
const rowValue = (row: Row, key: SortKey) => row.kind === 'member' ? sortValue(row.member, key)
  : key === 'full_name' ? row.agent.name
  : key === 'manager_name' ? row.agent.manager_member_name || row.agent.manager_agent_name || '' : ''

export function WorkspaceMemberTable({ workspace, members, allMembers, manager, agents = [], empty, filterKey,
  keepInputOrder = false, onOpenMember, onOpenAgents }: {
  workspace: Workspace; members: WorkspaceMember[]; allMembers: WorkspaceMember[]; manager: boolean
  agents?: WorkspaceAgent[]; empty: ReactNode; filterKey: string; keepInputOrder?: boolean
  onOpenMember?: (member: WorkspaceMember) => void; onOpenAgents?: () => void
}) {
  const client = useQueryClient()
  const [editing, setEditing] = useState<WorkspaceMember | null>(null)
  const [pageSize, setPageSize] = useState(10)
  const [requested, setRequested] = useState({ key: filterKey, page: 1 })
  const [sortChoice, setSortChoice] = useState<{ key: SortKey; descending: boolean }>()
  const sort = sortChoice ?? (!keepInputOrder ? { key: 'full_name' as const, descending: false } : undefined)
  const setSort = setSortChoice
  const goToPage = (page: number) => setRequested({ key: filterKey, page })
  const refresh = () => Promise.all(['workspace-members','workspace-teams','workspace-team-members','workspace-invitations']
    .map(key => client.invalidateQueries({ queryKey: [key, workspace.id] })))
  const updateMember = useMutation({ mutationFn: ({ id, state }: { id: string; state: 'ACTIVE'|'SUSPENDED' }) => workspaceApi.updateMember(workspace.id, id, { state }), onSuccess: () => { void refresh(); toast.success('Member access updated.') }, onError: () => toast.error('Could not update member access.') })
  const updateRole = useMutation({ mutationFn: ({ id, role: nextRole }: { id: string; role: 'ADMIN'|'MEMBER' }) => workspaceApi.updateMember(workspace.id, id, { role: nextRole }), onSuccess: () => { void refresh(); toast.success('Member role updated.') }, onError: () => toast.error('Could not update this member role.') })
  const removeMember = useMutation({ mutationFn: (id: string) => workspaceApi.removeMember(workspace.id, id), onSuccess: () => { void refresh(); toast.success('Member removed from workspace.') }, onError: () => toast.error('Could not remove this member.') })


  const filtered: Row[] = [...members.map(member => ({ kind: 'member' as const, member })), ...agents.map(agent => ({ kind: 'agent' as const, agent }))]
  if (sort) filtered.sort((a, b) => {
    const left = rowValue(a, sort.key), right = rowValue(b, sort.key)
    if (!left || !right) return Number(!left) - Number(!right)
    return left.localeCompare(right, undefined, { numeric: true, sensitivity: 'base' }) * (sort.descending ? -1 : 1)
  })
  const pageCount = Math.ceil(filtered.length / pageSize) || 1
  const page = Math.min(requested.key === filterKey ? requested.page : 1, pageCount)
  const start = (page - 1) * pageSize
  const shownRows = filtered.slice(start, start + pageSize)
  const label = agents.length ? 'accounts' : 'members'
  const sortHeading = (key: SortKey) => {
    const label = sortColumns.find(([id]) => id === key)![1]
    const direction = sort?.key === key ? (sort.descending ? 'descending' : 'ascending') : undefined
    const Icon = direction === 'descending' ? ArrowDown : direction === 'ascending' ? ArrowUp : ArrowUpDown
    return <th scope="col" aria-sort={direction}><button type="button" onClick={() => { setSort({ key, descending: sort?.key === key && !sort.descending }); goToPage(1) }}>{label}<Icon size={13} aria-hidden="true"/></button></th>
  }
  return <>
      <div className="member-directory-scroll" tabIndex={0} role="region" aria-label="Scrollable member table">
        <table aria-label="Workspace members">
          <thead><tr>{sortHeading('employee_id')}{sortHeading('full_name')}{manager && <th scope="col">Phone</th>}{sortHeading('job_title')}<th scope="col">Role</th>{sortHeading('manager_name')}<th scope="col">Status</th>{manager && <th scope="col">Actions</th>}</tr></thead>
          <tbody>
          {shownRows.map(row => {
            if (row.kind === "agent") {
              const { agent } = row
              return <tr key={'agent:' + agent.id}><td>-</td><th scope="row"><button type="button" className="member-directory-profile" onClick={onOpenAgents}>{agent.name}</button><small>AI agent</small></th>{manager && <td>-</td>}<td>{agent.description || '-'}</td><td>{agent.kind.replaceAll('_', ' ')}</td><td>{agent.manager_member_name || agent.manager_agent_name || '-'}</td><td><span className={'member-directory-status ' + agent.state.toLowerCase()}>{agent.state[0] + agent.state.slice(1).toLowerCase()}</span></td>{manager && <td>-</td>}</tr>
            }
            const { member } = row
            const name = member.directory_name || member.full_name || member.email
            const canManage = manager && member.role !== 'OWNER' && ((workspace.role === 'OWNER' || workspace.portal_admin) || member.role !== 'ADMIN')
            return <tr key={member.id}>
              <td>{member.employee_id || '—'}</td><th scope="row">{onOpenMember ? <button className="member-directory-profile" type="button" onClick={() => onOpenMember(member)}>{name}</button> : <strong>{name}</strong>}{(member.contact_email || member.email) !== name && <small>{member.contact_email || member.email}</small>}</th>
              {manager && <td className="member-directory-phone">{member.phone_number || '—'}</td>}
              <td>{member.job_title || '—'}</td>
              <td>{member.custom_role_name && <strong>{member.custom_role_name}</strong>}
                {(workspace.role === 'OWNER' || workspace.portal_admin) && member.role !== 'OWNER' && !member.access_scope ? <select aria-label={`Role for ${member.email}`} value={member.role} disabled={updateRole.isPending} onChange={event => updateRole.mutate({ id: member.id, role: event.target.value as 'ADMIN'|'MEMBER' })}>
                  <option value="MEMBER">Member</option><option value="ADMIN">Admin</option>
                </select> : <span>{roleLabels[member.role]}</span>}
              </td>
              <td>{member.manager_name || member.manager_agent_name || '—'}</td>
              <td><span className={`member-directory-status ${member.state === 'ACTIVE' ? 'active' : 'suspended'}`}>{member.state === 'ACTIVE' ? 'Active' : 'Suspended'}</span></td>
              {manager && <td>{canManage ? <>
                <div className="member-directory-row-actions">
                  <button type="button" title="Edit member" aria-label={'Edit member '+name} onClick={() => setEditing(member)}><UserRoundPen size={16} aria-hidden="true"/></button>
                  <button type="button" className="member-directory-remove" title="Remove from workspace" aria-label="Remove" disabled={removeMember.isPending} onClick={() => { if (window.confirm('Remove ' + name + ' from this workspace?')) removeMember.mutate(member.id) }}><Trash2 size={16} aria-hidden="true"/></button>
                  <button type="button" title={member.state === 'ACTIVE' ? 'Suspend access' : 'Reactivate access'} aria-label={member.state === 'ACTIVE' ? 'Suspend' : 'Reactivate'} disabled={updateMember.isPending} onClick={() => updateMember.mutate({ id: member.id, state: member.state === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE' })}><ShieldCheck size={16} aria-hidden="true"/></button>
                </div>
              </> : '—'}</td>}
            </tr>
          })}
          {!shownRows.length && <tr><td colSpan={manager ? 8 : 6} className="member-directory-empty">{empty}</td></tr>}
          </tbody>
        </table>
      </div>
      <footer className="member-directory-pagination">
        <span aria-live="polite">{filtered.length ? `Showing ${start + 1}–${start + shownRows.length} of ${filtered.length} ${label}` : 'Showing 0 ' + label}</span>
        <nav aria-label="Member pagination">
          <button type="button" disabled={page === 1} aria-label="Previous members page" onClick={() => goToPage(page - 1)}><ChevronLeft size={17} aria-hidden="true"/></button>
          {Array.from({ length: Math.min(5, pageCount) }, (_, index) => Math.max(1, Math.min(page - 2, pageCount - 4)) + index).map(number => <button type="button" key={number} aria-label={`Members page ${number}`} aria-current={number === page ? 'page' : undefined} onClick={() => goToPage(number)}>{number}</button>)}
          <button type="button" disabled={page === pageCount} aria-label="Next members page" onClick={() => goToPage(page + 1)}><ChevronRight size={17} aria-hidden="true"/></button>
        </nav>
        <label className="member-directory-field"><select aria-label="Members per page" value={pageSize} onChange={event => { setPageSize(Number(event.target.value)); goToPage(1) }}>{[10,25,50].map(size => <option key={size} value={size}>{size} per page</option>)}</select></label>
      </footer>
    {manager && editing && <ManualMemberWizard key={editing.id} workspace={workspace} member={editing} people={allMembers} teams={[]} roles={[]} canManageRoles={false} onClose={() => setEditing(null)}/>}
  </>
}
