import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { Activity, CalendarDays, ChevronRight, CircleHelp, Cloud, ExternalLink, KeyRound, Link2, Mail, Palette, RotateCcw, Save, Settings2, ShieldCheck, Users, Workflow } from 'lucide-react'
import { useAuth } from '../auth/context/AuthContext'
import { homeApi } from '../home/homeService'
import { hierarchyApi, type WorkList } from '../hierarchy/hierarchyService'
import { workspaceApi, type Workspace, type WorkspaceMember, type WorkspaceTeam } from '../workspaces/workspaceService'
import WorkspaceCalendarSettings from '../workspaces/WorkspaceCalendarSettings'
import WorkspaceStructureAccess from '../workspaces/WorkspaceStructureAccess'
import RoleMaster from '../workspaces/RoleMaster'
import DesignationMaster from '../workspaces/DesignationMaster'
import WorkspaceOwnership from './WorkspaceOwnership'
import { canManageWorkspaceMaster } from './masterAccess'
import { TaskStatusManager } from './pages/TaskStatusManager'
import StatusEditor from '../hierarchy/StatusEditor'
import { portalSettingsApi, type EmailConfigurationInput, type OAuthConfigurationInput, type OAuthProvider, type PortalEmailConfiguration, type PortalOAuthConfiguration } from './settingsService'
import './SettingsPage.css'
import PersonalPreferencesPage from './PersonalPreferencesPage'
import type { PersonalPreferences } from './personalPreferences'

type Section = 'personal'|'workspace'|'workflows'|'priorities'|'access'|'roles'|'designations'|'ownership'|'email'|'apps'
type Props = {
  workspace: Workspace|null
  preferences: PersonalPreferences
  onPreferencesChange: (patch:Partial<PersonalPreferences>)=>void
}
const sectionItems: {key:Section;label:string;group:string;icon:typeof Settings2;adminOnly?:boolean}[] = [
  {key:'personal',label:'Personal preferences',group:'PERSONAL',icon:Settings2},
  {key:'workspace',label:'Workspace & calendar',group:'WORKSPACE',icon:CalendarDays},
  {key:'workflows',label:'Task workflows',group:'WORKSPACE',icon:Workflow},
  {key:'priorities',label:'Priority colors',group:'WORKSPACE',icon:Palette},
  {key:'access',label:'People & access',group:'WORKSPACE',icon:Users},
  {key:'roles',label:'Roles & Privileges',group:'MASTER DATA',icon:ShieldCheck},
  {key:'designations',label:'Designation Master',group:'MASTER DATA',icon:Users},
  {key:'ownership',label:'Workspace owners',group:'PORTAL ADMIN',icon:ShieldCheck,adminOnly:true},
  {key:'email',label:'Email delivery',group:'PORTAL ADMIN',icon:Mail,adminOnly:true},
  {key:'apps',label:'OAuth applications',group:'PORTAL ADMIN',icon:KeyRound,adminOnly:true},
]
const defaultPalette:Record<'URGENT'|'HIGH'|'NORMAL'|'LOW',string> = {URGENT:'#df4357',HIGH:'#ed9b36',NORMAL:'#5f79df',LOW:'#8992a3'}
const providerNames:Record<OAuthProvider,string> = {microsoft:'Microsoft Teams', 'google-calendar':'Google Calendar', zoom:'Zoom'}

function messageFrom(error:unknown,fallback:string){
  const data=(error as {response?:{data?:{detail?:string}}})?.response?.data
  return data?.detail||fallback
}

