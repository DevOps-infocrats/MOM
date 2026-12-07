import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { workspaceApi, type Workspace } from './workspaceService'
import { getApiError } from '../../core/api/http'
import { invitationDeliveryMessage, invitationDeliveryStatus, invitationStatus } from './invitationDelivery'
import './WorkspaceMembersPage.css'

export function WorkspaceMembersPage({ workspace }: { workspace: Workspace }) {
  const client = useQueryClient()
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<'ADMIN'|'MEMBER'>('MEMBER')
  const [delivery, setDelivery] = useState('')
  const [listFilter,setListFilter] = useState('all')
  const manager = workspace.role === 'OWNER' || workspace.role === 'ADMIN'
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

  return <div className="workspace-members-page">
    <h1>People</h1>
    <p className="home-muted">Manage access to <b>{workspace.name}</b>. Invitations expire after seven days and can only be accepted by the invited email address.</p>
    {manager && <section className="home-panel workspace-invite-panel">
      <h2>Invite people</h2>
      <form className="home-form" onSubmit={event => { event.preventDefault(); if (email.trim()) createInvite.mutate() }}>
        <input aria-label="Invite email" type="email" required placeholder="name@example.com" value={email} onChange={event => setEmail(event.target.value)} />
        <select aria-label="Invite role" value={role} onChange={event => setRole(event.target.value as 'ADMIN'|'MEMBER')}>
          {workspace.role === 'OWNER' && <option value="ADMIN">Admin</option>}
          <option value="MEMBER">Member</option>
        </select>
        <button className="home-primary" disabled={!email.trim() || createInvite.isPending}>Send invitation</button>
      </form>
      {delivery && <p role="status" className="home-muted">{delivery}</p>}
    </section>}
    <section className="home-panel">
      <h2>Workspace members</h2>
      {members.data?.map(member => <article className="home-row workspace-member-row" key={member.id}>
        <div><b>{member.full_name || member.email}</b><p>{member.email}</p></div>
        <span>{member.role}</span><span>{member.state}</span>
        {workspace.role === 'OWNER' && member.role !== 'OWNER' && <select aria-label={`Role for ${member.email}`} value={member.role} onChange={event => updateRole.mutate({ id: member.id, role: event.target.value as 'ADMIN'|'MEMBER' })}>
          <option value="MEMBER">Member</option><option value="ADMIN">Admin</option>
        </select>}
        {manager && member.role !== 'OWNER' && (workspace.role === 'OWNER' || member.role !== 'ADMIN') && <>
          <button disabled={updateMember.isPending} onClick={() => updateMember.mutate({ id: member.id, state: member.state === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE' })}>{member.state === 'ACTIVE' ? 'Suspend' : 'Reactivate'}</button>
          <button disabled={removeMember.isPending} onClick={() => removeMember.mutate(member.id)}>Remove</button>
        </>}
      </article>)}
      {!members.isLoading && !members.data?.length && <p className="home-muted">No members found.</p>}
    </section>
    {manager && <section className="home-panel">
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
