import { useEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { Bell, LogOut, Moon, Plus, Search, Settings, Sun, UserRound } from 'lucide-react'
import type { UserProfile } from '../../auth/types/auth'
import type { Workspace } from '../../workspaces/workspaceService'
import { canManageWorkspaceMaster } from '../masterAccess'
import WorkspaceSwitcher from './WorkspaceSwitcher'
import './WorkspaceTopbar.css'

type Props = {
  workspaces: Workspace[]
  workspaceId: string
  onWorkspaceChange: (id: string) => void
  onCreateWorkspace?: () => void
  user: UserProfile | null
  initials: string
  query: string
  onQueryChange: (value: string) => void
  onSearch: () => void
  onCreateTask: () => void
  hasUnread: boolean
  notificationDot?: boolean
  teamOnly?: boolean
  inboxAvailable?: boolean
  darkMode: boolean
  onToggleTheme: () => void
  onSignOut: () => void
}

export default function WorkspaceTopbar({workspaces,workspaceId,onWorkspaceChange,onCreateWorkspace,user,initials,query,onQueryChange,onSearch,onCreateTask,hasUnread,notificationDot=true,teamOnly,inboxAvailable=true,darkMode,onToggleTheme,onSignOut}:Props){
  const [profileOpen,setProfileOpen]=useState(false)
  const wrapper=useRef<HTMLDivElement>(null)
  const trigger=useRef<HTMLButtonElement>(null)
  const search=useRef<HTMLInputElement>(null)
  const location=useLocation()
  const workspace=workspaces.find(row=>row.id===workspaceId)
  const settingsTab=canManageWorkspaceMaster(workspace,'manage_roles')?'roles':canManageWorkspaceMaster(workspace,'manage_members')?'designations':'personal'
  useEffect(()=>setProfileOpen(false),[location.key])
  useEffect(()=>{
    const onKey=(event:KeyboardEvent)=>{
      if(event.key==='Escape'&&profileOpen){
        setProfileOpen(false)
        trigger.current?.focus()
      }
      if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='k'&&!document.querySelector('dialog[open], [aria-modal="true"]')){
        event.preventDefault()
        setProfileOpen(false)
        search.current?.focus()
      }
    }
    const onPointer=(event:PointerEvent)=>{
      if(event.target instanceof Node&&!wrapper.current?.contains(event.target))setProfileOpen(false)
    }
    window.addEventListener('keydown',onKey)
    if(profileOpen)document.addEventListener('pointerdown',onPointer)
    return ()=>{
      window.removeEventListener('keydown',onKey)
      document.removeEventListener('pointerdown',onPointer)
    }
  },[profileOpen])

  return <header className="home-topbar workspace-topbar">
    <WorkspaceSwitcher
      workspaces={workspaces} activeId={workspaceId} onSelect={onWorkspaceChange}
      onAdd={teamOnly ? undefined : onCreateWorkspace} navigationKey={location.key}
    />
    <form className="global-search topbar-search" role="search" aria-label="Workspace task search" onSubmit={event=>{event.preventDefault();if(query.trim()&&workspaceId)onSearch()}}>
      <Search size={16} aria-hidden="true"/>
      <input ref={search} id="home-global-search" type="search" aria-label="Search workspace tasks" placeholder="Search tasks" value={query} disabled={!workspaceId} onChange={event=>onQueryChange(event.target.value)}/>
      <kbd>Ctrl K</kbd>
    </form>
    <div className="workspace-topbar-actions">
      {inboxAvailable&&<Link className="workspace-topbar-icon" to="/workspace/inbox" title="Notifications" aria-label={hasUnread?'Notifications, unread updates':'Notifications'}>
        <Bell size={18} aria-hidden="true"/>{hasUnread&&notificationDot&&<span className="workspace-unread-dot" aria-hidden="true"/>}
      </Link>}
      {!teamOnly&&<button className="workspace-topbar-icon" type="button" title="Quick create task" aria-label="Create task from top bar" aria-haspopup="dialog" disabled={!workspaceId} onClick={onCreateTask}><Plus size={19} aria-hidden="true"/></button>}
      {user&&<div className="workspace-account" ref={wrapper} onBlur={event=>{if(event.relatedTarget&&!event.currentTarget.contains(event.relatedTarget))setProfileOpen(false)}}>
        <button ref={trigger} className="workspace-topbar-icon" type="button" title="Account menu" aria-label="Account menu" aria-expanded={profileOpen} aria-controls={profileOpen?'workspace-account-panel':undefined} onClick={()=>setProfileOpen(current=>!current)}><span className="user-avatar" aria-hidden="true">{initials}</span></button>
        {profileOpen&&<section id="workspace-account-panel" className="workspace-account-panel" aria-label="Account options">
          <div className="workspace-account-summary"><span className="user-avatar" aria-hidden="true">{initials}</span><div><strong>{user.full_name||'Your account'}</strong><small>{user.email}</small></div></div>
          <Link to="/workspace/profile" onClick={()=>setProfileOpen(false)}><UserRound size={17} aria-hidden="true"/> My profile</Link>
          <Link to={`/workspace/settings?section=${settingsTab}`} onClick={()=>setProfileOpen(false)}><Settings size={17} aria-hidden="true"/> Settings</Link>
          {!teamOnly&&onCreateWorkspace&&<button type="button" aria-haspopup="dialog" onClick={()=>{setProfileOpen(false);onCreateWorkspace()}}><Plus size={17} aria-hidden="true"/> Create workspace</button>}
          <button type="button" onClick={onToggleTheme}>{darkMode?<Sun size={17} aria-hidden="true"/>:<Moon size={17} aria-hidden="true"/>}{darkMode?'Use light theme':'Use dark theme'}</button>
          <button type="button" className="workspace-account-signout" onClick={()=>{setProfileOpen(false);onSignOut()}}><LogOut size={17} aria-hidden="true"/> Sign out</button>
        </section>}
      </div>}
    </div>
  </header>
}
