import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Check, ChevronRight, LockKeyhole, Plus, Save, Search, ShieldCheck, Trash2 } from 'lucide-react'
import { getApiError } from '../../core/api/http'
import { workspaceApi, type Workspace, type WorkspacePermissionKey, type WorkspaceRole } from './workspaceService'
import { features, sidebar, surfaceDefault, type SurfacePermission } from './featureAccess'
import './RoleMaster.css'

type Permission = [WorkspacePermissionKey, string, string]
const groups: {title:string; entries:Permission[]}[] = [
  {title:'Workspace & people', entries:[
    ['manage_workspace','Workspace settings','Edit shared workspace settings and working calendar.'],
    ['manage_teams','Teams','Create teams and manage their membership.'],
    ['manage_members','Members','Manage workspace memberships and invitations.'],
    ['manage_roles','Roles and access','Define workspace roles and member access.'],
  ]},
  {title:'Projects, tasks & reviews', entries:[
    ['manage_projects','Projects and spaces','Manage workspace projects and spaces.'],
    ['manage_project_access','Project access','Manage project membership and access.'],
    ['manage_tasks','Tasks','Manage workspace tasks and task configuration.'],
    ['approve_reviews','Reviews','Approve task reviews where permitted.'],
    ['comment_tasks','Task discussions','Post messages in accessible task conversations.'],
  ]},
  {title:'Performance Insights', entries:[
    ['view_delivery_insights','View Performance Insights','Read workspace delivery scores and their explanations.'],
    ['manage_delivery_insights','Manage Performance Insights','Manage scoring commitments and reviews. Also requires View Performance Insights.'],
  ]},
  {title:'Reporting & communication', entries:[
    ['view_analytics','Analytics','View team reporting and analytics.'],
    ['manage_chat','Chat channels','Manage shared channels, not private direct messages.'],
  ]},
]
groups.push(
  {title:'Feature access',entries:(Object.entries(features) as [SurfacePermission,string][]).map(([key,label])=>
    [key, label+' access', key==='use_reporting'?'Open the reporting dashboard. Existing analytics and task visibility rules still apply.':'Use this feature, subject to existing workspace, project, and task access rules.'])},
  {title:'Sidebar visibility',entries:Object.entries(sidebar).map(([key,label])=>
    [('show_'+key) as SurfacePermission, 'Show '+label, ''])},
)
const permissionKeys=groups.flatMap(group=>group.entries.map(([key])=>key))
type Draft=Pick<WorkspaceRole,'name'|'description'|'parent'|'permissions'>
const blank=():Draft=>({name:'',description:'',parent:null,permissions:{}})
const draftFrom=(role:WorkspaceRole):Draft=>({name:role.name,description:role.description,parent:role.parent,permissions:{...role.permissions}})

function permitted(key:WorkspacePermissionKey, parent:string|null, roles:WorkspaceRole[], seen=new Set<string>()):boolean{
  if(!parent||seen.has(parent))return surfaceDefault(key)
  const role=roles.find(row=>row.id===parent)
  if(!role)return surfaceDefault(key)
  if(role.permissions[key]!==undefined)return role.permissions[key]===true
  seen.add(parent)
  return permitted(key,role.parent,roles,seen)
}

export default function RoleMaster({workspace}:{workspace:Workspace}){
  return <RoleMasterView key={workspace.id} workspace={workspace}/>
}

