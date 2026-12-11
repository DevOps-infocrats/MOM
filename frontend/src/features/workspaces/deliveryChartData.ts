export type ChartPerson = { id: string; name: string; score: number | null; scored: number }
export type ChartTask = { id: string; created_at?: string; due_at: string | null; completed_at: string | null; people: { id: string; roles: string[] }[] }
export type ChartCommitment = { member_id: string; score: number | null; handoff_at: string | null }
export type Period = 'week' | 'month'
export const TARGET = 90
const DAY = 86400000
const when = (value?: string | null) => value ? Date.parse(value) : NaN
export const mean = (values: number[]) => values.length ? values.reduce((sum,v)=>sum+v,0)/values.length : null
const percent = (n: number, total: number) => total ? n / total * 100 : null
export const ratingBand = (value: number | null) => value===null?'unrated':value>=80?'high':value>=60?'medium':'low'
export const ratingLabel = (value: number | null) => value===null?'Not scored':new Intl.NumberFormat(undefined,{maximumFractionDigits:1}).format(value)+' / 100'
export const percentLabel = (value: number | null) => value===null?'No eligible tasks':Number(value.toFixed(1))+'%'

export function chartData(people: ChartPerson[], tasks: ChartTask[], commitments: ChartCommitment[], asOf: number, grouping: Period) {
  const since = asOf - 90*DAY
  const membership = new Set(people.map(person=>person.id))
  const seen = new Set<string>()
  const taskRows = tasks.flatMap(task=>{
    const scheduled = when(task.due_at ?? task.created_at)
    const completed = when(task.completed_at)
    // Count early completions when they happened. Also include recently finished work
    // whose original cohort is outside the reporting window.
    const completedInWindow = completed >= since && completed <= asOf
    const cohort = completedInWindow && (!Number.isFinite(scheduled) || scheduled < since || completed < scheduled)
      ? completed : scheduled
    if(!Number.isFinite(cohort) || cohort<since || cohort>asOf) return []
    const assignees = task.people.filter(p=>membership.has(p.id) && p.roles.some(role=>role.toLowerCase()==='assignee'))
    const uniqueAssignees = assignees.filter(p=>{
      const key = p.id+'|'+task.id
      if(seen.has(key))return false
      seen.add(key)
      return true
    })
    return uniqueAssignees.length ? [{cohort, completed, assignees:uniqueAssignees.map(p=>p.id)}] : []
  })
  const counts = new Map<string,{done:number,total:number}>()
  for(const row of taskRows) for(const id of row.assignees){
    const tally=counts.get(id)??{done:0,total:0}
    tally.total++
    if(row.completed<=asOf)tally.done++
    counts.set(id,tally)
  }
  const employees = people.map(person=>{
    const {done,total}=counts.get(person.id)??{done:0,total:0}
    return {...person, done,total,completion:percent(done,total),rating:person.score===null?null:person.score}
  }).sort((a,b)=>(b.completion??-1)-(a.completion??-1)||a.name.localeCompare(b.name))

  const date = new Date(since)
  date.setUTCHours(0,0,0,0)
  if(grouping==='month') date.setUTCDate(1)
  else date.setUTCDate(date.getUTCDate()-((date.getUTCDay()+6)%7))
  const buckets: {date: string; completion: number|null; rating: number|null; done: number; total: number; scored: number}[] = []
  const records = commitments.flatMap(commitment=>{
    const time=when(commitment.handoff_at)
    return membership.has(commitment.member_id)&&commitment.score!==null&&time>=since&&time<=asOf
      ? [{time, rating:commitment.score}] : []
  })
  while(date.getTime()<=asOf) {
    const start=date.getTime()
    if(grouping==='month') date.setUTCMonth(date.getUTCMonth()+1)
    else date.setUTCDate(date.getUTCDate()+7)
    const next=date.getTime()
    const end=Math.min(next-1,asOf)
    const cohort=taskRows.filter(row=>row.cohort>=start&&row.cohort<next)
    const done=cohort.filter(row=>row.completed<=end).length
    const ratings=records.filter(row=>row.time>=start&&row.time<next).map(row=>row.rating)
    buckets.push({date:new Date(Math.max(start,since)).toISOString(),done,total:cohort.length,completion:percent(done,cohort.length),
      rating:ratings.length>=5?mean(ratings):null,scored:ratings.length})
  }
  return {employees,buckets}
}
