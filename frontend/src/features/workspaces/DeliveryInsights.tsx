import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { http } from '../../core/api/http'
import type { Workspace } from './workspaceService'
import { ArrowLeft, BarChart3, CalendarDays, ChevronRight, ClipboardList, Clock3, LayoutGrid, List, Plus, Search, Users, X } from 'lucide-react'
import './DeliveryInsights.css'

type Task = { id: string; title: string; due_at: string | null; planned_minutes: number | null; assignees: string[]; reviewers: string[]; accountable: string | null }
type Person = { id: string; user_id: string; name: string }
type Role = 'ASSIGNEE' | 'ACCOUNTABLE' | 'REVIEWER'
type Profile = { id: string; name: string; scored: number; score: number | null; overdue: number; review: number; on_time: number; excused_minutes: number }
type Wait = { id: number; decision: 'PENDING' | 'APPROVED' | 'REJECTED'; reason: string; start: string; end: string | null; can_decide: boolean }
type Commitment = { id: number; task_id: string; task: string; member_id: string; member: string; role: string; label: string; original_due: string; scoring_due: string; planned_minutes: number; excused_minutes: number; late_minutes: number | null; score: number | null; state: string; mine: boolean; current_role: boolean; handoff_at: string | null; started_at: string | null; void_reason: string; waits: Wait[]; dependencies: {id: string; title: string; can_report: boolean; needs_review: boolean}[] }
type Data = { can_manage: boolean; tasks: Task[]; members: Person[]; commitments: Commitment[]; profiles: Profile[]; activity_tasks?: ActivityTask[] }
type NewCommitment = { task_id: string; member_id: string; role: Role; label: string; due_at: string; planned_minutes: number }
type Event = { id: number; action: string; wait_id?: number; predecessor_id?: string; reason?: string; blocked_from?: string }
const empty = { task: '', person: '', role: 'ASSIGNEE' as Role, label: '', due: '', minutes: '' }

function errorMessage(error: unknown): string {
  const data = (error as {response?: {data?: unknown}} | null)?.response?.data
  if (Array.isArray(data) && typeof data[0] === 'string') return data[0]
  if (data && typeof data === 'object') {
    for (const value of Object.values(data)) {
      if (typeof value === 'string') return value
      if (Array.isArray(value) && typeof value[0] === 'string') return value[0]
    }
  }
  return 'The request could not be completed. Please try again.'
}

function localInput(raw: string | null) {
  if (!raw) return ''
  const date = new Date(raw)
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}


type ActivityTask = {id: string; title: string; status: string; due_at: string | null; planned_minutes: number | null; actual_start_at: string | null; completed_at: string | null; people: {id: string; roles: string[]}[]}
type PersonTask = Omit<ActivityTask, 'people'> & {roles: string[]; records: Commitment[]}
type Layout = 'cards' | 'list'

function initials(name: string) {
  return name.trim().split(/\s+/).slice(0, 2).map(part => part.charAt(0).toUpperCase()).join('')
}
function stateTone(state: string) {
  return state === 'Overdue' ? 'danger' : state === 'Needs review' ? 'warn' : state === 'Scored' || state === 'Done' ? 'good' : 'neutral'
}
function readableStatus(status: string) {
  return status.toLowerCase().replaceAll('_', ' ').replace(/^./, char => char.toUpperCase())
}
function Dialog({id, title, children, close, busy = false}: {id: string; title: string; children: ReactNode; close: () => void; busy?: boolean}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const node = ref.current
    if (!node) return
    if (typeof node.showModal === 'function') node.showModal()
    else node.setAttribute('open', '')
    return () => { if (node.open && typeof node.close === 'function') node.close() }
  }, [])
  return <dialog ref={ref} className="delivery-modal" aria-labelledby={id}
    onCancel={e => {e.preventDefault(); if (!busy) close()}}>
    <div className="delivery-modal-header">
      <h2 id={id}>{title}</h2>
      <button type="button" className="delivery-icon-button" aria-label={'Close ' + title} onClick={close} disabled={busy}><X size={20}/></button>
    </div>
    {children}
  </dialog>
}

