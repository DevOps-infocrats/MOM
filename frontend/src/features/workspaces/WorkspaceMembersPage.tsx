import { useRef, useState } from 'react'
import { ChevronDown, ChevronRight, ListFilter, Search } from 'lucide-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { workspaceApi, type Workspace } from './workspaceService'
import { getApiError } from '../../core/api/http'
import { invitationDeliveryMessage, invitationDeliveryStatus, invitationStatus } from './invitationDelivery'
import { WorkspaceMemberTable } from './WorkspaceMemberTable'
import './WorkspaceMembersPage.css'

const roleLabels = { OWNER: 'Owner', ADMIN: 'Admin', MEMBER: 'Member' }

export function WorkspaceMembersPage({ workspace }: { workspace: Workspace }) {
  const client = useQueryClient()
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<'ADMIN'|'MEMBER'>('MEMBER')
  const [delivery, setDelivery] = useState('')
  const [listFilter,setListFilter] = useState('all')
  const [memberSearch, setMemberSearch] = useState('')
  const [designation, setDesignation] = useState('')
  const [inviteOpen, setInviteOpen] = useState(false)
  const actionsRef = useRef<HTMLDetailsElement>(null)
  const historyRef = useRef<HTMLElement>(null)

  const manager = workspace.effective_permissions?.manage_members ?? ((workspace.role === 'OWNER' || workspace.portal_admin) || workspace.role === 'ADMIN')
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
  const allMembers = members.data || []
  const designations = [...new Set(allMembers.map(member => member.job_title?.trim()).filter(Boolean))].sort((a, b) => (a || '').localeCompare(b || ''))
  const designationFilter = designations.includes(designation) ? designation : ''
  const query = memberSearch.trim().toLowerCase()
  const filtered = allMembers.filter(member => (!designationFilter || member.job_title?.trim() === designationFilter) && (
    !query || [member.directory_name, member.contact_email, member.full_name, member.email, member.employee_id, manager ? member.phone_number : '', member.job_title, member.custom_role_name, roleLabels[member.role], member.manager_name, member.manager_agent_name].some(value => value?.toLowerCase().includes(query))
  ))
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
          {(workspace.role === 'OWNER' || workspace.portal_admin) && <option value="ADMIN">Admin</option>}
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
        <label className="member-directory-field"><Search size={17} aria-hidden="true"/><input aria-label="Search members" placeholder="Search members..." value={memberSearch} onChange={event => { setMemberSearch(event.target.value) }}/></label>
        <div className="member-directory-filters">
          <label className="member-directory-field"><ListFilter size={17} aria-hidden="true"/><select aria-label="Filter by designation" value={designationFilter} onChange={event => { setDesignation(event.target.value) }}><option value="">All Designations</option>{designations.map(name => <option key={name} value={name}>{name}</option>)}</select></label>
          {manager && <details ref={actionsRef} className="member-directory-actions" onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false }} onKeyDown={event => { if (event.key === 'Escape' && event.currentTarget.open) { event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus() } }}>
            <summary>Actions <ChevronDown size={15} aria-hidden="true"/></summary>
            <div><button type="button" onClick={() => { if (actionsRef.current) actionsRef.current.open = false; setInviteOpen(true) }}>Invite people</button><button type="button" onClick={() => { if (actionsRef.current) actionsRef.current.open = false; historyRef.current?.scrollIntoView?.({block:'start'}); historyRef.current?.focus({preventScroll:true}) }}>Invitation history</button></div>
          </details>}
        </div>
      </div>
      <WorkspaceMemberTable workspace={workspace} members={filtered} allMembers={allMembers} manager={manager}
        filterKey={JSON.stringify([query, designationFilter])} empty={
          members.isError ? <span role="alert">Could not load members. <button type="button" onClick={() => void members.refetch()}>Retry</button></span>
            : members.isLoading ? <span role="status">Loading members.</span>
            : query || designationFilter ? <>No members match these filters. <button type="button" onClick={() => { setDesignation(''); setMemberSearch('') }}>Clear filters</button></>
            : 'No members found.'
        }/>
    </section>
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
