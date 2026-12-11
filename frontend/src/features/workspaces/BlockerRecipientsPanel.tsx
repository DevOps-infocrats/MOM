import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getApiError, http } from '../../core/api/http'
import './WatchersPanel.css'

type Recipient = { id:string; name:string; available:boolean }
type Directory = { recipients:Recipient[]; candidates:Recipient[] }

const endpoint = '/home/blocker-recipients/'

export default function BlockerRecipientsPanel({ workspaceId, canManage }: { workspaceId:string; canManage:boolean }) {
  const qc = useQueryClient()
  const [memberId,setMemberId] = useState('')
  const [search,setSearch] = useState('')
  const headers = { 'X-Workspace-ID':workspaceId }
  const key = ['workspace-blocker-recipients',workspaceId]
  const directory = useQuery({
    queryKey:key, enabled:canManage,
    queryFn:async()=> (await http.get<Directory>(endpoint,{headers})).data,
  })
  const change = useMutation({
    mutationFn:async({id,remove}:{id:string;remove?:boolean})=>{
      if(remove)await http.delete(endpoint,{headers,params:{member_id:id}})
      else await http.post(endpoint,{member_id:id},{headers})
    },
    onSuccess:async(_result,variables)=>{
      if(!variables.remove){setMemberId('');setSearch('')}
      await Promise.all([
        qc.invalidateQueries({queryKey:key}),
        qc.invalidateQueries({queryKey:['task-blocker-people',workspaceId]}),
      ])
    },
  })
  const matches = directory.data?.candidates.filter(person=>person.name.toLowerCase().includes(search.trim().toLowerCase())) || []
  return <div className="watchers-panel"><section className="teams-panel" aria-label="Blocker recipients">
    <header className="watchers-header"><div><h3>Blocker recipients</h3>
      <p>Choose who people in this workspace can tag when reporting a blocker. Tagged people get an Inbox notification only if they can already access that task.</p></div></header>
    {!canManage&&<p className="teams-empty compact">Only workspace owners and admins who can manage members can configure this list.</p>}
    {canManage&&directory.isPending&&<p role="status">Loading blocker recipients.</p>}
    {canManage&&directory.isError&&<p role="alert">Could not load blocker recipients. <button type="button" className="teams-button subtle" onClick={()=>void directory.refetch()}>Retry</button></p>}
    {canManage&&directory.data&&<>
      {directory.data.candidates.length>0&&<form className="watchers-form" aria-label="Add blocker recipient" onSubmit={event=>{
        event.preventDefault()
        if(memberId&&!change.isPending)change.mutate({id:memberId})
      }}>
        <label>Search members<input type="search" value={search} placeholder="Search by name"
          onChange={event=>{setSearch(event.target.value);setMemberId('')}}/></label>
        <label>Member<select required value={memberId} onChange={event=>setMemberId(event.target.value)}>
          <option value="">{matches.length?'Select a member':'No matching members'}</option>
          {matches.map(person=><option key={person.id} value={person.id}>{person.name}</option>)}
        </select></label>
        <button type="submit" className="teams-button primary" disabled={!memberId||change.isPending}>Add recipient</button>
      </form>}
      {!directory.data.recipients.length?<p className="teams-empty compact">No shortlist yet. People can tag any eligible workspace member until you add a recipient.</p>:
        <ul style={{listStyle:'none',margin:0,padding:0}}>{directory.data.recipients.map(person=>
          <li key={person.id} className="watchers-header">
            <div><strong>{person.name}</strong>{!person.available&&<p>Unavailable: this member is inactive or cannot use Inbox.</p>}</div>
            <button type="button" className="teams-button subtle" aria-label={'Remove '+person.name+' from blocker recipients'}
              disabled={change.isPending} onClick={()=>change.mutate({id:person.id,remove:true})}>Remove</button>
          </li>)}</ul>}
      {change.error&&<p role="alert">{getApiError(change.error,'Could not update blocker recipients.')}</p>}
    </>}
  </section></div>
}
