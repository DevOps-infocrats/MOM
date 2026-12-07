import { useId, useRef, useState } from 'react'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import { Plus, X } from 'lucide-react'
import { toast } from 'sonner'
import ProjectDialog from '../../project-planning/ProjectDialog'
import { projectApi } from '../../project-planning/projectService'
import { homeApi, type Meeting, type MeetingAttendee, type MeetingTemplate } from '../../home/homeService'
import type { WorkspaceMember } from '../../workspaces/workspaceService'

const templates: Record<MeetingTemplate,string> = {BLANK:'Blank',WEEKLY_REVIEW:'Weekly review',STANDUP:'Standup',RETROSPECTIVE:'Retrospective',ONE_ON_ONE:'1:1',CLIENT_CALL:'Client call'}
const schema = z.object({
  title:z.string().trim().min(1,'Enter a title.').max(200),
  date:z.string().min(1,'Select a date.'),
  time:z.string().min(1,'Select a start time.'),
  duration:z.string().refine(value=>/^\d+$/.test(value)&&Number(value)>=5&&Number(value)<=1440,'Use 5 to 1,440 minutes.'),
  project:z.string(),
  location:z.string().trim().max(2048),
  template:z.enum(['BLANK','WEEKLY_REVIEW','STANDUP','RETROSPECTIVE','ONE_ON_ONE','CLIENT_CALL']),
  sharing:z.enum(['WORKSPACE','ATTENDEES']),
}).superRefine(({date,time},ctx)=>{
  if(date&&time&&!localStart(date,time)) ctx.addIssue({code:'custom',path:['time'],message:'This time does not exist on the selected date.'})
})
type Form = z.infer<typeof schema>
const pad = (n:number)=>String(n).padStart(2,'0')
const localDate = (d:Date)=>[d.getFullYear(),pad(d.getMonth()+1),pad(d.getDate())].join('-')
const localTime = (d:Date)=>[pad(d.getHours()),pad(d.getMinutes())].join(':')
const localStart = (date:string,time:string)=>{
  const result=new Date(date+'T'+time)
  return Number.isFinite(result.getTime())&&localDate(result)===date&&localTime(result)===time?result:undefined
}
const templateTopics: Record<MeetingTemplate,string[]> = {
  BLANK:[], WEEKLY_REVIEW:['Progress since last week','Blockers and risks','Priorities for next week'],
  STANDUP:['What changed yesterday?','What is planned today?','What is blocked?'],
  RETROSPECTIVE:['What worked?','What could improve?','Experiments and follow-ups'],
  ONE_ON_ONE:['Check-in','Topics and feedback','Next steps'],
  CLIENT_CALL:['Objectives','Discussion and decisions','Next steps'],
}
const emailSchema=z.email()
export default function MeetingFormModal({workspaceId,workspaceName,mode,initial,members,teamsConnected,close,saved}:{workspaceId:string;workspaceName:string;mode:'create'|'edit'|'duplicate';initial?:Meeting;members:WorkspaceMember[];teamsConnected:boolean;close:()=>void;saved:(m:Meeting)=>void}) {
  const startInitial=initial?new Date(initial.starts_at):null
  const durationInitial=initial?Math.max(5,Math.round((Date.parse(initial.ends_at)-Date.parse(initial.starts_at))/60000)):30
  const legacy=(initial?.participants||[]).flatMap(email=>emailSchema.safeParse(email).success?[{email,role:'REQUIRED' as const}]:[])
  const [attendees,setAttendees]=useState<MeetingAttendee[]>(initial?.attendees?.length?initial.attendees:legacy)
  const [query,setQuery]=useState('')
  const [email,setEmail]=useState('')
  const [emailError,setEmailError]=useState('')
  const [custom,setCustom]=useState(![30,45,60].includes(durationInitial))
  const [teams,setTeams]=useState(mode==='create'&&teamsConnected)
  const [capture,setCapture]=useState(!!initial?.capture_teams_notes)
  const [failed,setFailed]=useState('')
  const remoteKey=useRef(crypto.randomUUID())
  const notices=useId()
  const projects=useQuery({queryKey:['meeting-projects',workspaceId],queryFn:async ()=>{
    const rows=[] as Awaited<ReturnType<typeof projectApi.projects>>['results']
    let cursor:string|undefined=undefined
    do { const chunk=await projectApi.projects(workspaceId,{cursor});rows.push(...chunk.results);cursor=chunk.next_cursor||undefined } while(cursor)
    return rows
  }})
  const form=useForm<Form>({resolver:zodResolver(schema),mode:'onChange',defaultValues:{
    title:(mode==='duplicate'?'Copy of ':'')+(initial?.title||''),date:startInitial?localDate(startInitial):'',time:startInitial?localTime(startInitial):'',
    duration:String(durationInitial),project:initial?.project_id||'',location:initial?.location_or_link||'',template:initial?.template||'BLANK',sharing:initial?.sharing||'WORKSPACE',
  }})
  const values=form.watch()
  const start=values.date&&values.time?localStart(values.date,values.time):undefined
  const end=start&&Number(values.duration)>0&&Number(values.duration)<=1440?new Date(start.getTime()+Number(values.duration)*60000):undefined
  const zone=Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC'
  const draft=mode==='edit'&&initial?.mom_status==='DRAFT'
  const mutation=useMutation({mutationFn:async ({values,asDraft}:{values:Form;asDraft:boolean})=>{
    const starts=localStart(values.date,values.time)!
    const payload={title:values.title,starts_at:starts.toISOString(),ends_at:new Date(+starts+Number(values.duration)*60000).toISOString(),
      time_zone:zone,location_or_link:values.location,project_id:values.project||null,template:values.template,sharing:capture&&((teams&&!asDraft)||!!initial?.teams_event_id)?'ATTENDEES' as const:values.sharing,attendees,
      capture_teams_notes:capture&&((teams&&!asDraft)||!!initial?.teams_event_id),
      ...(mode!=='edit'||draft?{mom_status:asDraft?'DRAFT' as const:'PREPARING' as const}:{})}
    if(mode==='edit'&&initial) {
      return homeApi.updateMeeting({id:initial.id,...payload})
    }
    if(teams&&!asDraft)return homeApi.scheduleTeamsMeeting({...payload,
      participants:attendees.map(item=>item.email),idempotency_key:remoteKey.current,
    })
    return homeApi.saveMeeting(payload)
  },onSuccess:async meeting=>{
    const topics=mode==='duplicate'&&initial?initial.agenda_items.map(item=>item.title):templateTopics[values.template]
    if(mode!=='edit'&&topics.length) {
      const result=await Promise.allSettled(topics.map((title,position)=>homeApi.saveAgendaItem({meeting:meeting.id,title,position})))
      if(result.some(item=>item.status==='rejected')) toast.error('The meeting was saved, but some agenda topics could not be added.')
    }
    saved(meeting)
  },onError:error=>{
    const response=isAxiosError<Record<string,unknown>>(error)?error.response?.data:undefined
    const details=response&&Object.values(response).flat().find(value=>typeof value==='string')
    setFailed(typeof details==='string'?details:'Could not save the meeting. Check your connection and access, then retry.')
  }})
  function add(person:MeetingAttendee) {
    if(attendees.some(item=>item.email.toLowerCase()===person.email.toLowerCase())){setEmailError('This attendee is already added.');return}
    if(attendees.length>=100){setEmailError('You can add up to 100 attendees.');return}
    setAttendees([...attendees,person]);setEmail('');setQuery('');setEmailError('')
  }
  function save(asDraft:boolean) {
    if(email.trim()) {setEmailError('Add this email or clear it before saving.');return}
    setFailed('')
    void form.handleSubmit(values=>mutation.mutate({values,asDraft}))()
  }
  const errorFor=(key:'title'|'date'|'time'|'duration')=>form.formState.errors[key]?.message
  const available=members.filter(member=>member.state==='ACTIVE'&&!!member.email&&!attendees.some(item=>item.email.toLowerCase()===member.email.toLowerCase())&&`${member.full_name} ${member.email}`.toLowerCase().includes(query.trim().toLowerCase()))
  return <ProjectDialog title={mode==='edit'?'Edit meeting':mode==='duplicate'?'Duplicate meeting':'New meeting'} busy={mutation.isPending} close={close}>
    <form className="meeting-modal-form" noValidate onSubmit={event=>{event.preventDefault();save(false)}}>
      <div className="meeting-modal-body">
<fieldset disabled={mutation.isPending}>
        <label className="meeting-wide">Title *<input autoFocus aria-label="Title *" {...form.register('title')} required aria-invalid={!!errorFor('title')} aria-describedby={errorFor('title')?notices+'-title':undefined} placeholder="e.g. Weekly project review"/>{errorFor('title')&&<small className="meeting-error" id={notices+'-title'}>{errorFor('title')}</small>}</label>
        <label>Date *<input type="date" aria-label="Date *" {...form.register('date')} required aria-invalid={!!errorFor('date')} aria-describedby={errorFor('date')?notices+'-date':undefined}/>{errorFor('date')&&<small className="meeting-error" id={notices+'-date'}>{errorFor('date')}</small>}</label>
        <label>Start time *<input type="time" aria-label="Start time *" {...form.register('time')} required aria-invalid={!!errorFor('time')} aria-describedby={errorFor('time')?notices+'-time':undefined}/>{errorFor('time')&&<small className="meeting-error" id={notices+'-time'}>{errorFor('time')}</small>}</label>
        <label>Duration<select value={custom?'custom':values.duration} onChange={event=>{setCustom(event.target.value==='custom');form.setValue('duration',event.target.value==='custom'?'90':event.target.value,{shouldValidate:true})}}><option value="30">30 min</option><option value="45">45 min</option><option value="60">1 hr</option><option value="custom">Custom</option></select></label>
        {custom&&<label>Custom duration in minutes<input type="number" min={5} max={1440} {...form.register('duration')} aria-invalid={!!errorFor('duration')} aria-describedby={errorFor('duration')?notices+'-duration':undefined}/>{errorFor('duration')&&<small className="meeting-error" id={notices+'-duration'}>{errorFor('duration')}</small>}</label>}
        <p className="meeting-time-hint" aria-live="polite">{end?'Ends '+end.toLocaleString(undefined,{dateStyle:localDate(end)!==values.date?'medium':undefined,timeStyle:'short'})+' Â· ':''}{zone}{start&&+start<Date.now()&&<strong> Â· Start is in the past</strong>}</p>
        <label>Workspace<input value={workspaceName} readOnly/></label>
        <label>Project<select {...form.register('project')}><option value="">No project</option>{initial?.project_id&&!projects.data?.some(item=>item.id===initial.project_id)&&<option value={initial.project_id}>Existing project</option>}{projects.data?.map(item=><option value={item.id} key={item.id}>{item.name}</option>)}</select>{projects.isError&&<button type="button" onClick={()=>void projects.refetch()}>Retry projects</button>}</label>
        <label className="meeting-wide">Meeting link or location<input {...form.register('location')} maxLength={2048} placeholder="https://â€¦ or a room name"/></label>
        <label>Template<select {...form.register('template')}>{Object.entries(templates).map(([key,name])=><option key={key} value={key}>{name}</option>)}</select></label>
        <label>Sharing<select {...form.register('sharing')}><option value="WORKSPACE">Workspace</option><option value="ATTENDEES">Attendees only</option></select></label>
      </fieldset>
      <section className="meeting-attendee-picker" aria-label="Attendees">
        <h3>Attendees <span>{attendees.length}</span></h3>
        <ul>{attendees.map(person=><li key={person.email}><span className="meeting-avatar" aria-hidden>{(person.name||person.email).slice(0,2).toUpperCase()}</span><span>{person.name||person.email}</span>
          <select disabled={mutation.isPending} aria-label={`Role for ${person.name||person.email}`} value={person.role} onChange={e=>setAttendees(attendees.map(item=>item.email===person.email?{...item,role:e.target.value as MeetingAttendee['role']}:item))}><option value="REQUIRED">Required</option><option value="OPTIONAL">Optional</option></select>
          <button type="button" disabled={mutation.isPending} aria-label={`Remove ${person.name||person.email}`} onClick={()=>setAttendees(attendees.filter(item=>item.email!==person.email))}><X size={15}/></button></li>)}</ul>
        <label>Find a workspace member<input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Name or email"/></label>
        {query.trim()&&<div className="meeting-attendee-results">{available.slice(0,12).map(member=><button type="button" key={member.user_id} disabled={mutation.isPending} onClick={()=>add({user_id:member.user_id,name:member.full_name,email:member.email,role:'REQUIRED'})}><Plus size={14}/>{member.full_name||member.email}</button>)}{!available.length&&<p>No matching members.</p>}</div>}
        <div className="meeting-email-row"><label>External email<input type="email" value={email} onChange={e=>{setEmail(e.target.value);setEmailError('')}} aria-invalid={!!emailError} aria-describedby={emailError?notices+'-email':undefined} placeholder="name@example.com" onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();if(emailSchema.safeParse(email.trim()).success)add({email:email.trim(),role:'REQUIRED'});else setEmailError('Enter a valid email address.')}}}/></label>
          <button type="button" disabled={mutation.isPending} onClick={()=>emailSchema.safeParse(email.trim()).success?add({email:email.trim(),role:'REQUIRED'}):setEmailError('Enter a valid email address.')}>Add email</button></div>
        {emailError&&<p id={notices+'-email'} className="meeting-error" role="alert">{emailError}</p>}
      </section>
      {mode==='create'&&teamsConnected&&<label className="mom-teams-toggle"><input type="checkbox" checked={teams} onChange={event=>setTeams(event.target.checked)}/> Schedule in Microsoft Teams</label>}
      {(teams||!!initial?.teams_event_id)&&<div><label className="mom-teams-toggle"><input type="checkbox" checked={capture} disabled={mutation.isPending} onChange={event=>{setCapture(event.target.checked);if(event.target.checked)form.setValue('sharing','ATTENDEES')}}/> Capture â€œnote itâ€ points after Teams transcription</label><p className="meeting-time-hint">Tell attendees before transcribing. Only captured points are saved, and this option restricts the meeting to attendees in Workboard.</p></div>}
      {!form.formState.isValid&&<p className="meeting-time-hint" id={notices+'-required'}>Required: title, date, and a valid start time and duration.</p>}
      {failed&&<p role="alert" className="meeting-error">{failed}</p>}
      </div>
<footer><button type="button" className="mom-secondary" disabled={mutation.isPending} onClick={close}>Cancel</button>{mode!=='edit'||draft?<button type="button" className="mom-secondary" disabled={mutation.isPending} onClick={()=>save(true)}>Save as draft</button>:null}
        <button className="mom-primary" disabled={mutation.isPending} aria-describedby={!form.formState.isValid?notices+'-required':undefined}>{mutation.isPending?'Savingâ€¦':mode==='edit'&&!draft?'Save changes':teams?'Schedule in Teams':'Create meeting'}</button></footer>
    </form>
  </ProjectDialog>
}