export default function SettingsPage({workspace,preferences,onPreferencesChange}:Props){
  const {user}=useAuth()
  const isPortalAdmin=Boolean(user?.permissions.includes('admin:access'))
  const [searchParams,setSearchParams]=useSearchParams()
  const limited=workspace?.work_role==='BUSINESS_ANALYST'||workspace?.work_role==='DEVELOPER'
  const allowedSections=sectionItems.filter(item=>{
    if(item.key==='ownership')return workspace?.portal_admin===true
    if(item.adminOnly)return isPortalAdmin
    if(item.key==='roles')return canManageWorkspaceMaster(workspace,'manage_roles')
    if(item.key==='designations')return canManageWorkspaceMaster(workspace,'manage_members')
    if(!limited||item.key==='personal')return true
    if(item.key==='workspace')return workspace.effective_permissions?.manage_workspace===true
    if(item.key==='workflows'||item.key==='priorities')return workspace.effective_permissions?.manage_tasks===true
    return workspace.effective_permissions?.manage_members===true||workspace.effective_permissions?.manage_roles===true
  })
  const section=(allowedSections.some(item=>item.key===searchParams.get('section'))?searchParams.get('section'):'personal') as Section
  const [filter,setFilter]=useState('')
  const visibleSections=allowedSections.filter(item=>[item.label,item.group].join(' ').toLowerCase().includes(filter.toLowerCase()))
  const selectSection=(key:Section)=>setSearchParams({section:key},{replace:true})
  const active=sectionItems.find(item=>item.key===section)||sectionItems[0]
  const ActiveIcon=active.icon
  return <div className={"settings-page"+(section==='personal'?' settings-page-personal':section==='roles'?' settings-page-roles':'')}>
    <header className="settings-page-heading"><div><span className="settings-eyebrow">MORE · CONFIGURATION</span><h1>Settings</h1></div><div className="settings-scope"><span className={isPortalAdmin?'scope-dot portal':'scope-dot'}/><span>{isPortalAdmin?'Portal Admin':'Workspace'} settings</span>{workspace&&<><i>·</i><b>{workspace.name}</b></>}</div></header>
    <div className="settings-layout">
      <aside className="settings-nav"><label className="settings-search"><Activity size={15}/><input aria-label="Search settings" placeholder="Find a setting" value={filter} onChange={event=>setFilter(event.target.value)}/></label>
        {['PERSONAL','WORKSPACE','MASTER DATA','PORTAL ADMIN'].map(group=>{const items=visibleSections.filter(item=>item.group===group);if(!items.length)return null;return <section className="settings-nav-group" key={group}><h2>{group}</h2>{items.map(item=>{const Icon=item.icon;return <button type="button" key={item.key} className={section===item.key?'selected':''} onClick={()=>selectSection(item.key)}><Icon size={16}/><span>{item.label}</span>{section===item.key&&<ChevronRight size={14}/>}</button>})}</section>})}
        <div className="settings-nav-help"><CircleHelp size={15}/><span>Need a hand?<small>Changes are saved by section.</small></span></div>
      </aside>
      <main className="settings-panel"><header className="settings-panel-heading"><span className="settings-panel-icon"><ActiveIcon size={18}/></span><div><span>{active.group}</span><h2>{active.label}</h2></div></header>
        {section==='personal'&&<PersonalPreferencesPage value={preferences} onChange={onPreferencesChange} teamOnly={workspace?.work_role==='DEVELOPER'} canManagePeople={Boolean(workspace?.effective_permissions?.manage_members||workspace?.role==='OWNER'||workspace?.role==='ADMIN')}/>}
        {section==='workspace'&&<WorkspaceSettings workspace={workspace}/>}
        {section==='workflows'&&<WorkflowsSettings workspace={workspace}/>}
        {section==='priorities'&&<PrioritySettings workspace={workspace}/>}
        {section==='access'&&<AccessSettings workspace={workspace}/>}
        {section==='roles'&&workspace&&<RoleMaster key={workspace.id} workspace={workspace}/>}
        {section==='designations'&&workspace&&<DesignationMaster key={workspace.id} workspace={workspace}/>}
        {section==='ownership'&&workspace?.portal_admin&&<WorkspaceOwnership key={workspace.id} workspace={workspace}/>}
        {section==='email'&&(isPortalAdmin?<EmailSettings/>:<RestrictedSettings/>)}
        {section==='apps'&&(isPortalAdmin?<OAuthSettings/>:<RestrictedSettings/>)}
      </main>
    </div>
  </div>
}

