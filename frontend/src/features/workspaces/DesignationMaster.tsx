import { useId, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getApiError } from '../../core/api/http'
import { workspaceApi, type Workspace, type WorkspaceDesignation } from './workspaceService'
import './DesignationMaster.css'

export function DesignationField({workspaceId,value,onChange,required=false,disabled=false,label='Designation'}:{
 workspaceId:string;value:string;onChange:(label:string,id:string|null)=>void;required?:boolean;disabled?:boolean;label?:string
}){
 const id=useId()
 const catalog=useQuery({queryKey:['workspace-designations',workspaceId,'active'],queryFn:()=>workspaceApi.designations(workspaceId)})
 const options=catalog.data||[]
 const picked=options.find(item=>item.name===value)
 return <label className="designation-field">{label}
  <select aria-label={label} value={picked?.id||(value?'legacy':'')} aria-describedby={id} required={required} disabled={disabled||catalog.isLoading} onChange={event=>{
    const option=options.find(item=>item.id===event.target.value)
    if(event.target.value!=='legacy')onChange(option?.name||'',option?.id||null)
  }}>
   <option value="">{required?'Select a designation':'No designation'}</option>
   {value&&!picked&&<option value="legacy">{value} (existing)</option>}
   {options.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
  </select>
  <small id={id}>{catalog.isLoading?'Loading designations…':catalog.isError?'Could not load designations.':options.length===0?'No active designations. Add one in Settings → Designation Master.':'Designations describe jobs, not access privileges.'}</small>
 </label>
}

export default function DesignationMaster({workspace}:{workspace:Workspace}){
 const client=useQueryClient()
 const [name,setName]=useState('')
 const [editing,setEditing]=useState<string|null>(null)
 const [editedName,setEditedName]=useState('')
 const [message,setMessage]=useState('')
 const [error,setError]=useState('')
 const catalog=useQuery({queryKey:['workspace-designations',workspace.id,'all'],queryFn:()=>workspaceApi.designations(workspace.id,true)})
 const write=useMutation({
   mutationFn:({id,changes}:{id?:string;changes:Partial<Pick<WorkspaceDesignation,'name'|'is_active'>>})=>
     id?workspaceApi.updateDesignation(workspace.id,id,changes):workspaceApi.createDesignation(workspace.id,changes.name||''),
   onSuccess:async(row,request)=>{await client.invalidateQueries({queryKey:['workspace-designations',workspace.id]});if(!request.id)setName('');setEditing(null);setMessage(row.is_active?'Designation saved.':'Designation archived.');},
   onError:err=>setError(getApiError(err,'Could not save the designation.')),
 })
 const save=(changes:Partial<Pick<WorkspaceDesignation,'name'|'is_active'>>,id?:string)=>{
  setError('');setMessage('');write.mutate({id,changes})
 }
 return <section className="designation-master" aria-labelledby="designation-title">
  <header><h2 id="designation-title">Designation Master</h2><p>Manage the job titles available when inviting or updating a member in {workspace.name}. A designation does not grant permissions.</p></header>
  <form className="designation-form" onSubmit={event=>{event.preventDefault();if(name.trim())save({name:name.trim()})}}>
   <label>New designation<input required maxLength={120} placeholder="e.g. Project Coordinator" value={name} onChange={event=>setName(event.target.value)} /></label>
   <button type="submit" className="designation-primary" disabled={!name.trim()||write.isPending}>Add designation</button>
  </form>
  <p className="designation-help">Renaming or archiving a designation changes future choices only. Existing member titles and pending invitations are not rewritten.</p>
  {message&&<p role="status" className="designation-help">{message}</p>}
  {error&&<p role="alert" className="designation-error">{error}</p>}
  {catalog.isLoading&&<p role="status">Loading designations…</p>}
  {catalog.isError&&<p role="alert">Could not load designations. <button type="button" onClick={()=>void catalog.refetch()}>Retry</button></p>}
  {catalog.isSuccess&&!catalog.data.length&&<p className="designation-empty">No designations yet. Add your first job title above.</p>}
  {!!catalog.data?.length&&<ul className="designation-list">{catalog.data.map(row=><li key={row.id}>
   {editing===row.id?<form className="designation-form" onSubmit={event=>{event.preventDefault();if(editedName.trim())save({name:editedName.trim()},row.id)}}>
    <label>Designation name<input autoFocus required maxLength={120} value={editedName} onChange={event=>setEditedName(event.target.value)} /></label>
    <button type="submit" className="designation-primary" disabled={!editedName.trim()||write.isPending}>Save name</button><button type="button" disabled={write.isPending} onClick={()=>setEditing(null)}>Cancel</button>
   </form>:<><div><strong>{row.name}</strong><small>{row.is_active?'Active':'Archived'}</small></div><div className="designation-row-actions">
    <button type="button" aria-label={'Rename '+row.name} disabled={write.isPending} onClick={()=>{setError('');setEditing(row.id);setEditedName(row.name)}}>Rename</button>
    <button type="button" aria-label={(row.is_active?'Archive ':'Restore ')+row.name} disabled={write.isPending} onClick={()=>save({is_active:!row.is_active},row.id)}>{row.is_active?'Archive':'Restore'}</button>
   </div></>}
  </li>)}</ul>}
 </section>
}
