import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { workspaceApi, type Workspace, type WorkspaceMember } from '../workspaces/workspaceService'

const nameOf = (member:WorkspaceMember) => member.directory_name || member.full_name || member.email
const labels = {OWNER:'Workspace Owner', ADMIN:'Admin', MEMBER:'Member'}

export default function WorkspaceOwnership({workspace}:{workspace:Workspace}) {
  const client=useQueryClient()
  const key=['workspace-members',workspace.id]
  const roster=useQuery({queryKey:key,queryFn:()=>workspaceApi.members(workspace.id),retry:false})
  const [choice,setChoice]=useState('')
  const [review,setReview]=useState<{person:WorkspaceMember; role:WorkspaceMember['role']}|null>(null)
  const [notice,setNotice]=useState('')
  const members=roster.data??[]
  const candidates=members.filter(member=>member.state==='ACTIVE'&&!member.access_scope&&member.role!=='OWNER')
    .sort((a,b)=>nameOf(a).localeCompare(nameOf(b)))
  const owners=members.filter(member=>member.role==='OWNER')
  const update=useMutation({
    mutationFn:({person,role}:NonNullable<typeof review>)=>workspaceApi.setWorkspaceOwnerRole(workspace.id,person.id,role),
    onSuccess:async (member)=>{
      client.setQueryData<WorkspaceMember[]>(key,current=>current?.map(person=>person.id===member.id?member:person))
      setNotice(nameOf(member)+' is now '+labels[member.role]+'.')
      setReview(null)
      setChoice('')
      await client.invalidateQueries({queryKey:key})
    },
  })
  function prepare(person:WorkspaceMember,role:WorkspaceMember['role']) {
    update.reset()
    setNotice('')
    setReview({person,role})
  }
  const fault=update.error as {response?:{data?:{detail?:string;role?:string|string[]}}}|null
  const roleFault=fault?.response?.data?.role
  return <div className="settings-section-body">
    <p className="settings-lead">Manage owners for <b>{workspace.name}</b>. Workspace Owners have full access in this workspace only. Portal Admin access is separate and does not add anyone to the roster automatically.</p>
    <section className="settings-settings-card" aria-label="Current workspace owners">
      <header><div><b>Current owners</b><small>The primary owner cannot be removed here.</small></div></header>
      {roster.isPending?<p role="status">Loading owners.</p>:roster.isError?<p role="alert">Could not load workspace members. <button type="button" onClick={()=>void roster.refetch()}>Retry</button></p>:
        <ul>{owners.map(person=><li className="settings-scope-row" key={person.id}>
          <b>{nameOf(person)}</b>
          {person.user_id===workspace.primary_owner_id?<small>Primary owner</small>:workspace.primary_owner_id&&
            <button className="settings-secondary-button" type="button" disabled={update.isPending} onClick={()=>prepare(person,'MEMBER')}>Change {nameOf(person)} to Member</button>}
        </li>)}</ul>}
    </section>
    <section className="settings-settings-card" aria-label="Add a workspace owner">
      <header><div><b>Add a workspace owner</b><small>Choose an existing member or add someone from All Members.</small></div></header>
      <div className="settings-scope-row">
        <label>Active workspace member<select value={choice} onChange={event=>setChoice(event.target.value)}>
          <option value="">Select a member</option>{candidates.map(person=><option key={person.id} value={person.id}>{nameOf(person)} ({person.contact_email||person.email})</option>)}
        </select></label>
        <button type="button" className="settings-secondary-button" disabled={!choice||update.isPending} onClick={()=>{const person=candidates.find(row=>row.id===choice);if(person)prepare(person,'OWNER')}}>Add owner</button>
      </div>
      <Link to="/workspace/members">Open All Members</Link>{' · '}
      <Link to="/workspace/settings?section=roles">Roles &amp; Privileges</Link>
    </section>
    {review&&<section className="settings-settings-card" aria-label="Confirm ownership change">
      <header><div><b>{review.role==='OWNER'?'Grant owner access':'Remove owner access'}?</b><small>{nameOf(review.person)} will become {labels[review.role]} in {workspace.name}. This replaces any custom privileges on their membership.</small></div></header>
      <div className="settings-scope-row">
        <button type="button" className="settings-secondary-button" disabled={update.isPending} onClick={()=>setReview(null)}>Cancel</button>
        <button type="button" className="settings-secondary-button" disabled={update.isPending} onClick={()=>update.mutate(review)}>Confirm role change</button>
      </div>
      {update.isError&&<p role="alert">{fault?.response?.data?.detail||(Array.isArray(roleFault)?roleFault[0]:roleFault)||'Could not change workspace access.'}</p>}
    </section>}
    {notice&&<p role="status">{notice}</p>}
  </div>
}
