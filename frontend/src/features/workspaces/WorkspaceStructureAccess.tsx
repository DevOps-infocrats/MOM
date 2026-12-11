import { useState } from 'react'
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { GitBranch, Plus, Save, ShieldCheck, Users, X } from 'lucide-react'
import { toast } from 'sonner'
import { workspaceApi, type Workspace, type WorkspaceMember, type WorkspacePermissionKey, type WorkspaceRole, type WorkspaceTeam } from './workspaceService'
import { features, sidebar, surfaceDefault } from './featureAccess'
import './WorkspaceStructureAccess.css'

const permissionLabels = {
  ...features,
  ...Object.fromEntries(Object.entries(sidebar).map(([key,label])=>['show_'+key,'Show '+label])),
  manage_teams: 'Create and manage teams', manage_members: 'Add and manage members',
  manage_roles: 'Manage roles and access', manage_tasks: 'Manage workspace tasks',
  manage_projects: 'Manage all Spaces and project settings', manage_project_access: 'Manage project members and access',
  approve_reviews: 'Approve task reviews', view_analytics: 'View team analytics',
  view_delivery_insights: 'View Performance Insights', manage_delivery_insights: 'Manage Performance Insights (requires View)',
  manage_workspace: 'Edit workspace settings',
  manage_chat: 'Create and manage workspace channels', comment_tasks: 'Post in task conversations',
} as Record<WorkspacePermissionKey,string>
const permissionKeys = Object.keys(permissionLabels) as WorkspacePermissionKey[]
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase()
type Draft = { name: string; description: string; parent: string | null; permissions: Partial<Record<WorkspacePermissionKey, boolean>> }
const blankDraft = (): Draft => ({ name: '', description: '', parent: null, permissions: {} })

