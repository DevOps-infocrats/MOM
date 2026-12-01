import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { workspaceApi } from '../workspaces/workspaceService'
import { hierarchyApi, type Space } from './hierarchyService'

export default function SpaceAccessEditor({ space, workspaceId, onClose }: { space: Space; workspaceId: string; onClose: () => void }) {
  const client = useQueryClient()
  const members = useQuery({ queryKey: ['workspace-members', workspaceId], queryFn: () => workspaceApi.members(workspaceId) })
  const grants = useQuery({ queryKey: ['space-access', space.id], queryFn: () => hierarchyApi.spaceAccess(space.id) })
  const [visibility, setVisibility] = useState<'WORKSPACE'|'PRIVATE'>(space.visibility || 'WORKSPACE')
  const [memberId, setMemberId] = useState('')
  const [role, setRole] = useState<'VIEWER'|'EDITOR'>('VIEWER')
  useEffect(() => setVisibility(space.visibility || 'WORKSPACE'), [space.visibility])
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ['spaces'] })
    void client.invalidateQueries({ queryKey: ['space-access', space.id] })
    void client.invalidateQueries({ queryKey: ['hierarchy-tasks'] })
    void client.invalidateQueries({ queryKey: ['home-tasks'] })
  }
  const saveVisibility = useMutation({ mutationFn: () => hierarchyApi.updateSpaceVisibility(space.id, visibility), onSuccess: () => { refresh(); toast.success('Space visibility saved.') }, onError: () => toast.error('Could not change Space visibility.') })
  const grant = useMutation({ mutationFn: () => hierarchyApi.grantSpaceAccess(space.id, memberId, role), onSuccess: () => { setMemberId(''); refresh(); toast.success('Space access saved.') }, onError: () => toast.error('Could not grant Space access.') })
  const revoke = useMutation({ mutationFn: (userId: string) => hierarchyApi.revokeSpaceAccess(space.id, userId), onSuccess: () => { refresh(); toast.success('Space access removed.') }, onError: () => toast.error('Could not remove Space access.') })
  return <section className="hierarchy-access-editor" aria-label={`Access settings for ${space.name}`}>
    <div className="hierarchy-node-title"><b>Space access</b><button onClick={onClose}>Close</button></div>
    <p>Folders, Lists, Groups, and tasks inherit access from this Space. Workspace owners and admins always have access.</p>
    <div className="hierarchy-access-controls"><label>Visibility <select aria-label={`Visibility for ${space.name}`} value={visibility} onChange={event => setVisibility(event.target.value as typeof visibility)}><option value="WORKSPACE">Everyone in workspace</option><option value="PRIVATE">Private · granted members only</option></select></label><button disabled={saveVisibility.isPending || visibility === (space.visibility || 'WORKSPACE')} onClick={() => saveVisibility.mutate()}>Save visibility</button></div>
    <div className="hierarchy-access-controls"><select aria-label={`Member for ${space.name}`} value={memberId} onChange={event => setMemberId(event.target.value)}><option value="">Select workspace member</option>{members.data?.filter(member => member.state === 'ACTIVE').map(member => <option key={member.user_id} value={member.user_id}>{member.full_name || member.email}</option>)}</select><select aria-label={`Access role for ${space.name}`} value={role} onChange={event => setRole(event.target.value as typeof role)}><option value="VIEWER">Viewer</option><option value="EDITOR">Editor</option></select><button disabled={!memberId || grant.isPending} onClick={() => grant.mutate()}>Grant access</button></div>
    {grants.isLoading && <p>Loading grants…</p>}
    {grants.isError && <p>Could not load grants.</p>}
    {grants.data?.map(item => <div className="hierarchy-access-grant" key={item.user_id}><span>{item.email} · {item.role.toLowerCase()}</span><button aria-label={`Remove access for ${item.email}`} disabled={revoke.isPending} onClick={() => revoke.mutate(item.user_id)}>Remove access</button></div>)}
  </section>
}
