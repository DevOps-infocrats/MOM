import { useEffect, useId, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowUpRight, Building2, CalendarDays, Check, LockKeyhole, Mail, Save, Settings2, UserRound } from 'lucide-react'
import { useAuth } from '../../auth/context/AuthContext'
import type { UserProfile } from '../../auth/types/auth'
import type { Workspace } from '../../workspaces/workspaceService'
import './WorkspaceProfilePage.css'

const roleLabel = { OWNER: 'Workspace owner', ADMIN: 'Workspace admin', MEMBER: 'Workspace member' }

const operationalRoleLabel = { MANAGEMENT: 'Management', BUSINESS_ANALYST: 'Business Analyst', DEVELOPER: 'Developer' }

export default function WorkspaceProfilePage({workspace,initials}:{workspace:Workspace|null;initials:string}){
  const {user,saveDisplayName}=useAuth()
  return user ? <ProfileContent key={user.id} user={user} save={saveDisplayName} workspace={workspace} initials={initials}/> : <p role="status">Loading your profile.</p>
}

function ProfileContent({user,save,workspace,initials}:{user:UserProfile;save:(name:string)=>Promise<void>;workspace:Workspace|null;initials:string}){
  const inputId=useId(),[name,setName]=useState(user.full_name),[busy,setBusy]=useState(false)
  const [feedback,setFeedback]=useState<{type:'success'|'error';message:string}|null>(null)
  useEffect(()=>setName(user.full_name),[user.full_name])
  const changed=name.trim()!==user.full_name
  const joined=new Date(user.created_at)
  const joinedLabel=Number.isFinite(joined.getTime())?new Intl.DateTimeFormat(undefined,{month:'long',day:'numeric',year:'numeric'}).format(joined):null
  return <div className="workspace-profile">
    <header className="workspace-profile-heading">
      <div><span>ACCOUNT</span><h1>My Profile</h1><p>Manage how you appear to teammates and review your account details.</p></div>
      <Link to="/workspace/settings?section=personal"><Settings2 size={16} aria-hidden="true"/> Personal preferences</Link>
    </header>

    <section className="workspace-profile-hero" aria-label="Profile summary">
      <span className="workspace-profile-avatar" aria-hidden="true">{initials}</span>
      <div><h2>{user.full_name||'Your account'}</h2><p><Mail size={15} aria-hidden="true"/>{user.email}</p></div>
      {joinedLabel&&<span className="workspace-profile-since"><CalendarDays size={15} aria-hidden="true"/> Member since {joinedLabel}</span>}
    </section>

    <div className="workspace-profile-grid">
      <section className="workspace-profile-card">
        <header><UserRound size={19} aria-hidden="true"/><div><h2>Personal information</h2><p>Your display name appears on tasks, comments, and messages.</p></div></header>
        <form aria-label="My profile" onSubmit={async event=>{
          event.preventDefault()
          if(busy||!changed||!name.trim())return
          setBusy(true);setFeedback(null)
          try{await save(name.trim());setFeedback({type:'success',message:'Profile saved.'})}
          catch{setFeedback({type:'error',message:'Could not save your profile. Your changes are still here, so you can retry.'})}
          finally{setBusy(false)}
        }}>
          <label htmlFor={inputId}>Display name</label>
          <input id={inputId} autoComplete="name" maxLength={180} required value={name} disabled={busy} onChange={event=>{setName(event.target.value);setFeedback(null)}}/>
          {user.phone_number&&<dl className="workspace-profile-meta"><div><dt>Phone number on file</dt><dd>{user.phone_number}</dd></div></dl>}
          <footer>
            <div>{changed&&<button type="button" disabled={busy} onClick={()=>{setName(user.full_name);setFeedback(null)}}>Discard changes</button>}<button type="submit" className="home-primary" disabled={busy||!changed||!name.trim()}><Save size={15} aria-hidden="true"/>{busy?'Saving…':'Save profile'}</button></div>
            {feedback&&<p className={'workspace-profile-feedback '+feedback.type} role={feedback.type==='error'?'alert':'status'}>{feedback.type==='success'&&<Check size={16} aria-hidden="true"/>}{feedback.message}</p>}
          </footer>
        </form>
      </section>
      <aside className="workspace-profile-aside" aria-label="Account and workspace details">
        <section className="workspace-profile-card">
          <header><LockKeyhole size={19} aria-hidden="true"/><div><h2>Sign-in details</h2><p>Your account identity</p></div></header>
          <dl className="workspace-profile-meta"><div><dt>Sign-in email</dt><dd>{user.email}</dd></div>{user.permissions.includes('admin:access')&&<div><dt>Portal access</dt><dd>Portal administrator</dd></div>}</dl>
          <p className="workspace-profile-note">To change your sign-in email, contact your portal administrator.</p>
        </section>
        <section className="workspace-profile-card">
          <header><Building2 size={19} aria-hidden="true"/><div><h2>Current workspace</h2><p>Your access in this workspace</p></div></header>
          {workspace?<dl className="workspace-profile-meta"><div><dt>Workspace</dt><dd>{workspace.name}</dd></div><div><dt>Membership</dt><dd>{workspace.work_role?operationalRoleLabel[workspace.work_role]:roleLabel[workspace.role]}</dd></div></dl>:<p className="workspace-profile-note">No workspace is selected.</p>}
          {workspace&&(!workspace.work_role||workspace.effective_permissions?.manage_workspace)&&<Link className="workspace-profile-card-link" to="/workspace/settings?section=workspace">Workspace settings <ArrowUpRight size={15} aria-hidden="true"/></Link>}
        </section>
      </aside>
    </div>
  </div>
}