export default function WorkspaceStructureAccess({ workspace, teams, members, canManage, canManageMemberAccess = canManage }: { workspace: Workspace; teams: WorkspaceTeam[]; members: WorkspaceMember[]; canManage: boolean; canManageMemberAccess?: boolean }) {
  const client = useQueryClient()
  const [tab, setTab] = useState<'structure' | 'access'>('structure')
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState<Draft>(blankDraft)
  const [expandedUser, setExpandedUser] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const rolesQuery = useQuery({ queryKey: ['workspace-roles', workspace.id], queryFn: () => workspaceApi.roles(workspace.id) })
  const rosters = useQueries({ queries: teams.map(team => ({ queryKey: ['workspace-team-members', workspace.id, team.id], queryFn: () => workspaceApi.teamMembers(workspace.id, team.id) })) })
  const roles = rolesQuery.data || []
  const rolePermission = (roleId: string | null, key: WorkspacePermissionKey) => {
    const byId = new Map(roles.map(role => [role.id, role]))
    const chain: WorkspaceRole[] = [], seen = new Set<string>()
    let role = roleId ? byId.get(roleId) : undefined
    while (role && !seen.has(role.id)) { seen.add(role.id); chain.push(role); role = role.parent ? byId.get(role.parent) : undefined }
    let allowed = surfaceDefault(key,chain[0]?.preset)
    for (const item of chain.reverse()) if (item.permissions[key] !== undefined) allowed = item.permissions[key] === true
    return allowed
  }
  const canEditMember = (member: WorkspaceMember) => canManageMemberAccess && member.role !== 'OWNER' && (member.role !== 'ADMIN' || (workspace.role === 'OWNER' || workspace.portal_admin))
  const hasPreset = (member: WorkspaceMember) => member.role === 'MEMBER' && Boolean(roles.find(role => role.id === member.custom_role_id)?.preset)
  const memberPermission = (member: WorkspaceMember, key: WorkspacePermissionKey) => {
    if (member.role === 'OWNER') return true
    if (hasPreset(member)) return rolePermission(member.custom_role_id || null, key)
    return member.permission_overrides?.[key] ?? ((member.role === 'ADMIN' && key !== 'manage_workspace') || rolePermission(member.custom_role_id || null, key))
  }
  const validParent = (candidate: WorkspaceRole) => { if(candidate.preset)return false; let cursor: WorkspaceRole | undefined = candidate; const seen = new Set<string>(); while (cursor && !seen.has(cursor.id)) { if (cursor.id === editing) return false; seen.add(cursor.id); cursor = roles.find(role => role.id === cursor?.parent) } return true }
  const people = members.filter(member => member.state === 'ACTIVE')
  const teamIds = new Set(teams.map(team => team.id))
  const parents = new Map(teams.map(team => [team.id, team.parent_id]))
  const teamsByParent = new Map<string | null, WorkspaceTeam[]>()
  for (const team of teams) {
    const seen = new Set([team.id]); let cursor = team.parent_id; let hasCycle = false
    while (cursor) { if (seen.has(cursor)) { hasCycle = true; break }; seen.add(cursor); cursor = parents.get(cursor) || null }
    const parent = !hasCycle && team.parent_id && teamIds.has(team.parent_id) ? team.parent_id : null
    teamsByParent.set(parent, [...(teamsByParent.get(parent) || []), team])
  }
  const refresh = () => Promise.all([client.invalidateQueries({ queryKey: ['workspaces'] }), client.invalidateQueries({ queryKey: ['workspace-roles', workspace.id] }), client.invalidateQueries({ queryKey: ['workspace-members', workspace.id] })])
  const saveRole = useMutation({
    mutationFn: () => editing && editing !== 'new' ? workspaceApi.updateRole(workspace.id, editing, draft) : workspaceApi.createRole(workspace.id, draft),
    onSuccess: async () => { await refresh(); setEditing(null); setDraft(blankDraft()); toast.success('Role saved') },
    onError: () => toast.error('Could not save the role. Check its name, parent, and permissions.'),
  })
  const deleteRole = useMutation({ mutationFn: (id: string) => workspaceApi.deleteRole(workspace.id, id), onSuccess: async () => { await refresh(); toast.success('Role deleted') }, onError: () => toast.error('Reassign members and child roles before deleting this role.') })
  const updateMember = useMutation({
    mutationFn: ({ id, changes }: { id: string; changes: { custom_role_id?: string | null; permission_overrides?: Partial<Record<WorkspacePermissionKey, boolean>> } }) => workspaceApi.updateMemberAccess(workspace.id, id, changes),
    onSuccess: () => refresh(), onError: () => toast.error('Could not update member access.'),
  })
  const openEditor = (role?: WorkspaceRole) => {
    if (role) { setEditing(role.id); setDraft({ name: role.name, description: role.description, parent: role.parent, permissions: { ...role.permissions } }) }
    else { setEditing('new'); setDraft(blankDraft()) }
  }
  const toggleOverride = (member: WorkspaceMember, key: WorkspacePermissionKey, value: string) => {
    const overrides = { ...(member.permission_overrides || {}) }
    if (value === 'inherit') delete overrides[key]
    else overrides[key] = value === 'allow'
    updateMember.mutate({ id: member.id, changes: { permission_overrides: overrides } })
  }
  const visiblePeople = people.filter(person => `${person.full_name} ${person.email} ${person.department || ''}`.toLowerCase().includes(search.toLowerCase()))

  const renderTeamBranch = (team: WorkspaceTeam) => {
    const roster = rosters[teams.indexOf(team)]
    const teamPeople = (roster?.data || []).map(person => people.find(member => member.user_id === person.user_id)).filter((member): member is WorkspaceMember => Boolean(member))
    const children = teamsByParent.get(team.id) || []
    return <div className="ws-team-branch" key={team.id}>
      <article className="ws-team-node"><header><i>{initials(team.name).slice(0, 1)}</i><span><small>{team.parent_name ? `SUBTEAM OF ${team.parent_name}` : 'TOP-LEVEL TEAM'}</small><b>{team.name}</b><em>{teamPeople.length} members</em></span></header>
        <div className="ws-team-members">{teamPeople.map(person => <button key={person.id} onClick={() => { setTab('access'); setExpandedUser(person.id) }}><i>{initials(person.full_name || person.email)}</i><span><b>{person.full_name || person.email}</b><small>{person.job_title || person.department || person.custom_role_name || person.role}</small></span></button>)}
          {!teamPeople.length && <div className="ws-team-empty"><Users size={16} />{roster?.isLoading ? 'Loading team members.' : roster?.isError ? 'Could not load team members.' : 'No members added to this team yet.'}</div>}
        </div>
      </article>
      {!!children.length && <div className="ws-team-children" role="group" aria-label={`Subteams of ${team.name}`}>{children.map(renderTeamBranch)}</div>}
    </div>
  }

  return <section className="ws-access-page">
    <header className="ws-access-header">
      <div><div className="ws-access-kicker"><ShieldCheck size={14} /> WORKSPACE STRUCTURE & ACCESS</div><h2>Organization and roles</h2><p>Arrange people under teams and define access for roles or individual members.</p></div>
      <nav className="ws-access-tabs"><button className={tab === 'structure' ? 'active' : ''} onClick={() => setTab('structure')}><GitBranch size={15} /> Structure</button><button className={tab === 'access' ? 'active' : ''} onClick={() => setTab('access')}><ShieldCheck size={15} /> Roles & permissions</button></nav>
    </header>
    {tab === 'structure' ? <div className="ws-structure">
      <article className="ws-workspace-node"><i>{initials(workspace.name) || 'W'}</i><span><small>WORKSPACE</small><b>{workspace.name}</b><em>{people.length} active members · {teams.length} teams</em></span></article>
      <div className="ws-team-grid">{(teamsByParent.get(null) || []).map(renderTeamBranch)}{!teams.length && <div className="ws-structure-empty">No teams yet. Create a team to organize workspace members.</div>}</div>
      <article className="ws-unassigned-node"><header><div><small>WORKSPACE DIRECTORY</small><h3>All active members</h3></div><span>{people.length} people</span></header><div className="ws-person-grid">{people.map(person => <button key={person.id} onClick={() => { setTab('access'); setExpandedUser(person.id) }}><i>{initials(person.full_name || person.email)}</i><span><b>{person.full_name || person.email}</b><small>{person.job_title || person.department || person.email}</small></span><em>{person.custom_role_name || person.role}</em></button>)}</div></article>
      <p className="ws-access-note">Reporting managers are configured in Org Chart. Team membership and workspace permissions are managed separately.</p>
    </div> : <div className="ws-permissions-layout">
      <section className="ws-role-panel"><header><div><h3>Workspace roles</h3><p>Assign a built-in preset below or create a custom role with its own permissions.</p></div>{canManage && <button className="teams-button primary" onClick={() => openEditor()}><Plus size={15} /> Create role</button>}</header>
        {rolesQuery.isLoading && <p className="ws-access-muted">Loading roles…</p>}
        {roles.map(role => <article className="ws-role-card" key={role.id}><div className="ws-role-card-top"><i><ShieldCheck size={17} /></i><span><b>{role.name}</b><small>{role.preset ? (role.assignable === false ? 'Built-in preset · Not available yet' : 'Built-in preset') : role.parent_name ? `Inherits from ${role.parent_name}` : 'No parent role'}</small></span>{canManage && !role.preset && <div><button onClick={() => openEditor(role)}>Edit</button><button className="danger" disabled={deleteRole.isPending} onClick={() => { if (window.confirm(`Delete role “${role.name}”?`)) deleteRole.mutate(role.id) }}>Delete</button></div>}</div><p>{role.description || 'No description'}</p><div className="ws-role-permission-chips">{permissionKeys.filter(key => rolePermission(role.id, key)).map(key => <span key={key}>{permissionLabels[key]}</span>)}{!permissionKeys.some(key => rolePermission(role.id, key)) && <small>No permissions granted</small>}</div></article>)}
        {!rolesQuery.isLoading && !roles.length && <div className="ws-access-empty">No custom roles yet. Create roles such as Team Lead, Reviewer, or Project Manager.</div>}
        {editing && <form className="ws-role-editor" onSubmit={event => { event.preventDefault(); saveRole.mutate() }}><header><div><h3>{editing === 'new' ? 'Create workspace role' : 'Edit workspace role'}</h3><p>Choose an optional parent, then select the permissions this role grants.</p></div><button type="button" aria-label="Close role editor" onClick={() => setEditing(null)}><X size={16} /></button></header>
          <label>Role name<input required maxLength={80} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} placeholder="e.g. Project Lead" /></label><label>Description<input maxLength={240} value={draft.description} onChange={event => setDraft({ ...draft, description: event.target.value })} placeholder="What this role is responsible for" /></label>
          <label>Inherits permissions from<select value={draft.parent || ''} onChange={event => setDraft({ ...draft, parent: event.target.value || null })}><option value="">No parent role</option>{roles.filter(validParent).map(role => <option key={role.id} value={role.id}>{role.name}</option>)}</select></label>
          <div className="ws-permission-checks"><b>Permission matrix <small>Inherit follows the parent role or workspace default. Allow and Deny override it.</small></b>{permissionKeys.map(key => { const inherited = rolePermission(draft.parent, key); const value = draft.permissions[key]; return <label key={key}><span>{permissionLabels[key]}</span><select value={value === undefined ? 'inherit' : value ? 'allow' : 'deny'} onChange={event => { const permissions = { ...draft.permissions }; if (event.target.value === 'inherit') delete permissions[key]; else permissions[key] = event.target.value === 'allow'; setDraft({ ...draft, permissions }) }}><option value="inherit">Inherit ({inherited ? 'allowed' : 'denied'})</option><option value="allow">Allow</option><option value="deny">Deny</option></select></label> })}</div>
          <footer><button type="button" className="teams-button subtle" onClick={() => setEditing(null)}>Cancel</button><button className="teams-button primary" disabled={saveRole.isPending || !draft.name.trim()}><Save size={14} />{saveRole.isPending ? 'Saving…' : 'Save role'}</button></footer>
        </form>}
      </section>
      <section className="ws-member-access-panel"><header><div><h3>Assign roles and user access</h3><p>Select a reusable role or configure an individual permission override.</p></div><input aria-label="Search workspace members" placeholder="Find a person" value={search} onChange={event => setSearch(event.target.value)} /></header>
        <div className="ws-access-matrix-head"><span>Person</span><span>Role</span><span>Individual access</span></div>
        {visiblePeople.map(member => <article className="ws-member-access-row" key={member.id}><div className="ws-member-summary"><i>{initials(member.full_name || member.email)}</i><span><b>{member.full_name || member.email}</b><small>{member.email}</small></span></div><div className="ws-member-role"><b>{member.role}</b>{member.role === 'MEMBER' && canEditMember(member) ? <select aria-label={`Custom role for ${member.full_name || member.email}`} value={member.custom_role_id || ''} disabled={updateMember.isPending} onChange={event => updateMember.mutate({ id: member.id, changes: { custom_role_id: event.target.value || null } })}><option value="">No custom role</option>{roles.map(role => <option key={role.id} value={role.id} disabled={role.assignable === false}>{role.name}{role.assignable === false ? ' (not available yet)' : ''}</option>)}</select> : <small>{member.custom_role_name || 'Built-in access'}</small>}</div><button className="ws-override-toggle" onClick={() => setExpandedUser(expandedUser === member.id ? null : member.id)}>{expandedUser === member.id ? 'Hide access' : canEditMember(member) ? 'Edit overrides' : 'View access'}</button>
          {expandedUser === member.id && <div className="ws-user-overrides"><p>{hasPreset(member) ? 'This operational preset has fixed permissions.' : "Overrides take priority for this person. Inherit uses the selected role's permission."}</p>{permissionKeys.map(key => <label key={key}><span>{permissionLabels[key]} <small>· {memberPermission(member, key) ? 'Allowed' : 'Denied'}</small></span><select aria-label={`${permissionLabels[key]} override for ${member.full_name || member.email}`} disabled={hasPreset(member) || !canEditMember(member) || updateMember.isPending} value={hasPreset(member) ? "inherit" : member.permission_overrides?.[key] === true ? 'allow' : member.permission_overrides?.[key] === false ? 'deny' : 'inherit'} onChange={event => toggleOverride(member, key, event.target.value)}><option value="inherit">Inherit</option><option value="allow">Allow</option><option value="deny">Deny</option></select></label>)}</div>}
        </article>)}
        {!visiblePeople.length && <div className="ws-access-empty">No workspace members match your search.</div>}
      </section>
    </div>}
  </section>
}
