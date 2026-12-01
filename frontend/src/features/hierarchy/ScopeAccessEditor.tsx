import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { workspaceApi } from '../workspaces/workspaceService'
import { hierarchyApi, type ScopeVisibility } from './hierarchyService'

export default function ScopeAccessEditor({ kind, id, name, visibility, workspaceId, onClose }: { kind: 'folders'|'lists'; id: string; name: string; visibility: ScopeVisibility; workspaceId: string; onClose: () => void }) {
  const client = useQueryClient()
  const members = useQuery({ queryKey: ['workspace-members', workspaceId], queryFn: () => workspaceApi.members(workspaceId) })
  const grants = useQuery({ queryKey: ['scope-access', kind, id], queryFn: () => hierarchyApi.scopeAccess(kind, id) })
  const [nextVisibility, setNextVisibility] = useState<ScopeVisibility>(visibility ?? null)
  const [memberId, setMemberId] = useState('')
  const [role, setRole] = useState<'VIEWER'|'EDITOR'>('VIEWER')
  const refresh = () => { void client.invalidateQueries({ queryKey: [kind] }); void client.invalidateQueries({ queryKey: ['scope-access', kind, id] }); void client.invalidateQueries({ queryKey: ['hierarchy-tasks'] }); void client.invalidateQueries({ queryKey: ['home-tasks'] }) }
  const save = useMutation({ mutationFn: () => hierarchyApi.updateScopeVisibility(kind, id, nextVisibility), onSuccess: () => { refresh(); toast.success('Access settings saved.') }, onError: () => toast.error('Could not save access settings.') })
  const grant = useMutation({ mutationFn: () => hierarchyApi.grantScopeAccess(kind, id, memberId, role), onSuccess: () => { setMemberId(''); refresh(); toast.success('Access granted.') }, onError: () => toast.error('Could not grant access.') })
  const revoke = useMutation({ mutationFn: (userId: string) => hierarchyApi.revokeScopeAccess(kind, id, userId), onSuccess: refresh, onError: () => toast.error('Could not remove access.') })
  return <section className="hierarchy-access-editor" aria-label={`Access settings for ${name}`}>
    <div className="hierarchy-node-title"><b>{kind === 'folders' ? 'Folder' : 'List'} access · {name}</b><button onClick={onClose}>Close</button></div>
    <p>Inherit uses the parent access. Private access adds a restriction; private parent restrictions still apply to this item.</p>
    <div className="hierarchy-access-controls"><label>Visibility <select aria-label={`Visibility for ${name}`} value={nextVisibility ?? 'INHERIT'} onChange={event => setNextVisibility(event.target.value === 'INHERIT' ? null : event.target.value as ScopeVisibility)}><option value="INHERIT">Inherit from parent</option><option value="WORKSPACE">Workspace members</option><option value="PRIVATE">Private · granted members</option></select></label><button disabled={save.isPending || nextVisibility === (visibility ?? null)} onClick={() => save.mutate()}>Save visibility</button></div>
    <div className="hierarchy-access-controls"><select aria-label={`Member for ${name}`} value={memberId} onChange={event => setMemberId(event.target.value)}><option value="">Select workspace member</option>{members.data?.filter(member => member.state === 'ACTIVE').map(member => <option key={member.user_id} value={member.user_id}>{member.full_name || member.email}</option>)}</select><select aria-label={`Access role for ${name}`} value={role} onChange={event => setRole(event.target.value as typeof role)}><option value="VIEWER">Viewer</option><option value="EDITOR">Editor</option></select><button disabled={!memberId || grant.isPending} onClick={() => grant.mutate()}>Grant access</button></div>
    {grants.data?.map(item => <div className="hierarchy-access-grant" key={item.user_id}><span>{item.email} · {item.role.toLowerCase()}</span><button disabled={revoke.isPending} onClick={() => revoke.mutate(item.user_id)}>Remove access</button></div>)}
  </section>
}