function WorkspaceSettings({workspace}:{workspace:Workspace|null}){
  if(!workspace)return <WorkspaceNeeded/>
  return <div className="settings-section-body"><div className="settings-context-card"><span className="settings-context-icon">W</span><div><small>ACTIVE WORKSPACE</small><b>{workspace.name}</b><span>{workspace.work_role==='MANAGEMENT'?'Management access':workspace.role==='MEMBER'?'Member access':'Workspace administrator'}</span></div></div><WorkspaceCalendarSettings workspace={workspace}/><div className="settings-link-card"><div><b>Manage workspace directory</b><small>Update the workspace name, invitations, and account membership.</small></div><a href="/workspace/members">Open People <ExternalLink size={14}/></a></div></div>
}

function WorkflowsSettings({workspace}:{workspace:Workspace|null}){
  const client=useQueryClient()
  const canManage=workspace?.effective_permissions?.manage_tasks??(workspace?.role==='OWNER'||workspace?.role==='ADMIN')
  const statusQuery=useQuery({queryKey:['home-task-statuses',workspace?.id],queryFn:homeApi.statuses,enabled:Boolean(workspace)})
  const spacesQuery=useQuery({queryKey:['hierarchy-spaces',workspace?.id],queryFn:()=>hierarchyApi.spaces(),enabled:Boolean(workspace)})
  const listsQuery=useQuery({queryKey:['hierarchy-lists',workspace?.id],queryFn:()=>hierarchyApi.lists(),enabled:Boolean(workspace)})
  const [scope,setScope]=useState('workspace')
  const [editor,setEditor]=useState<{kind:'spaces'|'lists';id:string;name:string}|null>(null)
  const spaces=spacesQuery.data||[],lists=listsQuery.data||[]
  const listName=(list:WorkList)=>`${spaces.find(space=>space.id===list.space)?.name||'Space'} / ${list.name}`
  if(!workspace)return <WorkspaceNeeded/>
  return <div className="settings-section-body"><p className="settings-lead">Keep status workflows separate by task type and scope. Lists can inherit their Space workflow.</p><section className="settings-settings-card"><header><span className="settings-option-symbol"><Workflow size={17}/></span><div><b>Workspace task statuses</b><small>Default status columns for tasks in this workspace.</small></div></header>{statusQuery.isLoading?<p className="settings-inline-state">Loading statuses…</p>:statusQuery.isError?<p className="settings-inline-error">Could not load workspace statuses. Refresh the page and retry.</p>:<TaskStatusManager statuses={statusQuery.data||[]} canManage={Boolean(canManage)} onChanged={()=>client.invalidateQueries({queryKey:['home-task-statuses',workspace.id]})}/>}</section><section className="settings-settings-card"><header><span className="settings-option-symbol"><Layers3Icon/></span><div><b>Space and List workflows</b><small>Choose a Space or List to edit its statuses and inheritance.</small></div></header><div className="settings-scope-row"><label>Workflow scope<select aria-label="Workflow scope" value={scope} onChange={event=>setScope(event.target.value)}><option value="workspace">Workspace task statuses</option><optgroup label="Spaces">{spaces.filter(space=>!space.archived_at).map(space=><option key={space.id} value={`space:${space.id}`}>{space.name}</option>)}</optgroup><optgroup label="Lists">{lists.filter(list=>!list.archived_at).map(list=><option key={list.id} value={`list:${list.id}`}>{listName(list)}</option>)}</optgroup></select></label>{scope!=='workspace'&&<button className="settings-secondary-button" type="button" disabled={!canManage} onClick={()=>{const [kind,id]=scope.split(':') as ['space'|'list',string];const entity=kind==='space'?spaces.find(row=>row.id===id):lists.find(row=>row.id===id);if(entity)setEditor({kind:kind==='space'?'spaces':'lists',id,name:entity.name})}}>Edit workflow</button>}</div>{!canManage&&<small className="settings-permission-note">Only workspace owners and admins can update shared workflows.</small>}{(spacesQuery.isError||listsQuery.isError)&&<p className="settings-inline-error">Some Spaces or Lists could not be loaded.</p>}{!spacesQuery.isLoading&&!listsQuery.isLoading&&!spaces.length&&!lists.length&&<p className="settings-inline-state">Create a Space or List first to configure its workflow.</p>}</section>{editor&&<StatusEditor kind={editor.kind} id={editor.id} name={editor.name} onClose={()=>setEditor(null)}/>}</div>
}