function Summary({icon, label, value}: {icon: ReactNode; label: string; value: string | number}) {
  return <div className="delivery-summary-tile"><span className="delivery-summary-icon" aria-hidden="true">{icon}</span><div><span>{label}</span><strong>{value}</strong></div></div>
}
function taskState(task: PersonTask) {
  const states = task.records.map(record => record.state)
  if (!states.length) return 'Not tracked'
  return ['Needs review','Overdue','In progress','Open','Scored','Excluded'].find(state => states.includes(state)) ?? states[0]
}

export default function DeliveryInsights({workspace, userId}: {workspace: Workspace; userId: string}) {
  const key = ['delivery-insights', workspace.id, userId]
  const route = '/workspaces/' + workspace.id + '/delivery-insights/'
  const client = useQueryClient()
  const query = useQuery({queryKey: key, queryFn: async () => (await http.get<Data>(route)).data, retry: false})
  const [draft, setDraft] = useState(empty)
  const [person, setPerson] = useState('')
  const directoryHeading = useRef<HTMLHeadingElement>(null)
  const focusDirectory = useRef(false)
  useEffect(() => { if (focusDirectory.current) { directoryHeading.current?.focus(); focusDirectory.current = false } }, [person])
  const [layout, setLayout] = useState<Layout>('cards')
  const [search, setSearch] = useState('')
  const [taskSearch, setTaskSearch] = useState('')
  const [taskId, setTaskId] = useState('')
  const [adding, setAdding] = useState(false)
  const [dialog, setDialog] = useState<{event: Event; title: string} | null>(null)
  const [reason, setReason] = useState('')
  const [blockedFrom, setBlockedFrom] = useState('')
  const [problem, setProblem] = useState('')
  const [notice, setNotice] = useState('')
  const create = useMutation({mutationFn: (input: NewCommitment) => http.post(route, input), onSuccess: async () => {
    setDraft(empty); setAdding(false); setNotice('Commitment added.'); await client.invalidateQueries({queryKey: key})
  }, onError: e => setProblem(errorMessage(e))})
  const event = useMutation({mutationFn: ({id, ...input}: Event) => http.post(route + id + '/events/', input), onSuccess: async () => {
    setDialog(null); setReason(''); setNotice('Delivery record updated.'); await client.invalidateQueries({queryKey: key})
  }, onError: e => setProblem(errorMessage(e))})
  function send(input: Event) {
    setProblem(''); setNotice(''); event.mutate(input)
  }
  function confirm(input: Event, title: string) {
    setProblem(''); setReason(''); setBlockedFrom(''); setDialog({event: input, title})
  }
  function submit(e: FormEvent) {
    e.preventDefault(); setProblem(''); setNotice('')
    create.mutate({task_id: draft.task, member_id: draft.person, role: draft.role, label: draft.label, due_at: new Date(draft.due).toISOString(), planned_minutes: Number(draft.minutes)})
  }
  const tz = workspace.time_zone ?? 'UTC'
  const dateFormat = new Intl.DateTimeFormat(undefined, {dateStyle: 'medium', timeStyle: 'short', timeZone: tz})
  const stamp = (raw: string | null) => raw ? dateFormat.format(new Date(raw)) : 'Not recorded'
  const data = query.isError ? undefined : query.data
  const task = data?.tasks.find(t => t.id === draft.task)
  const candidates = data?.members.filter(m => draft.role === 'ASSIGNEE' ? task?.assignees.includes(m.user_id) : draft.role === 'REVIEWER' ? task?.reviewers.includes(m.user_id) : task?.accountable === m.user_id)

  const profile = data?.profiles.find(p => p.id === person)
  const people = data?.profiles.filter(p => p.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())) ?? []
  const taskMap = new Map<string,Map<string,PersonTask>>()
  function taskGroup(memberId: string) {
    let group = taskMap.get(memberId)
    if (!group) { group = new Map(); taskMap.set(memberId, group) }
    return group
  }
  for (const {people: links, ...t} of data?.activity_tasks ?? []) {
    for (const link of links) taskGroup(link.id).set(t.id, {...t, roles: link.roles, records: []})
  }
  for (const c of data?.commitments ?? []) {
    const group = taskGroup(c.member_id)
    const id = c.task_id || c.task
    const t = group.get(id) ?? {id, title: c.task, status: '', due_at: null, planned_minutes: null, actual_start_at: null, completed_at: null, roles: [], records: []}
    if (!t.roles.includes(c.role)) t.roles = [...t.roles, c.role]
    t.records.push(c)
    group.set(id, t)
  }
  const personTasks = profile ? [...(taskMap.get(profile.id)?.values() ?? [])] : []
  const taskTerm = taskSearch.trim().toLocaleLowerCase()
  const tasks = personTasks.filter(t => (t.title + ' ' + t.roles.join(' ')).toLocaleLowerCase().includes(taskTerm))
    .sort((a, b) => a.title.localeCompare(b.title))
  const selectedTask = personTasks.find(t => t.id === taskId)
  function openPerson(id: string) { focusDirectory.current = true; setTaskSearch(''); setTaskId(''); setPerson(id) }
  function closeTask() { setTaskId(''); setProblem('') }

  return <main className="delivery-insights">
    <header className="delivery-hero">
      <div className="delivery-hero-copy"><p className="delivery-caption"><BarChart3 size={15}/> Teams / Performance</p>
        <h1>Performance Insights</h1>
        <p>See what each person is responsible for and what affects their score.</p>
      </div>
      {data?.can_manage && <button type="button" className="delivery-primary" onClick={() => {setProblem(''); setNotice(''); setAdding(true)}}><Plus size={17}/> Add commitment</button>}
    </header>
    {query.isPending && <div className="delivery-panel delivery-empty" role="status">Loading Performance Insights…</div>}
    {query.isError && <div className="delivery-panel delivery-empty"><p role="alert">{errorMessage(query.error)}</p><button onClick={() => void query.refetch()}>Try again</button></div>}
    {notice && <p className="delivery-notice" role="status">{notice}</p>}
    {problem && !dialog && !adding && !selectedTask && <p className="delivery-notice" role="alert">{problem}</p>}
    {data && <>
      {!profile && <div className="delivery-summary" aria-label="Performance overview">
        <Summary icon={<Users size={18}/>} label="People in view" value={data.profiles.length}/>
        <Summary icon={<ClipboardList size={18}/>} label="Commitments scored" value={data.profiles.reduce((n, p) => n + p.scored, 0)}/>
        <Summary icon={<Clock3 size={18}/>} label="Needs review" value={data.profiles.reduce((n, p) => n + p.review, 0)}/>
      </div>}
      <section className="delivery-panel delivery-directory" aria-labelledby="delivery-directory-title">
        <div className="delivery-section-header">
          <div>
            {profile && <button type="button" className="delivery-back" onClick={() => openPerson('')}><ArrowLeft size={16}/> All people</button>}
            <div className="delivery-section-title">
              {profile && <span className="delivery-avatar" aria-hidden="true">{initials(profile.name)}</span>}
              <div><h2 id="delivery-directory-title" ref={directoryHeading} tabIndex={-1}>{profile ? profile.name : 'People'}</h2>
                <p>{profile ? 'Open a task to see dates, responsibilities, and the score breakdown.' : 'Choose a person to review their visible tasks and commitments.'}</p>
              </div>
            </div>
          </div>
          <div className="delivery-tools">
            <label className="delivery-search"><Search size={16} aria-hidden="true"/><input type="search" aria-label={profile ? 'Search tasks' : 'Search people'} placeholder={profile ? 'Search tasks' : 'Search people'} value={profile ? taskSearch : search} onChange={e => profile ? setTaskSearch(e.target.value) : setSearch(e.target.value)}/></label>
            <div className="delivery-toggle" role="group" aria-label={profile ? 'Task view' : 'People view'}>
              <button type="button" aria-pressed={layout === 'cards'} onClick={() => setLayout('cards')}><LayoutGrid size={16}/> Cards</button>
              <button type="button" aria-pressed={layout === 'list'} onClick={() => setLayout('list')}><List size={17}/> List</button>
            </div>
          </div>
        </div>
        {!profile && <>
          {people.length === 0 ? <div className="delivery-empty"><Users size={24}/><h3>{search ? 'No matching people' : 'No people to show'}</h3><p>{search ? 'Try a different name.' : 'People appear here when they have work you can access.'}</p></div> :
            layout === 'cards' ? <div className="delivery-grid">{people.map(p => <button type="button" className="delivery-person-card" key={p.id} onClick={() => openPerson(p.id)}>
              <span className="delivery-card-top"><span className="delivery-avatar" aria-hidden="true">{initials(p.name)}</span>
                <span className="delivery-card-identity"><strong>{p.name}</strong><small>{taskMap.get(p.id)?.size ?? 0} tasks</small></span><ChevronRight size={19} aria-hidden="true"/></span>
              <span className="delivery-card-score"><small>Delivery score</small><strong>{p.score === null ? 'Not enough data' : p.score + ' / 100'}</strong></span>
              <span className="delivery-card-stats"><span><b>{p.scored}</b> scored</span><span><b>{p.overdue}</b> overdue</span><span><b>{p.review}</b> to review</span></span>
            </button>)}</div> :
            <div className="delivery-table-wrap"><table><thead><tr><th scope="col">Person</th><th scope="col">Tasks</th><th scope="col">Delivery score</th><th scope="col">On time</th><th scope="col">Overdue</th><th scope="col">Needs review</th></tr></thead>
              <tbody>{people.map(p => <tr className="delivery-click-row" key={p.id} onClick={() => openPerson(p.id)}><th scope="row"><button type="button" className="delivery-row-link" onClick={() => openPerson(p.id)}><span className="delivery-avatar" aria-hidden="true">{initials(p.name)}</span>{p.name}<ChevronRight size={16} aria-hidden="true"/></button></th>
                <td>{taskMap.get(p.id)?.size ?? 0}</td><td>{p.score ?? 'Not enough data'}</td><td>{p.scored ? Math.round(100 * p.on_time / p.scored) + '%' : '—'}</td><td>{p.overdue}</td><td>{p.review}</td></tr>)}</tbody>
            </table></div>}
        </>}
        {profile && <>
          <div className="delivery-person-stats">
            <Summary icon={<BarChart3 size={17}/>} label="Delivery score" value={profile.score === null ? 'Not enough data' : profile.score + ' / 100'}/>
            <Summary icon={<ClipboardList size={17}/>} label="Commitments scored" value={profile.scored}/>
            <Summary icon={<Clock3 size={17}/>} label="Overdue commitments" value={profile.overdue}/>
          </div>
          {tasks.length === 0 ? <div className="delivery-empty"><ClipboardList size={24}/><h3>{taskSearch ? 'No matching tasks' : 'No visible tasks yet'}</h3>
            <p>{taskSearch ? 'Try a different task name or responsibility.' : 'Assigned, accountable, and reviewer tasks will appear here as they’re added.'}</p></div> :
            layout === 'cards' ? <div className="delivery-grid">{tasks.map(t => <button key={t.id} type="button" className="delivery-task-card" onClick={() => setTaskId(t.id)}>
              <span className="delivery-task-card-top"><span className={'delivery-chip ' + stateTone(taskState(t))}>{taskState(t)}</span><ChevronRight size={18} aria-hidden="true"/></span>
              <strong>{t.title}</strong><small>{t.roles.join(' · ') || 'Task'}</small>
              <span className="delivery-card-bottom"><CalendarDays size={15}/> {t.due_at ? stamp(t.due_at) : 'No due date'}</span>
            </button>)}</div> :
            <div className="delivery-table-wrap"><table><thead><tr><th scope="col">Task</th><th scope="col">Responsibility</th><th scope="col">Current due date</th><th scope="col">Scoring status</th></tr></thead>
              <tbody>{tasks.map(t => <tr className="delivery-click-row" key={t.id} onClick={() => setTaskId(t.id)}><th scope="row"><button type="button" className="delivery-row-link" onClick={() => setTaskId(t.id)}>{t.title}<ChevronRight size={16} aria-hidden="true"/></button></th>
                <td>{t.roles.join(' · ')}</td><td>{t.due_at ? stamp(t.due_at) : 'No due date'}</td><td><span className={'delivery-chip ' + stateTone(taskState(t))}>{taskState(t)}</span></td></tr>)}</tbody>
            </table></div>}
        </>}
        <p className="delivery-footnote">Profile scores use the last 90 days and appear after five scored commitments. Approved dependency waits don’t count as lateness.</p>
      </section>
    </>}
    {adding && data?.can_manage && <Dialog id="delivery-add-title" title="Add commitment" close={() => {setAdding(false); setProblem('')}} busy={create.isPending}>
        <form className="delivery-form delivery-modal-body" onSubmit={submit}>
          <label>Task<select required value={draft.task} onChange={e => {
            const selected = data.tasks.find(t => t.id === e.target.value)
            setDraft({...empty, task: selected?.id ?? '', due: localInput(selected?.due_at ?? null), minutes: selected?.planned_minutes ? String(selected.planned_minutes) : ''})
          }}><option value="">Select an open task</option>{data.tasks.map(t => <option key={t.id} value={t.id}>{t.title}</option>)}</select></label>
          <label>Responsibility<select value={draft.role} onChange={e => setDraft({...draft, role: e.target.value as Role, person: ''})}>
            <option value="ASSIGNEE">Assignee</option><option value="ACCOUNTABLE">Accountable</option><option value="REVIEWER">Reviewer</option>
          </select></label>
          <label>Person<select required value={draft.person} onChange={e => setDraft({...draft, person: e.target.value})}><option value="">Select a person</option>{candidates?.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
          <label>Deliverable<input required maxLength={160} value={draft.label} placeholder="e.g. Hand off the reviewed design" onChange={e => setDraft({...draft, label: e.target.value})}/></label>
          <label>Deadline (your device time)<input required type="datetime-local" value={draft.due} onChange={e => setDraft({...draft, due: e.target.value})}/></label>
          <label>Planned working minutes<input required type="number" min="1" max="100000" value={draft.minutes} onChange={e => setDraft({...draft, minutes: e.target.value})}/></label>
          <div className="delivery-form-actions">{problem && <p role="alert">{problem}</p>}<button type="button" onClick={() => {setAdding(false); setProblem('')}} disabled={create.isPending}>Cancel</button><button className="delivery-primary" disabled={create.isPending}>Save commitment</button></div>
        </form>
    </Dialog>}

    {selectedTask && profile && data && <Dialog id="delivery-task-title" title={selectedTask.title} close={closeTask}>
      <div className="delivery-modal-body">
        <p className="delivery-detail-context">{profile.name} · {selectedTask.roles.join(' · ')}</p>
        <div className="delivery-task-status"><span className={'delivery-chip ' + stateTone(taskState(selectedTask))}>{taskState(selectedTask)}</span>
          {selectedTask.status && <span className="delivery-chip neutral">Task status: {readableStatus(selectedTask.status)}</span>}</div>
        <dl className="delivery-details-grid">
          <div><dt>Current task deadline</dt><dd>{stamp(selectedTask.due_at)}</dd></div>
          <div><dt>Actual task start</dt><dd>{stamp(selectedTask.actual_start_at)}</dd></div>
          <div><dt>Task completed</dt><dd>{stamp(selectedTask.completed_at)}</dd></div>
        </dl>
        <p className="delivery-zone">Dates shown in {tz}.</p>
        {problem && !dialog && <p role="alert">{problem}</p>}
        {notice && <p role="status">{notice}</p>}
        <h3>Score breakdown</h3>
        {!selectedTask.records.length && <div className="delivery-untracked"><p>This task has no performance commitment. It isn’t counted toward this person’s score.</p>
          {data.can_manage && data.tasks.some(t => t.id === selectedTask.id) && <button type="button" className="delivery-secondary" onClick={() => {
            const t = data.tasks.find(item => item.id === selectedTask.id)
            const managementRole = selectedTask.roles[0]?.toUpperCase() as Role | undefined
            setDraft({...empty, task: selectedTask.id, person: profile.id, role: managementRole ?? 'ASSIGNEE', due: localInput(t?.due_at ?? null), minutes: t?.planned_minutes ? String(t.planned_minutes) : ''})
            setProblem(''); setNotice(''); setAdding(true)
          }}><Plus size={16}/> Add commitment for this task</button>}
        </div>}
        {selectedTask.records.map(c => <article key={c.id} className="delivery-record">
          <header><div><strong>{c.label}</strong><small>{c.role}</small></div><span className={'delivery-chip ' + stateTone(c.state)}>{c.score === null ? c.state : c.score + ' / 100'}</span></header>
          <dl className="delivery-details-grid">
            <div><dt>Original deadline</dt><dd>{stamp(c.original_due)}</dd></div>
            <div><dt>Scoring deadline</dt><dd>{stamp(c.scoring_due)}</dd></div>
            <div><dt>Preparation started</dt><dd>{stamp(c.started_at)}</dd></div>
            <div><dt>Handed off</dt><dd>{stamp(c.handoff_at)}</dd></div>
            <div><dt>Planned</dt><dd>{c.planned_minutes} working min</dd></div>
            <div><dt>Excused</dt><dd>{c.excused_minutes} working min</dd></div>
            <div><dt>Controllable lateness</dt><dd>{c.late_minutes === null ? 'Not scored' : c.late_minutes + ' working min'}</dd></div>
          </dl>
          {!c.current_role && <p>This person no longer holds this role. Review before scoring.</p>}
          {c.void_reason && <p>Excluded: {c.void_reason}</p>}
          {c.waits.map(w => <div className="delivery-wait" key={w.id}>
            <span>Dependency wait since {stamp(w.start)}: {w.decision === 'PENDING' ? 'Needs review' : w.decision === 'APPROVED' ? 'Excused' : 'Not excused'}{w.end ? ' until ' + stamp(w.end) : ''}{w.reason ? ' · ' + w.reason : ''}</span>
            {data.can_manage && w.decision === 'PENDING' && c.state !== 'Excluded' && <>
              {w.can_decide && <button disabled={event.isPending} onClick={() => confirm({id: c.id, action: 'approve', wait_id: w.id}, 'Approve dependency wait')}>Approve</button>}
              <button disabled={event.isPending} onClick={() => confirm({id: c.id, action: 'reject', wait_id: w.id}, 'Reject dependency wait')}>Reject</button>
            </>}
          </div>)}
          {c.state !== 'Excluded' && <div className="delivery-actions">
            {c.mine && c.current_role && !c.handoff_at && <>
              {!c.started_at && <button disabled={event.isPending} onClick={() => send({id: c.id, action: 'start'})}>Start preparation</button>}
              <button disabled={event.isPending} onClick={() => confirm({id: c.id, action: 'handoff'}, 'Record handoff')}>Record handoff</button>
              {c.started_at && c.dependencies.filter(d => d.can_report).map(d => <button key={d.id} disabled={event.isPending}
                onClick={() => send({id: c.id, action: 'wait', predecessor_id: d.id})}>Waiting on {d.title}</button>)}
            </>}
            {data.can_manage && c.dependencies.filter(d => d.needs_review).map(d => <button key={d.id} disabled={event.isPending}
              onClick={() => confirm({id: c.id, action: 'review_unreported', predecessor_id: d.id}, 'Review delay: ' + d.title)}>Review delay: {d.title}</button>)}
            {data.can_manage && <button disabled={event.isPending} onClick={() => confirm({id: c.id, action: 'void'}, 'Exclude commitment')}>Exclude</button>}
          </div>}
        </article>)}
      </div>
    </Dialog>}
    {dialog && <Dialog id="delivery-dialog-title" title={dialog.title} close={() => {setDialog(null); setProblem('')}} busy={event.isPending}>
      <form className="delivery-modal-body delivery-event-form" onSubmit={e => {
        e.preventDefault(); send(dialog.event.action === 'handoff' ? dialog.event : {...dialog.event, reason, ...(blockedFrom ? {blocked_from: new Date(blockedFrom).toISOString()} : {})})
      }}>

        {dialog.event.action === 'handoff' ? <p>Record that you handed off your part now. This does not close the task or bypass its dependencies.</p> :
          <label>Reason (saved in the record)<textarea autoFocus required maxLength={400} value={reason} onChange={e => setReason(e.target.value)}/></label>}
        {dialog.event.action === 'review_unreported' && <label>Verified wait start (your device time)<input type="datetime-local" value={blockedFrom} onChange={e => setBlockedFrom(e.target.value)}/><small>Enter the actual delay after allowing for other work and schedule buffer. Leave blank to record that no delay should be excused.</small></label>}
        {problem && <p role="alert">{problem}</p>}
        <div className="delivery-actions"><button type="button" disabled={event.isPending} onClick={() => {setDialog(null); setProblem('')}}>Cancel</button>
          <button className="delivery-primary" disabled={event.isPending}>Confirm</button></div>
      </form>
    </Dialog>}
  </main>
}
