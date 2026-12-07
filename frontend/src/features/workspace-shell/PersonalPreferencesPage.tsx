import type { CSSProperties } from 'react'
import { Bell, Check, CheckCircle2, GitBranch, List, Monitor, Moon, PanelLeft, RotateCcw, Sun, Users } from 'lucide-react'
import { Link } from 'react-router-dom'
import { defaultPreferences, palettes, type PersonalPreferences } from './personalPreferences'
import './PersonalPreferencesPage.css'

const modes = [
  { key:'system', label:'System', description:'Follow this device', icon:Monitor },
  { key:'light', label:'Light', description:'Always use light colors', icon:Sun },
  { key:'dark', label:'Dark', description:'Always use dark colors', icon:Moon },
] as const

export default function PersonalPreferencesPage({value,onChange,canManagePeople,teamOnly}:{
  value:PersonalPreferences;onChange:(patch:Partial<PersonalPreferences>)=>void;canManagePeople:boolean;teamOnly:boolean
}){
  return <div className="settings-section-body preferences-page">
    <p className="settings-lead">Customize Workboard for yourself. These settings apply immediately and are saved in this browser for your account.</p>
    <section className="preferences-card">
      <header><Sun size={18} aria-hidden="true"/><div><h3>Appearance</h3><p>Set your theme and choose an accent for navigation and primary actions.</p></div></header>
      <fieldset><legend>Color theme</legend><div className="preferences-theme-grid">
        {modes.map(({key,label,description,icon:Icon})=><label className="preferences-theme-choice" key={key}>
          <input type="radio" name="personal-theme" checked={value.theme===key} onChange={()=>onChange({theme:key})}/>
          <span className={'preferences-theme-sample '+key} aria-hidden="true"><span/><i/><i/></span>
          <strong><Icon size={15} aria-hidden="true"/>{label}</strong><small>{description}</small>
        </label>)}
      </div></fieldset>
      <fieldset><legend>Accent color</legend><div className="preferences-accents">
        {Object.entries(palettes).map(([key,palette])=><label className="preferences-accent-choice" key={key} style={{'--sample-color':palette.base} as CSSProperties}>
          <input type="radio" name="personal-accent" checked={value.accent===key} onChange={()=>onChange({accent:key as PersonalPreferences['accent']})}/>
          <span aria-hidden="true">{value.accent===key&&<Check size={14}/>}</span><strong>{palette.name}</strong>
        </label>)}
      </div></fieldset>
    </section>
    <div className="preferences-secondary">
    <section className="preferences-card">
      <header><Users size={18} aria-hidden="true"/><div><h3>Teams</h3><p>Choose how the team directory opens when you visit Teams.</p></div></header>
      <fieldset><legend>Default Teams layout</legend><div className="preferences-team-choices">
        <label><input type="radio" name="personal-team-layout" checked={value.teamLayout==='tree'} onChange={()=>onChange({teamLayout:'tree'})}/><GitBranch size={15} aria-hidden="true"/> Hierarchy</label>
        <label><input type="radio" name="personal-team-layout" checked={value.teamLayout==='list'} onChange={()=>onChange({teamLayout:'list'})}/><List size={15} aria-hidden="true"/> List</label>
      </div></fieldset>
      <div className="preferences-links"><Link to="/workspace/teams">Open Teams</Link>{canManagePeople&&<Link to="/workspace/members">Manage members and invitations</Link>}</div>
    </section>
    <section className="preferences-card">
      <header><PanelLeft size={18} aria-hidden="true"/><div><h3>Navigation and notifications</h3><p>Adjust what appears in your workspace header and sidebar.</p></div></header>
      <label className="preferences-check"><input type="checkbox" checked={value.sidebarCollapsed} onChange={event=>onChange({sidebarCollapsed:event.target.checked})}/><span><strong>Keep the navigation collapsed</strong><small>Make more room for the current page.</small></span></label>
      {!teamOnly&&<label className="preferences-check"><input type="checkbox" checked={value.notificationDot} onChange={event=>onChange({notificationDot:event.target.checked})}/><span><strong><Bell size={14} aria-hidden="true"/> Show the unread notification dot</strong><small>Hiding the dot does not turn off notifications.</small></span></label>}
    </section>
    </div>
    <footer className="preferences-footer"><small><CheckCircle2 size={16} aria-hidden="true"/> These settings don’t change what your teammates see.</small><button type="button" onClick={()=>onChange(defaultPreferences)}><RotateCcw size={15} aria-hidden="true"/> Reset preferences</button></footer>
  </div>
}
