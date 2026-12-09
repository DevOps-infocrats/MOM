import { useRef, useState } from 'react'
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronDown, ChevronLeft, ChevronRight, ListFilter, Search, ShieldCheck, Trash2, UserRoundPen } from 'lucide-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { workspaceApi, type Workspace, type WorkspaceMember } from './workspaceService'
import { getApiError } from '../../core/api/http'
import { invitationDeliveryMessage, invitationDeliveryStatus, invitationStatus } from './invitationDelivery'
import ManualMemberWizard from './ManualMemberWizard'
import './WorkspaceMembersPage.css'

const sortColumns = [
  ['employee_id', 'Emp ID'],
  ['full_name', 'Name'],
  ['job_title', 'Designation'],
  ['manager_name', 'Reports to'],
] as const
type SortKey = typeof sortColumns[number][0]
const sortValue = (member: WorkspaceMember, key: SortKey) =>
  key === 'full_name' ? member.full_name || member.email : key === 'manager_name' ? member.manager_name || member.manager_agent_name || '' : member[key] || ''
const roleLabels = { OWNER: 'Owner', ADMIN: 'Admin', MEMBER: 'Member' }

export function WorkspaceMembersPage({ workspace }: { workspace: Workspace }) {
  const client = useQueryClient()
  const [editing, setEditing] = useState<WorkspaceMember | null>(null)
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<'ADMIN'|'MEMBER'>('MEMBER')
  const [delivery, setDelivery] = useState('')
  const [listFilter,setListFilter] = useState('all')
  const [memberSearch, setMemberSearch] = useState('')
  const [designation, setDesignation] = useState('')
  const [pageSize, setPageSize] = useState(10)
  const [requestedPage, setRequestedPage] = useState(1)
  const [sort, setSort] = useState<{ key: SortKey; descending: boolean }>({ key: 'full_name', descending: false })
  const [inviteOpen, setInviteOpen] = useState(false)
  const actionsRef = useRef<HTMLDetailsElement>(null)
  const historyRef = useRef<HTMLElement>(null)

  const manager = workspace.effective_permissions?.manage_members ?? (workspace.role === 'OWNER' || workspace.role === 'ADMIN')
  const members = useQuery({ queryKey: ['workspace-members', workspace.id], queryFn: () => workspaceApi.members(workspace.id) })
  const invitations = useQuery({ queryKey: ['workspace-invitations', workspace.id], queryFn: () => workspaceApi.invitations(workspace.id), enabled: manager })
  const refresh = () => Promise.all([
    client.invalidateQueries({ queryKey: ['workspace-members', workspace.id] }),
    client.invalidateQueries({ queryKey: ['workspace-invitations', workspace.id] }),
  ])
  const createInvite = useMutation({
    mutationFn: () => workspaceApi.emailInvitation(workspace.id, email.trim(), role),
    onSuccess: invitation => {
      setEmail('')
      setDelivery(invitationDeliveryMessage(invitation))
      void refresh()
    },
    onError: error => toast.error(getApiError(error, 'Could not send this invitation.')),
  })
  const revokeInvite = useMutation({ mutationFn: (id: string) => workspaceApi.revokeInvitation(workspace.id, id), onSuccess: () => { void refresh(); toast.success('Invitation revoked.') }, onError: () => toast.error('Could not revoke this invitation.') })
  const resendInvite = useMutation({ mutationFn:(id:string)=>workspaceApi.resendInvitation(workspace.id,id),onSuccess:invitation=>{setDelivery(invitationDeliveryMessage(invitation));void refresh()},onError:error=>toast.error(getApiError(error, 'Could not resend this invitation.')) })
  const visibleInvites=(invitations.data||[]).filter(value=>listFilter==='all'||invitationStatus(value)===listFilter)
  const updateMember = useMutation({ mutationFn: ({ id, state }: { id: string; state: 'ACTIVE'|'SUSPENDED' }) => workspaceApi.updateMember(workspace.id, id, { state }), onSuccess: () => { void refresh(); toast.success('Member access updated.') }, onError: () => toast.error('Could not update member access.') })
  const updateRole = useMutation({ mutationFn: ({ id, role: nextRole }: { id: string; role: 'ADMIN'|'MEMBER' }) => workspaceApi.updateMember(workspace.id, id, { role: nextRole }), onSuccess: () => { void refresh(); toast.success('Member role updated.') }, onError: () => toast.error('Could not update this member role.') })
  const removeMember = useMutation({ mutationFn: (id: string) => workspaceApi.removeMember(workspace.id, id), onSuccess: () => { void refresh(); toast.success('Member removed from workspace.') }, onError: () => toast.error('Could not remove this member.') })

  const allMembers = members.data || []
  const designations = [...new Set(allMembers.map(member => member.job_title?.trim()).filter(Boolean))].sort((a, b) => (a || '').localeCompare(b || ''))
  const designationFilter = designations.includes(designation) ? designation : ''
  const query = memberSearch.trim().toLowerCase()
  const filtered = allMembers.filter(member => (!designationFilter || member.job_title?.trim() === designationFilter) && (
    !query || [member.full_name, member.email, member.employee_id, manager ? member.phone_number : '', member.job_title, member.custom_role_name, roleLabels[member.role], member.manager_name, member.manager_agent_name].some(value => value?.toLowerCase().includes(query))
  )).sort((a,b) => {
    const left = sortValue(a, sort.key), right = sortValue(b, sort.key)
    if (!left || !right) return Number(!left) - Number(!right)
    return left.localeCompare(right, undefined, { numeric:true, sensitivity:'base' }) * (sort.descending ? -1 : 1)
  })
  const pageCount = Math.ceil(filtered.length / pageSize) || 1
  const page = Math.max(1, Math.min(requestedPage, pageCount))
  const start = (page - 1) * pageSize
  const shownMembers = filtered.slice(start, start + pageSize)
  const sortHeading = (key: SortKey) => {
    const label = sortColumns.find(([id]) => id === key)![1]
    const direction = sort.key === key ? (sort.descending ? 'descending' : 'ascending') : undefined
    const Icon = direction === 'descending' ? ArrowDown : direction === 'ascending' ? ArrowUp : ArrowUpDown
    return <th scope="col" aria-sort={direction}><button type="button" onClick={() => { setSort({ key, descending: sort.key === key && !sort.descending }); setRequestedPage(1) }}>{label}<Icon size={13} aria-hidden="true"/></button></th>
  }
  return <div className="workspace-members-page">
    <header className="member-directory-heading">
      <p className="member-directory-crumb">Teams <ChevronRight size={13} aria-hidden="true"/> All Members</p>
      <h1>All Members</h1>
      <p className="home-muted">Find and manage people in <b>{workspace.name}</b>.</p>
    </header>
    {manager && inviteOpen && <section className="home-panel workspace-invite-panel">
      <h2>Invite people</h2>
      <form className="home-form" onSubmit={event => { event.preventDefault(); if (email.trim()) createInvite.mutate() }}>
        <input aria-label="Invite email" type="email" required autoFocus placeholder="name@example.com" value={email} onChange={event => setEmail(event.target.value)} />
        <select aria-label="Invite role" value={role} onChange={event => setRole(event.target.value as 'ADMIN'|'MEMBER')}>
          {workspace.role === 'OWNER' && <option value="ADMIN">Admin</option>}
          <option value="MEMBER">Member</option>
        </select>
        <button className="home-primary" disabled={!email.trim() || createInvite.isPending}>Send invitation</button>
        <button type="button" className="member-directory-secondary" onClick={() => { setInviteOpen(false); actionsRef.current?.querySelector('summary')?.focus() }}>Close</button>
      </form>
      <p className="home-muted">Invitations expire after seven days and can only be accepted by the invited email address.</p>
    </section>}
    {delivery && <p role="status" className="home-muted">{delivery}</p>}
    <section className="member-directory" aria-label="Workspace members">
      <div className="member-directory-toolbar">
        <label className="member-directory-field"><Search size={17} aria-hidden="true"/><input aria-label="Search members" placeholder="Search members..." value={memberSearch} onChange={event => { setMemberSearch(event.target.value); setRequestedPage(1) }}/></label>
        <div className="member-directory-filters">
          <label className="member-directory-field"><ListFilter size={17} aria-hidden="true"/><select aria-label="Filter by designation" value={designationFilter} onChange={event => { setDesignation(event.target.value); setRequestedPage(1) }}><option value="">All Designations</option>{designations.map(name => <option key={name} value={name}>{name}</option>)}</select></label>
          {manager && <details ref={actionsRef} className="member-directory-actions" onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false }} onKeyDown={event => { if (event.key === 'Escape' && event.currentTarget.open) { event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus() } }}>
            <summary>Actions <ChevronDown size={15} aria-hidden="true"/></summary>
            <div><button type="button" onClick={() => { if (actionsRef.current) actionsRef.current.open = false; setInviteOpen(true) }}>Invite people</button><button type="button" onClick={() => { if (actionsRef.current) actionsRef.current.open = false; historyRef.current?.scrollIntoView?.({block:'start'}); historyRef.current?.focus({preventScroll:true}) }}>Invitation history</button></div>
          </details>}
        </div>
      </div>
      <div className="member-directory-scroll" tabIndex={0} role="region" aria-label="Scrollable member table">
        <table aria-label="Workspace members">
          <thead><tr>{sortHeading('employee_id')}{sortHeading('full_name')}{manager && <th scope="col">Phone</th>}{sortHeading('job_title')}<th scope="col">Role</th>{sortHeading('manager_name')}<th scope="col">Status</th>{manager && <th scope="col">Actions</th>}</tr></thead>
          <tbody>
          {shownMembers.map(member => {
            const name = member.full_name || member.email
            const canManage = manager && member.role !== 'OWNER' && (workspace.role === 'OWNER' || member.role !== 'ADMIN')
            return <tr key={member.id}>
              <td>{member.employee_id || '—'}</td><th scope="row"><strong>{name}</strong>{member.email !== name && <small>{member.email}</small>}</th>
              {manager && <td className="member-directory-phone">{member.phone_number || '—'}</td>}
              <td>{member.job_title || '—'}</td>
              <td>{member.custom_role_name && <strong>{member.custom_role_name}</strong>}
                {workspace.role === 'OWNER' && member.role !== 'OWNER' ? <select aria-label={`Role for ${member.email}`} value={member.role} disabled={updateRole.isPending} onChange={event => updateRole.mutate({ id: member.id, role: event.target.value as 'ADMIN'|'MEMBER' })}>
                  <option value="MEMBER">Member</option><option value="ADMIN">Admin</option>
                </select> : <span>{roleLabels[member.role]}</span>}
              </td>
              <td>{member.manager_name || member.manager_agent_name || '—'}</td>
              <td><span className={`member-directory-status ${member.state === 'ACTIVE' ? 'active' : 'suspended'}`}>{member.state === 'ACTIVE' ? 'Active' : 'Suspended'}</span></td>
              {manager && <td>{canManage ? <>
                <div className="member-directory-row-actions">
                  <button type="button" title="Edit member" aria-label={'Edit member '+name} onClick={() => setEditing(member)}><UserRoundPen size={16} aria-hidden="true"/></button>
                  <button type="button" className="member-directory-remove" title="Remove from workspace" aria-label="Remove" disabled={removeMember.isPending} onClick={() => removeMember.mutate(member.id)}><Trash2 size={16} aria-hidden="true"/></button>
                  <button type="button" title={member.state === 'ACTIVE' ? 'Suspend access' : 'Reactivate access'} aria-label={member.state === 'ACTIVE' ? 'Suspend' : 'Reactivate'} disabled={updateMember.isPending} onClick={() => updateMember.mutate({ id: member.id, state: member.state === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE' })}><ShieldCheck size={16} aria-hidden="true"/></button>
                </div>
              </> : '—'}</td>}
            </tr>
          })}
          {!shownMembers.length && <tr><td colSpan={manager ? 8 : 6} className="member-directory-empty">
            {members.isError ? <span role="alert">Could not load members. <button type="button" onClick={() => void members.refetch()}>Retry</button></span> : members.isLoading ? <span role="status">Loading members.</span> : query || designationFilter ? <>No members match these filters. <button type="button" onClick={() => { setDesignation(''); setMemberSearch(''); setRequestedPage(1) }}>Clear filters</button></> : 'No members found.'}
          </td></tr>}
          </tbody>
        </table>
      </div>
      <footer className="member-directory-pagination">
        <span aria-live="polite">{filtered.length ? `Showing ${start + 1}–${start + shownMembers.length} of ${filtered.length} members` : 'Showing 0 members'}</span>
        <nav aria-label="Member pagination">
          <button type="button" disabled={page === 1} aria-label="Previous members page" onClick={() => setRequestedPage(page - 1)}><ChevronLeft size={17} aria-hidden="true"/></button>
          {Array.from({ length: Math.min(5, pageCount) }, (_, index) => Math.max(1, Math.min(page - 2, pageCount - 4)) + index).map(number => <button type="button" key={number} aria-label={`Members page ${number}`} aria-current={number === page ? 'page' : undefined} onClick={() => setRequestedPage(number)}>{number}</button>)}
          <button type="button" disabled={page === pageCount} aria-label="Next members page" onClick={() => setRequestedPage(page + 1)}><ChevronRight size={17} aria-hidden="true"/></button>
        </nav>
        <label className="member-directory-field"><select aria-label="Members per page" value={pageSize} onChange={event => { setPageSize(Number(event.target.value)); setRequestedPage(1) }}>{[10,25,50].map(size => <option key={size} value={size}>{size} per page</option>)}</select></label>
      </footer>
    </section>
    {manager && editing && <ManualMemberWizard key={editing.id} workspace={workspace} member={editing} people={allMembers} teams={[]} roles={[]} canManageRoles={false} onClose={() => setEditing(null)}/>}
    {manager && <section className="home-panel member-directory-history" ref={historyRef} tabIndex={-1}>
      <h2>Invitation history</h2>
      <label>Filter invitations <select value={listFilter} onChange={event=>setListFilter(event.target.value)}>{['all','Pending acceptance','Accepted','Expired','Revoked'].map(item=><option key={item} value={item}>{item==='all'?'All invitations':item}</option>)}</select></label>
      {invitations.isError && <p role="alert">Could not load invitations. <button onClick={()=>void invitations.refetch()}>Retry</button></p>}
      {invitations.isLoading && <p role="status">Loading invitations…</p>}
      {visibleInvites.map(invitation => {
        const state=invitationStatus(invitation)
        const canManage=invitation.role!=='ADMIN'||workspace.role==='OWNER'
        return <article className="home-row" key={invitation.id}>
          <div><b>{invitation.email}</b><p>{invitation.role}{invitation.team_name?` · ${invitation.team_name}`:''} · {state}</p>
            {invitation.onboarding && <small>Email: {invitationDeliveryStatus(invitation)}</small>}
            {state==='Pending acceptance' && <small>Expires {new Date(invitation.expires_at).toLocaleDateString()}. {invitation.onboarding&&invitationDeliveryMessage(invitation)}</small>}</div>
          {canManage&&invitation.onboarding&&(state==='Pending acceptance'||state==='Expired')&&<button disabled={resendInvite.isPending||revokeInvite.isPending} onClick={()=>resendInvite.mutate(invitation.id)}>Resend</button>}
          {canManage&&(state==='Pending acceptance'||state==='Expired')&&<button disabled={revokeInvite.isPending||resendInvite.isPending} onClick={()=>revokeInvite.mutate(invitation.id)}>Revoke</button>}
        </article>
      })}
      {!invitations.isError&&!invitations.isLoading&&!visibleInvites.length&&<p className="home-muted">No invitations in this view.</p>}
    </section>}
  </div>
}

export function AcceptWorkspaceInvitationPage() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const client = useQueryClient()
  const { hash } = useLocation()
  const token = params.get('token') || new URLSearchParams(hash.slice(1)).get('invite') || ''
  const accept = useMutation({
    mutationFn: () => workspaceApi.acceptInvitation(token),
    onSuccess: async membership => {
      try {
        const workspaces = await workspaceApi.list()
        client.setQueryData(['workspaces'], workspaces)
      } catch {
        toast.error('You joined the workspace, but its list could not refresh. Reload this page to continue.')
        return
      }
      localStorage.setItem('active-workspace-id', membership.workspace_id)
      toast.success('You joined the workspace.')
      navigate('/workspace/', { replace: true })
    },
    onError: error => toast.error(getApiError(error, 'This invitation is invalid, expired, already used, or belongs to another email address.')),
  })
  return <section className="home-panel workspace-accept-invite">
    <h1>Join workspace</h1>
    <p className="home-muted">Sign in with the email address that received this invitation, then accept to join.</p>
    <button className="home-primary" disabled={!token || accept.isPending} onClick={() => accept.mutate()}>Accept invitation</button>
    {!token && <p role="alert">Invitation token is missing from this link.</p>}
  </section>
}