function Layers3Icon(){return <Workflow size={17}/>}

function PrioritySettings({workspace}:{workspace:Workspace|null}){
  const client=useQueryClient()
  const [palette,setPalette]=useState({...defaultPalette,...(workspace?.priority_colors||{})})
  const [saved,setSaved]=useState({...defaultPalette,...(workspace?.priority_colors||{})})
  useEffect(()=>{const next={...defaultPalette,...(workspace?.priority_colors||{})};setPalette(next);setSaved(next)},[workspace?.id,workspace?.priority_colors])
  const save=useMutation({mutationFn:()=>workspace?workspaceApi.updatePriorityColors(workspace.id,palette):Promise.reject(new Error('Select a workspace.')),onSuccess:async result=>{const next={...defaultPalette,...result.priority_colors};setPalette(next);setSaved(next);client.setQueryData<Workspace[]>(['workspaces'],rows=>rows?.map(row=>row.id===workspace?.id?{...row,priority_colors:next}:row));await client.invalidateQueries({queryKey:['workspaces']});toast.success('Priority colors saved for the workspace.')},onError:error=>toast.error(messageFrom(error,'Could not save priority colors. Check your workspace permissions.'))})
  if(!workspace)return <WorkspaceNeeded/>
  const canManage=workspace.effective_permissions?.manage_tasks??(workspace.role==='OWNER'||workspace.role==='ADMIN')
  const changed=Object.keys(palette).some(key=>palette[key as keyof typeof palette]!==saved[key as keyof typeof saved])
  return <div className="settings-section-body"><p className="settings-lead">This palette is shared across tasks, dashboards, and reports in <b>{workspace.name}</b>.</p><section className="settings-settings-card priority-settings-card"><header><span className="settings-option-symbol"><Palette size={17}/></span><div><b>Priority palette</b><small>Choose accessible colors for each task priority.</small></div></header>{(['URGENT','HIGH','NORMAL','LOW'] as const).map(priority=><label className="settings-color-row" key={priority}><span className="settings-color-dot" style={{background:palette[priority]}}/><b>{priority[0]+priority.slice(1).toLowerCase()}</b><code>{palette[priority].toUpperCase()}</code><input type="color" aria-label={`${priority[0]+priority.slice(1).toLowerCase()} priority color`} value={palette[priority]} disabled={!canManage||save.isPending} onChange={event=>setPalette(current=>({...current,[priority]:event.target.value}))}/></label>)}{!canManage&&<p className="settings-permission-note">Only workspace owners and admins can change the shared palette.</p>}<footer><button className="settings-secondary-button" type="button" disabled={!canManage||save.isPending} onClick={()=>setPalette(defaultPalette)}><RotateCcw size={14}/> Reset defaults</button><span/><button className="settings-primary-button" type="button" disabled={!canManage||!changed||save.isPending} onClick={()=>save.mutate()}><Save size={14}/>{save.isPending?'Saving…':'Save colors'}</button></footer></section></div>
}

