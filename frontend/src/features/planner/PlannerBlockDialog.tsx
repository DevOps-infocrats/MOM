import { useLayoutEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { getApiError } from '../../core/api/http'
import { plannerApi, type PlanTask, type PlannerDay, type WorkBlock } from './plannerService'
import { clock, dueLabel, localFormTime } from './plannerDates'

export type PlannerDraft={date:string;task?:PlanTask;block?:WorkBlock;initialStart?:string}

export default function PlannerBlockDialog({draft,workspace,zone,days,onClose,onSaved,onStale}:{
  draft:PlannerDraft;workspace:string;zone:string;days:PlannerDay[];onClose:()=>void;onSaved:(date:string)=>void;onStale:()=>void;
}) {
  const ref=useRef<HTMLDialogElement>(null)
  const key=useRef(crypto.randomUUID())
  const [date,setDate]=useState(draft.date)
  const [start,setStart]=useState(draft.initialStart||'09:00')
  const [minutes,setMinutes]=useState(String(draft.block?Math.round((Date.parse(draft.block.ends_at)-Date.parse(draft.block.starts_at))/60000):Math.min(120,Math.max(15,draft.task?.remaining_minutes||30))))
  const [name,setName]=useState(draft.block?.kind==='FOCUS'?draft.block.title:'')
  const [saving,setSaving]=useState(false)
  const [stale,setStale]=useState(false)
  const [error,setError]=useState('')
  const focus=!draft.task&&(!draft.block||draft.block.kind==='FOCUS')
  const dateSlots=days.find(day=>day.date===date)?.free_slots.filter(value=>(Date.parse(value.ends_at)-Date.parse(value.starts_at))>=Number(minutes)*60000)||[]

  useLayoutEffect(()=>{
    const dialog=ref.current!
    const previous=document.activeElement as HTMLElement|null
    const overflow=document.body.style.overflow
    document.body.style.overflow='hidden'
    dialog.showModal()
    return ()=>{dialog.close();document.body.style.overflow=overflow;previous?.focus({preventScroll:true})}
  },[])
  return <dialog ref={ref} className="planner-dialog" aria-labelledby="planner-dialog-title" onCancel={event=>{event.preventDefault();if(!saving)onClose()}}>
    <form onSubmit={async event=>{
      event.preventDefault()
      if(saving||stale)return
      setSaving(true);setError('')
      try{
        const payload={local_start:date+'T'+start,duration_minutes:Number(minutes),...(focus?{label:name.trim()}:{})}
        if(draft.block)await plannerApi.edit(workspace,draft.block.id,{...payload,version:draft.block.version})
        else await plannerApi.create(workspace,{...payload,task_id:draft.task?.id,client_request_id:key.current})
        onSaved(date)
      }catch(err){
        const reason=(err as {response?:{data?:{code?:string}}}).response?.data?.code
        if(reason==='STALE_VERSION'){setStale(true);onStale()}
        setError(getApiError(err,'Could not save this block.'))
      }finally{setSaving(false)}
    }}>
      <header><div><h2 id="planner-dialog-title">{draft.block?'Move work block':focus?'New focus block':'Schedule task'}</h2>
        {!focus&&<p>{draft.task?.title||draft.block?.title}</p>}</div><button type="button" aria-label="Close block dialog" disabled={saving} onClick={onClose}><X size={18}/></button></header>
      {!focus&&<p className="planner-rule">{draft.task?.due_at?'Deadline: '+dueLabel(draft.task.due_at,zone)+'. ':''}Changing the block does not change the task deadline.</p>}
      {draft.task?.due_at&&date+'T'+start>=localFormTime(draft.task.due_at,zone)&&<p className="planner-alert">This block starts at or after the task deadline.</p>}
      <fieldset disabled={saving}>
        {focus&&<label>Focus block name<input required maxLength={120} value={name} onChange={event=>setName(event.target.value)} placeholder="What will you work on?"/></label>}
        <div className="planner-dialog-fields">
          <label>Date<input required type="date" value={date} onChange={event=>setDate(event.target.value)}/></label>
          <label>Start time<input required type="time" value={start} onChange={event=>setStart(event.target.value)}/></label>
          <label>Duration (minutes)<input required type="number" min={15} max={480} value={minutes} onChange={event=>setMinutes(event.target.value)}/></label>
        </div>
        <small>Workspace time zone: {zone}</small>
        {dateSlots.length>0&&<div className="planner-slot-buttons"><small>Free slots that fit</small>{dateSlots.slice(0,4).map(slot=><button type="button" key={slot.starts_at} onClick={()=>setStart(localFormTime(slot.starts_at,zone).slice(11))}>{clock(slot.starts_at,zone)}</button>)}</div>}
      </fieldset>
      {error&&<p role="alert" className="planner-alert">{error}</p>}
      <footer><button type="button" disabled={saving} onClick={onClose}>Cancel</button><button type="submit" className="planner-primary" disabled={saving||stale}>{saving?'Saving…':'Save block'}</button></footer>
    </form>
  </dialog>
}
