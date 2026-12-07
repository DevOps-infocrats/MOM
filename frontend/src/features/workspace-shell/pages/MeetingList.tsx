import { CalendarDays, ChevronRight, FileText } from 'lucide-react'
import type { Meeting } from '../../home/homeService'

export type MeetingTab = 'Upcoming'|'Past'|'Drafts'
export const meetingStatus=(m:Meeting)=>{
  if(m.mom_status==='DRAFT')return 'Draft'
  if(m.mom_status==='ARCHIVED')return 'Archived'
  if(m.mom_status==='PUBLISHED'||Date.parse(m.ends_at)<Date.now())return 'Completed'
  if(m.mom_status==='IN_PROGRESS'||Date.parse(m.starts_at)<=Date.now())return 'In progress'
  return 'Scheduled'
}
export const meetingTab=(m:Meeting):MeetingTab=>m.mom_status==='DRAFT'?'Drafts':(Date.parse(m.ends_at)<Date.now()||['ARCHIVED','PUBLISHED'].includes(m.mom_status))?'Past':'Upcoming'
const localDay=(date:Date)=>new Date(date.getFullYear(),date.getMonth(),date.getDate())
const dayShift=(date:Date,days:number)=>new Date(date.getFullYear(),date.getMonth(),date.getDate()+days)
export function formatMeetingTime(value:string,zone?:string) {
  return new Date(value).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short',timeZone:zone||undefined})
}
function group(value:string) {
  const today=localDay(new Date())
  const other=localDay(new Date(value))
  if(+other===+today)return 'Today'
  if(+other===+dayShift(today,1))return 'Tomorrow'
  const monday=dayShift(today,-((today.getDay()+6)%7))
  if(other<monday)return 'Earlier'
  if(other<dayShift(monday,7))return 'This week'
  return 'Later'
}
export function MeetingList({items,tab,selected,onSelect}:{items:Meeting[];tab:MeetingTab;selected:string;onSelect:(id:string)=>void}) {
  return <aside className="mom-list" aria-label={tab+' meetings'}>
    <div className="mom-list-title"><b>{tab} meetings</b><span>{items.length}</span></div>
    {!items.length&&<div className="mom-empty"><FileText size={23}/><p>No {tab.toLowerCase()} meetings match your filters.</p></div>}
    {['Today','Tomorrow','This week','Later','Earlier'].map(label=>{
      const rows=items.filter(item=>group(item.starts_at)===label)
      return rows.length>0&&<section className="meeting-list-group" key={label}><h3>{label}</h3>
        {rows.map(item=><button type="button" key={item.id} className={`mom-meeting-link ${item.id===selected?'active':''}`} aria-pressed={item.id===selected} onClick={()=>onSelect(item.id)}>
        <CalendarDays size={16}/><span><b>{item.title}</b><small>{formatMeetingTime(item.starts_at,item.time_zone)} · {meetingStatus(item)}</small></span><ChevronRight size={15}/></button>)}</section>
    })}
  </aside>
}
