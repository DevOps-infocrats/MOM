import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CircleAlert, Ellipsis, Plus, X } from 'lucide-react'
import { getApiError, http } from '../../../core/api/http'
import './TaskBlockers.css'

type Entry = { id: string; kind: 'REPLY'|'RESOLVED'|'REQUESTED'|'APPLIED'|'DECLINED'; body: string; author: string; days: number|null; previous_due_at: string|null; due_at: string|null; created_at: string }
type Blocker = { id: string; description: string; reporter: string; recipient: string; created_at: string; resolved_at: string|null; can_act: boolean; can_apply: boolean; pending: { days: number; reason: string; requester: string }|null; entries: Entry[] }
type Feed = { results: Blocker[]; open_count: number; due_at: string|null; time_zone: string }
type Preview = { due_at: string|null; base_date?: string|null; base_due_at?: string|null; proposed_due_at: string; days: number; time_zone: string; request_id: number|null }
type Person = { id: string; name: string }
type Action = { operation: 'reply'|'resolve'|'apply'|'request'|'approve'|'decline'|'preview'; days?: number; body?: string; expected_request_id?: number; base_date?: string; expected_due_at?: string|null; expected_proposed_due_at?: string }
type Result = { blocker: Blocker; due_at: string|null; schedule_buffer_days: number; schedule_changed: boolean }

type Props = {
  taskId: string
  workspaceId: string
  initialBlockerId?: string
  onDateChange?: (dueAt: string|null, bufferDays: number) => void
}
function displayDate(value: string|null, zone?: string) {
  return value ? new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium', timeStyle: 'short', timeZone: zone,
  }).format(new Date(value)) : 'Not set'
}

export function useTaskBlockers({taskId,workspaceId,initialBlockerId,onDateChange}: Props) {
  const [mode,setMode] = useState<'report'|'view'|null>(initialBlockerId?'view':null)
  const [selected,setSelected] = useState(initialBlockerId||'')
  const qc = useQueryClient()
  const endpoint = '/home/tasks/'+taskId+'/blockers/'
  const headers = {'X-Workspace-ID':workspaceId}
  const key = ['task-blockers',workspaceId,taskId]
  useEffect(()=>{
    setMode(initialBlockerId?'view':null)
    setSelected(initialBlockerId||'')
  },[taskId,workspaceId,initialBlockerId])
  const feed = useQuery({
    queryKey:[...key,initialBlockerId||''],
    enabled:Boolean(workspaceId && taskId),
    queryFn:async()=> (await http.get<Feed>(endpoint,{headers,params:initialBlockerId?{blocker:initialBlockerId}:undefined})).data,
    staleTime:15_000, retry:false, refetchInterval:mode==='view'?15_000:false,
  })
  const people = useQuery({
    queryKey:['task-blocker-people',workspaceId,taskId], enabled:mode==='report', staleTime:0, retry:false,
    queryFn:async()=> (await http.get<Person[]>(endpoint,{headers,params:{people:1}})).data,
  })
  const reconcile = (item: Blocker, schedule?: Result) => {
    qc.setQueryData<Feed>([...key,initialBlockerId||''],current=>{
      const known = current?.results || []
      const previous = known.find(blocker=>blocker.id===item.id)
      return {
        results:previous?known.map(blocker=>blocker.id===item.id?item:blocker):[item,...known],
        open_count:(current?.open_count||0)+(item.resolved_at?0:1)-(previous&&!previous.resolved_at?1:0),
        due_at:schedule?schedule.due_at:current?.due_at||null,
        time_zone:current?.time_zone||Intl.DateTimeFormat().resolvedOptions().timeZone,
      }
    })
    void qc.invalidateQueries({queryKey:key})
    void qc.invalidateQueries({queryKey:['home-inbox',workspaceId]})
    void qc.invalidateQueries({queryKey:['task-popup-activity',workspaceId,taskId]})
    void qc.invalidateQueries({queryKey:['home-task-schedule-revisions',taskId]})
    if(schedule?.schedule_changed)onDateChange?.(schedule.due_at,schedule.schedule_buffer_days)
  }
  const report = useMutation({
    mutationFn:async(payload:{description:string;recipient_id:string})=>(await http.post<Blocker>(endpoint,payload,{headers})).data,
    onSuccess:item=>{reconcile(item);setSelected(item.id);setMode('view')},
  })
  const perform = async (id: string, action: Action) => {
    const result = (await http.post<Result>(endpoint+id+'/',action,{headers})).data
    reconcile(result.blocker,result)
  }
  const preview = async (id:string,days?:number,baseDate?:string) =>
    (await http.post<Preview>(endpoint+id+'/',{operation:'preview',days,...(baseDate?{base_date:baseDate}:{})},{headers})).data
  return {
    mode,selected,feed,people,report,perform,preview,
    openReport:()=>{report.reset();setMode('report')},
    openView:()=>setMode('view'),
    select:setSelected,
    close:()=>setMode(null),
  }
}
type Controller = ReturnType<typeof useTaskBlockers>