function RoleMasterView({workspace}:{workspace:Workspace}){
  const client=useQueryClient()
  const [selected,setSelected]=useState('')
  const [roleSearch,setRoleSearch]=useState('')
  const [privilegeSearch,setPrivilegeSearch]=useState('')
  const [module,setModule]=useState('')
  const permissionScroller=useRef<HTMLDivElement>(null)
  useEffect(()=>{if(permissionScroller.current)permissionScroller.current.scrollTop=0},[module, selected])
  const [copyFrom,setCopyFrom]=useState('')
  const [nextRole,setNextRole]=useState('')
  const [confirmBack,setConfirmBack]=useState(false)
  const [draft,setDraft]=useState<Draft|null>(null)
  const [confirmDelete,setConfirmDelete]=useState(false)
  const [notice,setNotice]=useState('')
  const [error,setError]=useState('')
  const query=useQuery({queryKey:['workspace-roles',workspace.id],queryFn:()=>workspaceApi.roles(workspace.id)})
  const roles=query.data??[]
  const chosen=roles.find(role=>role.id===selected)
  const isNew=selected==='new'
  const current=draft??(chosen?draftFrom(chosen):blank())
  const canManage=workspace.effective_permissions?.manage_roles??(workspace.role==='OWNER'||workspace.role==='ADMIN')
  const editable=canManage
  const preset=chosen?.preset
  const canEditRoleDetails=editable&&!preset
  const isSurfaceKey=(key:WorkspacePermissionKey)=>key in features||key.startsWith('show_')
  const insightsKey=(key:WorkspacePermissionKey)=>key==='view_delivery_insights'||key==='manage_delivery_insights'
  const editPresetInsights=workspace.role==='OWNER'&&preset!=='DEVELOPER'
  const canEditPermission=(key:WorkspacePermissionKey)=>editable&&(!preset||
    (isSurfaceKey(key)&&surfaceDefault(key,preset))||(insightsKey(key)&&editPresetInsights))
  const refresh=()=>Promise.all([
    client.invalidateQueries({queryKey:['workspace-roles',workspace.id]}),
    client.invalidateQueries({queryKey:['workspace-members',workspace.id]}),
    client.invalidateQueries({queryKey:['workspaces']}),
  ])
  const save=useMutation({
    mutationFn:()=>chosen?workspaceApi.updateRole(workspace.id,chosen.id,preset?
      {permissions:Object.fromEntries(Object.entries(current.permissions).filter(([key,value])=>(isSurfaceKey(key as WorkspacePermissionKey)&&(value===false||canEditPermission(key as WorkspacePermissionKey)))||(insightsKey(key as WorkspacePermissionKey)&&editPresetInsights)))}:
      current):workspaceApi.createRole(workspace.id,current),
    onSuccess:async role=>{
      await refresh()
      client.setQueryData<WorkspaceRole[]>(['workspace-roles',workspace.id], rows => {
        const next=rows??[]
        return next.some(item=>item.id===role.id)?next.map(item=>item.id===role.id?role:item):[...next,role]
      })
      setSelected(role.id);setDraft(null);setError('');setNotice('Role saved.')
    },
    onError:cause=>{setNotice('');setError(getApiError(cause,'Could not save the role.'))},
  })
  const remove=useMutation({
    mutationFn:()=>workspaceApi.deleteRole(workspace.id,chosen!.id),
    onSuccess:async()=>{
      await refresh()
      setSelected('');setDraft(null);setConfirmDelete(false);setError('');setNotice('Role deleted.')
    },
    onError:cause=>{setConfirmDelete(false);setNotice('');setError(getApiError(cause,'Could not delete this role. Reassign its members and child roles first.'))},
  })
  const busy=save.isPending||remove.isPending
  const select=(id:string)=>{setSelected(id);setDraft(null);setConfirmDelete(false);setConfirmBack(false);setPrivilegeSearch('');setModule('');setCopyFrom('');setNextRole('');setError('');setNotice('')}
  const change=(update:Partial<Draft>)=>{setDraft({...current,...update});setError('');setNotice('')}
  const eligibleParent=(role:WorkspaceRole)=>{
    if(role.preset)return false
    let cursor:WorkspaceRole|undefined=role
    const seen=new Set<string>()
    while(cursor&&!seen.has(cursor.id)){
      if(cursor.id===chosen?.id)return false
      seen.add(cursor.id)
      cursor=roles.find(row=>row.id===cursor?.parent)
    }
    return !cursor
  }

  const effective=(key:WorkspacePermissionKey, role:Draft)=>role.permissions[key]??(chosen?.preset&&role===current?surfaceDefault(key,chosen.preset):permitted(key,role.parent,roles))
  const count=(role:Draft)=>permissionKeys.filter(key=>effective(key,role)).length
  const filteredRoles=roles.filter(role=>[role.name,role.description,role.parent_name,role.preset?'Built-in':'Custom role'].join(' ').toLowerCase().includes(roleSearch.trim().toLowerCase()))
  const visibleGroups=groups.map(group=>({...group,entries:group.entries.filter(([,label,hint])=>[group.title,label,hint].join(' ').toLowerCase().includes(privilegeSearch.trim().toLowerCase()))})).filter(group=>group.entries.length)
  const switchRole=(id:string)=>{if(draft){setNextRole(id);setConfirmBack(true)}else select(id)}
  const back=()=>switchRole('')
  const setModuleAccess=(keys:WorkspacePermissionKey[], value:boolean|undefined)=>{
    const permissions={...current.permissions}
    for(const key of keys.filter(canEditPermission)){if(value===undefined)delete permissions[key];else permissions[key]=value}
    if(preset&&keys.includes('view_delivery_insights')&&value!==true) delete permissions.manage_delivery_insights
    change({permissions})
  }
  const copyPermissions=()=>{
    const source=roles.find(role=>role.id===copyFrom)
    if(!source)return
    change({permissions:Object.fromEntries(permissionKeys.map(key=>[key,source.permissions[key]??(source.preset?surfaceDefault(key,source.preset):permitted(key,source.parent,roles))]))})
  }
  const setPermission=(key:WorkspacePermissionKey, value:boolean|undefined)=>{
    const permissions={...current.permissions}
    if(value===undefined)delete permissions[key]
    else permissions[key]=value
    if(preset&&key==='view_delivery_insights'&&value!==true) delete permissions.manage_delivery_insights
    if(preset&&key==='manage_delivery_insights'&&value===true) permissions.view_delivery_insights=true
    change({permissions})
  }
  const ready=editable&&!busy&&Boolean(current.name.trim())&&(isNew||Boolean(draft))
  const detail=Boolean(chosen||isNew)

  return <section className="role-master" aria-label="Role Master">
    {!detail&&<header className="role-master-heading"><div><span className="role-master-kicker"><ShieldCheck size={15} aria-hidden="true"/> WORKSPACE ACCESS</span><h2>Role Master</h2><p>Browse and manage the roles for {workspace.name}.</p></div>
      {canManage&&<button type="button" className="role-master-primary" disabled={busy||query.isPending||query.isError} onClick={()=>select('new')}><Plus size={17} aria-hidden="true"/> New Role</button>}
    </header>}
    {notice&&<p className="role-master-feedback" role="status">{notice}</p>}
    {error&&<p className="role-master-feedback error" role="alert">{error}</p>}
    {query.isPending?<p role="status">Loading workspace roles.</p>:query.isError?<p role="alert">Could not load roles. <button type="button" onClick={()=>void query.refetch()}>Retry</button></p>:detail?
      <form className="role-master-editor" aria-label="Role privileges" onSubmit={event=>{event.preventDefault();if(ready&&!confirmDelete&&!confirmBack)save.mutate()}}>
        <nav className="role-master-crumb" aria-label="Role navigation">
          <button type="button" disabled={busy} onClick={back}><ArrowLeft size={16} aria-hidden="true"/> Back to roles</button>
          <ChevronRight size={15} aria-hidden="true"/><span>{isNew?'New role':chosen?.name}</span>
        </nav>
        <div className="permission-matrix-toolbar">
          <label>Select role<select value={selected} disabled={busy} onChange={event=>switchRole(event.target.value)}>
            {isNew&&<option value="new">New role</option>}
            {roles.map(role=><option key={role.id} value={role.id}>{role.name}</option>)}
          </select></label>
          {canEditRoleDetails&&<><label>Copy permissions from<select value={copyFrom} disabled={busy} onChange={event=>setCopyFrom(event.target.value)}>
            <option value="">Choose source role</option>
            {roles.filter(role=>role.id!==selected).map(role=><option key={role.id} value={role.id}>{role.name}</option>)}
          </select></label><button type="button" disabled={!copyFrom||busy} onClick={copyPermissions}>Copy permissions</button></>}
        </div>
        <header className="role-master-detail-header">
          <div className="role-master-detail-title"><span className="role-master-icon">{chosen?.preset?<LockKeyhole size={17}/>:<ShieldCheck size={18}/>}</span><div>
            <h3>{isNew?'Create a role':chosen?.name}</h3><p>{preset?(editable?'You can edit sidebar visibility and allowed features. The built-in role scope stays fixed.':'Only workspace role managers can edit these settings.'):editable?'Manage what this role can use and which links appear in its sidebar.':'You can view, but not edit, role permissions.'}</p>
          </div></div>
          {chosen?.preset&&<span className="role-master-tag"><LockKeyhole size={14} aria-hidden="true"/> Built-in</span>}
          {chosen&&canEditRoleDetails&&!confirmDelete&&<button type="button" className="role-master-delete" onClick={()=>setConfirmDelete(true)} disabled={busy}><Trash2 size={16} aria-hidden="true"/> Delete role</button>}
        </header>

        {confirmBack&&<div className="role-master-confirm" role="group" aria-label="Unsaved role changes"><p>Discard your unsaved changes?</p><button type="button" onClick={()=>setConfirmBack(false)}>Keep editing</button><button type="button" className="role-master-delete" onClick={()=>select(nextRole)}>Discard changes</button></div>}
        {chosen&&confirmDelete&&<div className="role-master-confirm" role="group" aria-label="Confirm role deletion"><p>Delete {chosen.name}? Reassign members and child roles first.</p><button type="button" disabled={busy} onClick={()=>setConfirmDelete(false)}>Keep role</button><button type="button" className="role-master-delete" disabled={busy} onClick={()=>remove.mutate()}>Confirm delete</button></div>}
        {canEditRoleDetails?<details className="permission-matrix-role-details" open={isNew||undefined}><summary>Role details</summary><div className="role-master-fields">
          <label>Role name<input value={current.name} required maxLength={80} disabled={busy} autoFocus={isNew} onChange={event=>change({name:event.target.value})}/></label>
          <label>Parent role<select value={current.parent??''} disabled={busy} onChange={event=>change({parent:event.target.value||null})}>
            <option value="">Workspace defaults</option>{roles.filter(eligibleParent).map(role=><option key={role.id} value={role.id}>{role.name}</option>)}
          </select></label>
          <label className="role-master-description">Description<textarea value={current.description} rows={2} maxLength={240} disabled={busy} onChange={event=>change({description:event.target.value})}/></label>
        </div></details>:chosen?.description&&<p className="role-master-description-copy">{chosen.description}</p>}
        <div className="permission-matrix-body">
        <nav aria-label="Permission modules" className="permission-matrix-modules">
          <button type="button" aria-pressed={!module} onClick={()=>setModule('')}>All modules <small>{permissionKeys.length}</small></button>
          {groups.map(group=><button type="button" key={group.title} aria-pressed={module===group.title} onClick={()=>setModule(group.title)}>
            {group.title}<small>{group.entries.filter(([key])=>effective(key,current)).length}/{group.entries.length}</small>
          </button>)}
        </nav>
        <div className="role-master-privileges">
          <div className="role-master-privilege-tools"><label className="role-master-search"><Search size={16} aria-hidden="true"/><input aria-label="Search privileges" placeholder="Search privileges…" type="search" value={privilegeSearch} onChange={event=>setPrivilegeSearch(event.target.value)}/></label>
            <p>{editable?'Allow or deny a privilege. Use Inherit to restore its default.':'Portal admin access is separate from workspace privileges.'}</p>
          </div>
          <div className="permission-matrix-scroll" ref={permissionScroller} tabIndex={0} role="region" aria-label="Scrollable permissions">
          {module==='Sidebar visibility'&&<p className="permission-matrix-explainer">Only permitted features appear in the sidebar. Hiding a link does not revoke access.</p>}
          {visibleGroups.filter(group=>!module||group.title===module).map(group=>{
            const all=groups.find(row=>row.title===group.title)!.entries
            return <section className="role-master-permission-group" key={group.title} aria-label={group.title}>
              <div className="role-master-group-heading"><h4>{group.title}</h4><small>{all.filter(([key])=>effective(key,current)).length} / {all.length}</small>
                {editable&&module===group.title&&all.some(([key])=>canEditPermission(key))&&<div className="permission-matrix-bulk">
                  <button disabled={busy} type="button" onClick={()=>setModuleAccess(all.map(([key])=>key),true)}>Allow all</button>
                  <button disabled={busy} type="button" onClick={()=>setModuleAccess(all.map(([key])=>key),false)}>Deny all</button>
                  <button disabled={busy} type="button" onClick={()=>setModuleAccess(all.map(([key])=>key),undefined)}>Reset to inherited</button>
                </div>}</div>
              <table><thead><tr><th scope="col">Privilege</th><th scope="col">Allowed</th><th scope="col">Setting</th></tr></thead>
                <tbody>{group.entries.map(([key,label,hint])=>{
                  const value=current.permissions[key]
                  const allowed=effective(key,current)
                  const explicitlySet=value!==undefined
                  return <tr key={key}><th scope="row"><strong>{label}</strong>{hint&&<small>{hint}</small>}<small className="permission-matrix-key">{key}</small></th>
                    <td><label className="role-master-checkbox">
                      <input type="checkbox" aria-label={'Allow '+label} checked={allowed} disabled={!canEditPermission(key)||busy}
                        onChange={event=>setPermission(key,event.target.checked)}/>
                      <span><Check size={19} aria-hidden="true"/></span>
                    </label></td>
                    <td className="role-master-source">{canEditPermission(key)&&explicitlySet?
                      <button type="button" className="role-master-reset" aria-label={'Inherit '+label} disabled={busy} onClick={()=>setPermission(key,undefined)}>Inherit</button>:
                      <small>{preset&&!canEditPermission(key)?'Locked':explicitlySet?'Custom':'Inherited'}</small>}</td>
                  </tr>
                })}</tbody>
              </table>
            </section>
          })}
          {!visibleGroups.some(group=>!module||group.title===module)&&<p>No privileges match your search.</p>}
          </div>
        </div></div>
        <footer className="role-master-savebar">
          <span><ShieldCheck size={17} aria-hidden="true"/> <strong>{count(current)} of {permissionKeys.length}</strong> allowed {draft&&<small className="permission-matrix-unsaved">Unsaved changes</small>}</span>
          <div className="permission-matrix-footer-actions">
          {editable&&draft&&<button type="button" className="permission-matrix-discard" disabled={busy} onClick={()=>{setDraft(null);setNotice('');setError('')}}>Discard edits</button>}
          {editable&&<button type="submit" className="role-master-primary" disabled={!ready||confirmDelete||confirmBack}><Save size={16} aria-hidden="true"/> {save.isPending?'Saving…':isNew?'Create role':'Save changes'}</button>}
          </div>
        </footer>
      </form>:<>
      <div className="role-master-list-tools"><label className="role-master-search"><Search size={16} aria-hidden="true"/><input aria-label="Search roles" placeholder="Search roles…" type="search" value={roleSearch} onChange={event=>setRoleSearch(event.target.value)}/></label><span>{filteredRoles.length===roles.length?(roles.length+' roles'):(filteredRoles.length+' of '+roles.length+' roles')}</span></div>
      <div className="role-master-grid" aria-label="Workspace roles">
        {filteredRoles.map(role=><button type="button" className="role-master-card" key={role.id} onClick={()=>select(role.id)}>
          <span className="role-master-icon">{role.preset?<LockKeyhole size={17} aria-hidden="true"/>:<ShieldCheck size={18} aria-hidden="true"/>}</span>
          <span className="role-master-card-title"><strong>{role.name}</strong><small>{role.preset?'Built-in':role.parent_name?'Inherits '+role.parent_name:'Custom role'}</small></span>
          <ChevronRight className="role-master-card-arrow" size={17} aria-hidden="true"/>
          {role.description&&<span className="role-master-card-description">{role.description}</span>}
          <span className="role-master-card-count"><ShieldCheck size={14} aria-hidden="true"/> {count(role)} {count(role)===1?'privilege':'privileges'}</span>
        </button>)}
        {!filteredRoles.length&&<p>{roles.length?'No roles match your search.':'No roles yet.'}</p>}
      </div>
    </>}
  </section>
}
