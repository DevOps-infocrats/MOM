import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { workspaceApi, type Workspace } from './workspaceService'
import './WorkspaceMembersPage.css'

export function WorkspaceMembersPage({ workspace }: { workspace: Workspace }) {
  const client = useQueryClient()
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<'ADMIN'|'MEMBER'>('MEMBER')
  const [inviteLink, setInviteLink] = useState('')
  const manager = workspace.role === 'OWNER' || workspace.role === 'ADMIN'
  const members = useQuery({ queryKey: ['workspace-members', workspace.id], queryFn: () => workspaceApi.members(workspace.id) })
  const invitations = useQuery({ queryKey: ['workspace-invitations', workspace.id], queryFn: () => workspaceApi.invitations(workspace.id), enabled: manager })
  const refresh = () => Promise.all([
    client.invalidateQueries({ queryKey: ['workspace-members', workspace.id] }),
    client.invalidateQueries({ queryKey: ['workspace-invitations', workspace.id] }),
  ])
  const createInvite = useMutation({
    mutationFn: () => workspaceApi.invite(workspace.id, email.trim(), role),
    onSuccess: invitation => {
      setEmail('')
      setInviteLink(`${window.location.origin}/workspace/accept-invitation?token=${encodeURIComponent(invitation.token || '')}`)
      void refresh()
      toast.success('Invitation link created. Share it with the invited person.')
    },
    onError: () => toast.error('Could not create the invitation. Check the email and your workspace role.'),
  })
  const revokeInvite = useMutation({ mutationFn: (id: string) => workspaceApi.revokeInvitation(workspace.id, id), onSuccess: () => { void refresh(); toast.success('Invitation revoked.') }, onError: () => toast.error('Could not revoke this invitation.') })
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
        <button className="home-primary" disabled={!email.trim() || createInvite.isPending}>Create invitation link</button>
      </form>
      {inviteLink && <div className="home-row invite-link-row"><label>Share this one-time link<input aria-label="Invitation link" readOnly value={inviteLink} onFocus={event => event.currentTarget.select()} /></label><button onClick={() => navigator.clipboard.writeText(inviteLink).then(() => toast.success('Invitation link copied.')).catch(() => toast.error('Clipboard access is unavailable.'))}>Copy link</button></div>}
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
      <h2>Pending invitations</h2>
      {invitations.data?.map(invitation => <article className="home-row" key={invitation.id}>
        <div><b>{invitation.email}</b><p>{invitation.role} · expires {new Date(invitation.expires_at).toLocaleString()}</p></div>
        <button disabled={revokeInvite.isPending} onClick={() => revokeInvite.mutate(invitation.id)}>Revoke</button>
      </article>)}
      {!invitations.isLoading && !invitations.data?.length && <p className="home-muted">No pending invitations.</p>}
    </section>}
  </div>
}

export function AcceptWorkspaceInvitationPage() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const client = useQueryClient()
  const token = params.get('token') || ''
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
    onError: () => toast.error('This invitation is invalid, expired, already used, or belongs to another email address.'),
  })
  return <section className="home-panel workspace-accept-invite">
    <h1>Join workspace</h1>
    <p className="home-muted">Sign in with the email address that received this invitation, then accept to join.</p>
    <button className="home-primary" disabled={!token || accept.isPending} onClick={() => accept.mutate()}>Accept invitation</button>
    {!token && <p role="alert">Invitation token is missing from this link.</p>}
  </section>
}