export function TaskMoreActions({ controls, onFields }: { controls: Controller; onFields?: () => void }) {
  const details = useRef<HTMLDetailsElement>(null)
  const choose = (fn:()=>void) => {
    if(details.current)details.current.open=false
    details.current?.querySelector('summary')?.focus({preventScroll:true})
    fn()
  }
  return <details ref={details} className="task-blocker-menu"
    onBlur={event=>{if(!event.currentTarget.contains(event.relatedTarget))event.currentTarget.open=false}}
    onKeyDown={event=>{if(event.key==='Escape'&&details.current?.open){event.stopPropagation();event.preventDefault();choose(()=>{})}}}>
    <summary className="task-icon-button" aria-label="More task actions" title="More task actions"><Ellipsis size={19} aria-hidden="true"/></summary>
    <div className="task-blocker-menu-items" role="group" aria-label="Available task actions">
      {onFields&&<button type="button" onClick={()=>choose(onFields)}><Plus size={15} aria-hidden="true"/> Add field</button>}
      <button type="button" onClick={()=>choose(controls.openReport)}><CircleAlert size={15} aria-hidden="true"/> Report blocker</button>
      <button type="button" onClick={()=>choose(controls.openView)}>View blockers</button>
    </div>
  </details>
}

function ReportBlocker({ controls }: { controls: Controller }) {
  const modal = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const [description,setDescription] = useState('')
  const [recipient,setRecipient] = useState('')
  const [search,setSearch] = useState('')
  useLayoutEffect(()=>{
    const dialog = modal.current
    const opener = document.activeElement
    dialog?.showModal()
    dialog?.querySelector('textarea')?.focus()
    return ()=>{
      if(dialog?.open)dialog.close()
      if(opener instanceof HTMLElement&&opener.isConnected)opener.focus({preventScroll:true})
    }
  },[])
  const available = (controls.people.data||[]).filter(person=>person.name.toLowerCase().includes(search.trim().toLowerCase()))
  const chosen = controls.people.data?.find(person=>person.id===recipient)
  return <dialog ref={modal} className="task-blocker-modal" aria-labelledby={titleId}
    onCancel={event=>{event.preventDefault();event.stopPropagation();if(!controls.report.isPending)controls.close()}}
    onKeyDown={event=>{if(event.key==='Escape')event.stopPropagation()}}>
    <header><div><h2 id={titleId}>Report blocker</h2><p>Tag an eligible blocker recipient to notify them in Inbox.</p></div>
      <button type="button" aria-label="Close report blocker" className="tb-button" disabled={controls.report.isPending} onClick={controls.close}><X size={18}/></button></header>
    <form onSubmit={event=>{event.preventDefault();if(chosen&&description.trim())controls.report.mutate({description:description.trim(),recipient_id:chosen.id})}}>
      <label>What’s blocking this task?<textarea required rows={4} maxLength={3000} value={description} onChange={event=>setDescription(event.target.value)} placeholder="Describe what’s blocked and what help you need."/></label>
      <label>Find a person<input type="search" value={search} disabled={controls.report.isPending} onChange={event=>setSearch(event.target.value)} placeholder="Search names"
        onKeyDown={event=>{if(event.key==='Enter')event.preventDefault()}}/></label>
      {chosen&&<p className="tb-selected-person">Notify <strong>{chosen.name}</strong>
        <button type="button" className="tb-button" aria-label="Clear selected person" disabled={controls.report.isPending} onClick={()=>setRecipient('')}><X size={14} aria-hidden="true"/></button></p>}
      {controls.people.isSuccess&&available.length>0&&<div className="tb-person-results" role="group" aria-label="People you can notify">
        {available.map(person=><button type="button" key={person.id} className="tb-person-result" aria-pressed={recipient===person.id}
          disabled={controls.report.isPending} onClick={()=>setRecipient(person.id)}>{person.name}</button>)}
      </div>}
      {controls.people.isPending&&<p role="status">Loading people.</p>}
      {controls.people.isSuccess&&!available.length&&<p role="status">{search?'No matching people.':'No eligible blocker recipients can access this task and Inbox.'}</p>}
      {controls.people.isError&&<p role="alert">Couldn’t load eligible people. <button type="button" className="tb-button" onClick={()=>void controls.people.refetch()}>Retry</button></p>}
      {controls.report.error&&<p role="alert">{getApiError(controls.report.error,'Could not report the blocker.')}</p>}
      <footer><button type="button" className="tb-button" onClick={controls.close} disabled={controls.report.isPending}>Cancel</button>
        <button type="submit" className="tb-button tb-primary" disabled={!description.trim()||!chosen||controls.report.isPending}>{controls.report.isPending?'Reporting…':'Report & notify'}</button></footer>
    </form>
  </dialog>
}

