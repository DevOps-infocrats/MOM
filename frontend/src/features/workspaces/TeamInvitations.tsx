import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { invitationDeliveryMessage, invitationDeliveryStatus, invitationStatus } from './invitationDelivery'
import { workspaceApi } from './workspaceService'
import './TeamInvitations.css'

export default function TeamInvitations({ workspaceId, teamId }: { workspaceId: string, teamId: string }) {
  const query = useQuery({
    queryKey: ['workspace-invitations', workspaceId, teamId],
    queryFn: () => workspaceApi.invitations(workspaceId, teamId),
    refetchInterval: 30_000,
  })
  return <section className="teams-panel team-invitations" aria-label="Team invitations">
    <div className="teams-panel-heading">
      <div><h3>Invitations</h3><p>Email delivery and membership acceptance are tracked separately.</p></div>
      <Link className="teams-button subtle" to="/workspace/members">Manage invitations</Link>
    </div>
    {query.isPending ? <p className="teams-state" role="status">Loading invitations.</p>
      : query.isError ? <p className="teams-state error" role="alert">Invitations could not be loaded. <button type="button" onClick={() => void query.refetch()}>Retry</button></p>
      : query.data.length === 0 ? <p className="teams-state">No invitations for this team yet.</p>
      : <ul className="team-invitations-list">{query.data.map(invite =>
        <li key={invite.id}>
          <div><strong>{invite.email}</strong><small>{invite.role === 'ADMIN' ? 'Admin' : 'Member'}</small></div>
          <div><small>Membership</small><span className="team-invitation-badge" data-status={invitationStatus(invite)}>{invitationStatus(invite)}</span></div>
          <div><small>Email</small><span title={invitationDeliveryMessage(invite)}>{invitationDeliveryStatus(invite)}</span></div>
        </li>
      )}</ul>}
  </section>
}