function AccessSettings({workspace}:{workspace:Workspace|null}){
  const navigate=useNavigate()
  const members=useQuery({queryKey:['workspace-members',workspace?.id],queryFn:()=>workspaceApi.members(workspace!.id),enabled:Boolean(workspace)})
  const teams=useQuery({queryKey:['workspace-teams',workspace?.id],queryFn:()=>workspaceApi.teams(workspace!.id),enabled:Boolean(workspace)})
  if(!workspace)return <WorkspaceNeeded/>
  const canManage=workspace.effective_permissions?.manage_roles??(workspace.role==='OWNER'||workspace.role==='ADMIN')
  return <div className="settings-section-body"><p className="settings-lead">Roles created here are available across all Spaces in this workspace. Private Space and Project access is managed separately.</p><div className="settings-access-links"><button type="button" onClick={()=>navigate('/workspace/members')}><Users size={15}/> Manage people and invitations <ExternalLink size={13}/></button><button type="button" onClick={()=>navigate('/workspace/teams')}><Activity size={15}/> Manage teams and reporting lines <ExternalLink size={13}/></button></div>{members.isLoading||teams.isLoading?<p className="settings-inline-state">Loading workspace roles…</p>:members.isError||teams.isError?<p className="settings-inline-error">Workspace access details could not be loaded.</p>:<WorkspaceStructureAccess workspace={workspace} members={(members.data||[]) as WorkspaceMember[]} teams={(teams.data||[]) as WorkspaceTeam[]} canManage={canManage}/>}</div>
}

function EmailSettings(){
  const client=useQueryClient()
  const query=useQuery({queryKey:['portal-settings','email'],queryFn:portalSettingsApi.email})
  const [draft,setDraft]=useState<EmailConfigurationInput>({host:'',port:587,username:'',password:'',use_tls:true,use_ssl:false,from_email:''})
  useEffect(()=>{if(query.data)setDraft({host:query.data.host,port:query.data.port,username:query.data.username,password:'',use_tls:query.data.use_tls,use_ssl:query.data.use_ssl,from_email:query.data.from_email})},[query.data])
  const saved=useMutation({mutationFn:()=>portalSettingsApi.saveEmail(draft),onSuccess:async result=>{client.setQueryData(['portal-settings','email'],result);setDraft(current=>({...current,password:''}));await client.invalidateQueries({queryKey:['portal-settings','email']});toast.success('SMTP settings saved.')} ,onError:error=>toast.error(messageFrom(error,'SMTP settings could not be saved.'))})
  const test=useMutation({mutationFn:()=>portalSettingsApi.testEmail(draft),onSuccess:result=>toast.success(`Test email sent to ${result.recipient}.`),onError:error=>toast.error(messageFrom(error,'Test email could not be sent. Check the SMTP settings.'))})
  const reset=useMutation({mutationFn:portalSettingsApi.resetEmail,onSuccess:result=>{client.setQueryData(['portal-settings','email'],result);setDraft({host:result.host,port:result.port,username:result.username,password:'',use_tls:result.use_tls,use_ssl:result.use_ssl,from_email:result.from_email});toast.success('SMTP now uses the backend environment settings.')},onError:()=>toast.error('Could not restore environment SMTP settings.')})
  if(query.isLoading)return <p className="settings-inline-state">Loading SMTP configuration…</p>
  if(query.isError)return <p className="settings-inline-error">SMTP settings could not be loaded. <button onClick={()=>void query.refetch()}>Retry</button></p>
  const config=query.data as PortalEmailConfiguration
  return <div className="settings-section-body"><div className={`settings-source-banner ${config.source==='PORTAL'?'managed':''}`}><span className="scope-dot portal"/><div><b>{config.source==='PORTAL'?'Portal managed':'Using backend environment'}</b><small>{config.source==='PORTAL'?'Saved settings are used for account invitations, password resets, and portal email.':'Environment values stay active until you save a portal override.'}</small></div>{config.configured&&<span className="settings-connected-pill">{config.source==='PORTAL'?'Active':'Configured'}</span>}</div><form className="settings-form-card" onSubmit={event=>{event.preventDefault();saved.mutate()}}><div className="settings-form-grid"><label>SMTP host<input required value={draft.host} disabled={saved.isPending} placeholder="smtp.example.com" onChange={event=>setDraft(current=>({...current,host:event.target.value}))}/></label><label>Port<input required type="number" min="1" max="65535" value={draft.port} disabled={saved.isPending} onChange={event=>setDraft(current=>({...current,port:Number(event.target.value)}))}/></label><label>Username<input value={draft.username} disabled={saved.isPending} autoComplete="username" onChange={event=>setDraft(current=>({...current,username:event.target.value}))}/></label><label>Password<input type="password" value={draft.password||''} disabled={saved.isPending} autoComplete="new-password" placeholder={config.has_password?'Saved securely · leave blank to keep it':'Enter SMTP password'} onChange={event=>setDraft(current=>({...current,password:event.target.value}))}/><small>Saved passwords are write-only and never sent back to this page.</small></label><label className="settings-form-wide">From address<input required type="text" value={draft.from_email} disabled={saved.isPending} placeholder="Workboard <no-reply@example.com>" onChange={event=>setDraft(current=>({...current,from_email:event.target.value}))}/></label></div><div className="settings-check-row"><label><input type="checkbox" checked={draft.use_tls} disabled={saved.isPending||draft.use_ssl} onChange={event=>setDraft(current=>({...current,use_tls:event.target.checked}))}/> Use TLS</label><label><input type="checkbox" checked={draft.use_ssl} disabled={saved.isPending||draft.use_tls} onChange={event=>setDraft(current=>({...current,use_ssl:event.target.checked}))}/> Use SSL</label></div>{!config.encryption_ready&&!config.has_password&&<p className="settings-inline-warning">Configure <code>PORTAL_SETTINGS_ENCRYPTION_KEYS</code> in the backend environment before saving an SMTP password.</p>}<footer><button className="settings-secondary-button" type="button" disabled={test.isPending||!draft.host||!draft.from_email} onClick={()=>test.mutate()}><Mail size={14}/>{test.isPending?'Sending…':'Send test email to me'}</button><span/>{config.source==='PORTAL'&&<button className="settings-secondary-button" type="button" disabled={reset.isPending} onClick={()=>reset.mutate()}><RotateCcw size={14}/>Use environment</button>}<button className="settings-primary-button" disabled={saved.isPending||!draft.host||!draft.from_email}><Save size={14}/>{saved.isPending?'Saving…':'Save SMTP settings'}</button></footer></form><div className="settings-security-note"><ShieldCheck size={16}/><span>SMTP passwords are encrypted at rest using a deployment-only key. Changes are recorded without storing secret values in the audit history.</span></div></div>
}