const entryLabel = { REPLY:'replied', RESOLVED:'resolved the blocker', REQUESTED:'requested buffer days', APPLIED:'added buffer days', DECLINED:'declined the buffer request' }

function Thread({ item, controls, feed }: { item: Blocker; controls: Controller; feed: Feed }) {
  const [reply,setReply] = useState('')
  const [days,setDays] = useState('1')
  const [baseDate,setBaseDate] = useState('')
  const [reason,setReason] = useState('')
  const [formOpen,setFormOpen] = useState(false)
  const [estimate,setEstimate] = useState<Preview|null>(null)
  const [error,setError] = useState('')
  const [busy,setBusy] = useState(false)
  const pending = item.pending
  const change = async (action: Action) => {
    setBusy(true);setError('')
    try {
      await controls.perform(item.id,action)
      if(action.operation==='reply')setReply('')
      else {setFormOpen(false);setEstimate(null);setReason('')}
    } catch (err) {
      setError(getApiError(err,'Could not update the blocker.'))
      if(action.expected_proposed_due_at)setEstimate(null)
    } finally {setBusy(false)}
  }
  const preview = async () => {
    setBusy(true);setError('');setEstimate(null)
    try {setEstimate(await controls.preview(item.id,pending?undefined:Number(days),pending||feed.due_at?undefined:baseDate))}
    catch (err) {setError(getApiError(err,'Could not preview the new due date.'))}
    finally {setBusy(false)}
  }
  const confirm = () => {
    if(!estimate)return
    void change({operation:'approve',expected_request_id:estimate.request_id||undefined,
      expected_due_at:estimate.due_at,expected_proposed_due_at:estimate.proposed_due_at})
  }
  const canUpdate = Boolean(Number.isInteger(Number(days)) && Number(days)>=1 && Number(days)<=90 && (feed.due_at||baseDate))
  const updateBuffer = async () => {
    if(busy||!canUpdate||pending)return
    setBusy(true);setError('')
    try {
      // Calculate and validate against the latest calendar immediately before saving.
      const next = await controls.preview(item.id,Number(days),feed.due_at?undefined:baseDate)
      await controls.perform(item.id,{operation:item.can_apply?'apply':'request',days:next.days,
        ...(reason.trim()?{body:reason.trim()}:{}),...(next.base_date?{base_date:next.base_date}:{}),
        expected_due_at:next.due_at,expected_proposed_due_at:next.proposed_due_at})
      setFormOpen(false);setReason('');setDays('1');setBaseDate('')
    } catch (err) {
      setError(getApiError(err,'Could not update buffer days.'))
      void controls.feed.refetch()
    } finally {setBusy(false)}
  }
  return <article className="tb-thread">
    <header><strong>{item.resolved_at?'Resolved blocker':'Open blocker'}</strong><time dateTime={item.created_at}>{displayDate(item.created_at,feed.time_zone)}</time></header>
    <p className="tb-meta">Reported by {item.reporter} · Tagged {item.recipient}</p>
    <p className="tb-description">{item.description}</p>
    {!!item.entries.length&&<ol className="tb-history" aria-label="Blocker activity">{item.entries.map(entry=><li key={entry.id}>
      <div><strong>{entry.author}</strong> {entryLabel[entry.kind]}{entry.days? ' · '+entry.days+' business day'+(entry.days===1?'':'s'):''}</div>
      {entry.body&&<p>{entry.body}</p>}
      {entry.due_at&&<p>Due date: {displayDate(entry.previous_due_at,feed.time_zone)} → {displayDate(entry.due_at,feed.time_zone)}</p>}
    </li>)}</ol>}
    {pending&&<p className="tb-pending" role="status">Awaiting approval · {pending.requester} requested {pending.days} business day{pending.days===1?'':'s'}.</p>}
    {item.can_act&&<div className="tb-controls">
      <form className="tb-reply" onSubmit={event=>{event.preventDefault();if(reply.trim())void change({operation:'reply',body:reply.trim()})}}>
        <label>Reply<textarea rows={2} maxLength={3000} value={reply} onChange={event=>setReply(event.target.value)} placeholder="Write a reply…"/></label>
        <button type="submit" className="tb-button" disabled={busy||!reply.trim()}>Send reply</button>
      </form>
      <div className="tb-actions">
        {!pending&&<button type="button" className="tb-button" disabled={busy} aria-expanded={formOpen} onClick={()=>{setEstimate(null);setFormOpen(!formOpen)}}>Add buffer days</button>}
        {pending&&item.can_apply&&<><button type="button" className="tb-button" disabled={busy} onClick={()=>{setFormOpen(true);void preview()}}>Review buffer request</button>
          <button type="button" className="tb-button" disabled={busy} onClick={()=>void change({operation:'decline'})}>Decline</button></>}
        {!pending&&<button type="button" className="tb-button" disabled={busy} onClick={()=>void change({operation:'resolve'})}>Resolve blocker</button>}
      </div>
      {formOpen&&(!pending||item.can_apply)&&<section className="tb-buffer" aria-label="Schedule buffer">
        {pending ? <>
          <strong>Review buffer request</strong>
          {estimate&&<div className="tb-dates" role="status"><span>{estimate.due_at?'Current due date':'Starting target date'} <b>{displayDate(estimate.due_at||estimate.base_due_at||null,estimate.time_zone)}</b></span>
            <span>New due date <b>{displayDate(estimate.proposed_due_at,estimate.time_zone)}</b></span></div>}
          <div className="tb-actions"><button type="button" className="tb-button" disabled={busy} onClick={()=>{setFormOpen(false);setEstimate(null)}}>Cancel</button>
            {estimate&&<button type="button" className="tb-button tb-primary" disabled={busy} onClick={confirm}>Approve & update due date</button>}</div>
        </> : <form className="tb-buffer-form" onSubmit={event=>{event.preventDefault();void updateBuffer()}}>
          <label>Buffer days<input type="number" min="1" max="90" step="1" inputMode="numeric" value={days} disabled={busy} onChange={event=>setDays(event.target.value)}/></label>
          {!feed.due_at&&<label>Starting target date<input type="date" value={baseDate} disabled={busy} onChange={event=>setBaseDate(event.target.value)}/></label>}
          <label>Description (optional)<textarea rows={2} maxLength={3000} value={reason} disabled={busy} onChange={event=>setReason(event.target.value)}/></label>
          <div className="tb-actions"><button type="button" className="tb-button" onClick={()=>setFormOpen(false)} disabled={busy}>Cancel</button>
            <button type="submit" className="tb-button tb-primary" disabled={busy||!canUpdate}>{busy?'Updating…':item.can_apply?'Update':'Request update'}</button></div>
        </form>}
      </section>}
      {error&&<p role="alert">{error}</p>}
    </div>}
  </article>
}