function OAuthSettings(){
  const [selected,setSelected]=useState<OAuthProvider>('microsoft')
  const providers:OAuthProvider[]=['microsoft','google-calendar','zoom']
  return <div className="settings-section-body"><p className="settings-lead">Configure the portal’s OAuth applications. Each person still connects their own account from Connectors.</p><div className="settings-provider-tabs" role="tablist" aria-label="OAuth provider">{providers.map(provider=><button type="button" role="tab" aria-selected={selected===provider} className={selected===provider?'selected':''} key={provider} onClick={()=>setSelected(provider)}>{providerNames[provider]}</button>)}</div><OAuthProviderForm key={selected} provider={selected}/><button className="settings-link-button" type="button" onClick={()=>window.location.assign('/workspace/connectors')}><Link2 size={15}/> Open Connectors to sign in or manage your account <ExternalLink size={13}/></button></div>
}

function OAuthProviderForm({provider}:{provider:OAuthProvider}){
  const client=useQueryClient()
  const query=useQuery({queryKey:['portal-settings','oauth',provider],queryFn:()=>portalSettingsApi.oauth(provider)})
  const [draft,setDraft]=useState<OAuthConfigurationInput>({client_id:'',client_secret:'',tenant_id:''})
  useEffect(()=>{if(query.data)setDraft({client_id:query.data.client_id,client_secret:'',tenant_id:query.data.tenant_id})},[query.data])
  const saved=useMutation({mutationFn:()=>portalSettingsApi.saveOAuth(provider,draft),onSuccess:async result=>{client.setQueryData(['portal-settings','oauth',provider],result);setDraft(current=>({...current,client_secret:''}));await client.invalidateQueries({queryKey:['portal-settings','oauth',provider]});toast.success(`${providerNames[provider]} app settings saved.`)},onError:error=>toast.error(messageFrom(error,`${providerNames[provider]} settings could not be saved.`))})
  const reset=useMutation({mutationFn:()=>portalSettingsApi.resetOAuth(provider),onSuccess:result=>{client.setQueryData(['portal-settings','oauth',provider],result);setDraft({client_id:result.client_id,client_secret:'',tenant_id:result.tenant_id});toast.success('Provider now uses backend environment settings.')},onError:()=>toast.error('Could not restore environment values.')})
  if(query.isLoading)return <p className="settings-inline-state">Loading {providerNames[provider]} app settings…</p>
  if(query.isError)return <p className="settings-inline-error">Could not load app settings. <button onClick={()=>void query.refetch()}>Retry</button></p>
  const config=query.data as PortalOAuthConfiguration
  const copyRedirect=()=>navigator.clipboard.writeText(config.redirect_uri).then(()=>toast.success('Redirect URI copied.')).catch(()=>toast.error('Could not access the clipboard.'))
  return <><form className="settings-form-card" onSubmit={event=>{event.preventDefault();saved.mutate()}}><div className="settings-source-banner"><span className={`scope-dot ${config.configured?'portal':''}`}/><div><b>{config.source==='PORTAL'?'Portal managed':'Using backend environment'}</b><small>{config.configured?'OAuth app credentials are configured.':'Add the app details from the provider’s developer console.'}</small></div><span className={config.configured?'settings-connected-pill':'settings-pending-pill'}>{config.configured?'Configured':'Setup required'}</span></div><div className="settings-form-grid"><label className="settings-form-wide">Client ID<input required value={draft.client_id} disabled={saved.isPending} autoComplete="off" onChange={event=>setDraft(current=>({...current,client_id:event.target.value}))}/></label><label className="settings-form-wide">Client secret<input type="password" value={draft.client_secret||''} disabled={saved.isPending} autoComplete="new-password" placeholder={config.has_secret?'Saved securely · leave blank to keep it':'Enter client secret'} onChange={event=>setDraft(current=>({...current,client_secret:event.target.value}))}/></label>{provider==='microsoft'&&<label className="settings-form-wide">Tenant ID<input value={draft.tenant_id||''} disabled={saved.isPending} placeholder="organizations" onChange={event=>setDraft(current=>({...current,tenant_id:event.target.value}))}/><small>Use your tenant GUID, or “organizations” for multi-tenant accounts.</small></label>}<label className="settings-form-wide">Redirect URI<div className="settings-copy-field"><input readOnly value={config.redirect_uri}/><button type="button" aria-label={`Copy ${providerNames[provider]} redirect URI`} onClick={()=>void copyRedirect()}>Copy</button></div><small>Add this exact URL to the provider app registration. It is controlled by the backend environment.</small></label></div>{!config.encryption_ready&&!config.has_secret&&<p className="settings-inline-warning">Configure <code>PORTAL_SETTINGS_ENCRYPTION_KEYS</code> before saving an OAuth client secret.</p>}<footer>{config.source==='PORTAL'&&<button className="settings-secondary-button" type="button" disabled={reset.isPending} onClick={()=>reset.mutate()}><RotateCcw size={14}/>Use environment</button>}<span/><button className="settings-primary-button" disabled={saved.isPending||!draft.client_id.trim()}><Save size={14}/>{saved.isPending?'Saving…':'Save app settings'}</button></footer></form><div className="settings-security-note"><ShieldCheck size={16}/><span>The client secret is encrypted at rest and never returned after saving. The OAuth redirect and provider consent are still handled by Connectors.</span></div></>
}

function RestrictedSettings(){return <div className="settings-restricted"><ShieldCheck size={22}/><h3>Portal Admin access required</h3><p>Email delivery and shared OAuth app credentials can only be changed by a Portal Admin.</p></div>}
function WorkspaceNeeded(){return <div className="settings-restricted"><Cloud size={22}/><h3>Select a workspace</h3><p>Choose an active workspace from the top bar to manage its settings.</p></div>}