export function TaskBlockerPanel({ controls }: { controls: Controller }) {
  const panel = useRef<HTMLElement>(null)
  const item = controls.feed.data?.results?.find(row=>row.id===controls.selected)
  useLayoutEffect(()=>{
    if(controls.mode==='view'){
      panel.current?.scrollIntoView?.({block:'nearest'})
      panel.current?.focus({preventScroll:true})
    }
  },[controls.mode,controls.selected])
  if(controls.mode==='report')return <ReportBlocker controls={controls}/>
  if(controls.mode!=='view')return null
  const data=controls.feed.data
  const selected=item||(!controls.selected?data?.results?.[0]:undefined)
  return <section className="task-blockers-panel" ref={panel} tabIndex={-1} aria-label="Task blockers">
    <header><div><h2>Blockers</h2>{data&&<small>{data.open_count} open</small>}</div>
      <button type="button" className="tb-button" aria-label="Close blockers" onClick={controls.close}><X size={17}/></button></header>
    {controls.feed.isPending&&<p role="status">Loading blockers…</p>}
    {controls.feed.isError&&<p role="alert">Couldn’t load blockers. <button type="button" className="tb-button" onClick={()=>void controls.feed.refetch()}>Retry</button></p>}
    {data&&!data.results.length&&<p>No blockers reported.</p>}
    {data&&data.results.length>1&&<label>Blocker<select value={selected?.id||''} onChange={event=>controls.select(event.target.value)}>
      {!selected&&<option value="">Choose a blocker</option>}
      {data.results.map(row=><option key={row.id} value={row.id}>{row.resolved_at?'Resolved':'Open'} · {row.description.slice(0,75)}</option>)}
    </select></label>}
    {data&&selected&&<Thread key={selected.id} item={selected} controls={controls} feed={data}/>}
    {data&&controls.selected&&!item&&<p role="status">That blocker is no longer available on this task.</p>}
  </section>
}

export function TaskBlockerBadge({controls}: {controls: Controller}) {
  const count = controls.feed.data?.open_count || 0
  return count>0 ? <button type="button" className="task-blocker-badge" onClick={controls.openView}>
    <CircleAlert size={14} aria-hidden="true"/> {count} open {count===1?'blocker':'blockers'}
  </button> : null
}
