
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { http } from '../../core/api/http'
import DeliveryInsights from './DeliveryInsights'

vi.mock('../../core/api/http', () => ({http: {get: vi.fn(), post: vi.fn()}}))
const workspace = {id: 'w1', name: 'Test', slug: 'test', role: 'MEMBER' as const, created_at: '', updated_at: '', time_zone: 'UTC'}
const profile = {id: 'm', name: 'Demo User', score: 84, scored: 5, overdue: 2, review: 1, on_time: 3}
const second = {id: 'm2', name: 'Other Member', score: null, scored: 0, overdue: 0, review: 0, on_time: 0}
const task = {id: 't', title: 'Design', due_at: null, planned_minutes: 480, assignees: ['u'], reviewers: [], accountable: null}
const activity = {...task, status: 'IN_PROGRESS', actual_start_at:'2026-12-09T11:00:00Z', completed_at: null, people: [{id:'m', roles:['Assignee']}]}
const untracked = {...activity, id:'t2', title:'Review migration', people:[{id:'m2', roles:['Reviewer']}]}
const commitment = {id: 1, task_id: 't', task: 'Design', label: 'Handoff', role: 'Assignee', member: profile.name, member_id: 'm',
  original_due: '2026-12-10T17:00:00Z', scoring_due: '2026-12-11T11:00:00Z',
  planned_minutes: 480, excused_minutes: 120, late_minutes: null, score: null, state: 'Needs review', mine: false, current_role: true,
  handoff_at: null, started_at: null, void_reason: '', dependencies: [],
  waits: [{id: 2, decision: 'PENDING', reason: '', start: '2026-12-10T15:00:00Z', end: null, can_decide: true}]}
function mount(manage = false) {
  vi.mocked(http.get).mockResolvedValue({data: {can_manage: manage, tasks: manage ? [task] : [], members: [],
    profiles: [profile, second], activity_tasks: [activity, untracked], commitments: [commitment]}})
  return renderInsights()
}
function renderInsights() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}})
  return render(<QueryClientProvider client={client}><DeliveryInsights workspace={workspace} userId="u"/></QueryClientProvider>)
}

describe('Performance Insights', () => {
  beforeEach(() => vi.clearAllMocks())

  it('filters target bars by team and person, with no invented rating for unscored employees', async () => {
    vi.mocked(http.get).mockResolvedValue({data:{can_manage:false,tasks:[],members:[],commitments:[],
      chart_as_of:'2026-12-10T18:00:00Z',
      profiles:[{...profile,team_ids:['a']},{...second,team_ids:['b']}],
      teams:[{id:'a',name:'Design team'},{id:'b',name:'Operations team'}],
      activity_tasks:[{...activity,due_at:'2026-12-08T10:00:00Z',completed_at:'2026-12-08T12:00:00Z'},
        {...untracked,due_at:'2026-12-09T10:00:00Z',people:[{id:'m2',roles:['Assignee']}]}],
    }})
    renderInsights()
    fireEvent.click(await screen.findByRole('button',{name:'Target bars'}))
    const graph=within(screen.getByRole('region',{name:'Target bars: task completion by employee'}))
    expect(graph.getByText('84 / 100')).toBeVisible()
    expect(graph.getByRole('button',{name:/Other Member/})).toHaveTextContent('Not scored')
    expect(graph.getByText('1 of 1 completed')).toBeVisible()
    fireEvent.change(screen.getByRole('combobox',{name:'Filter by team'}),{target:{value:'b'}})
    expect(graph.queryByText('Demo User')).toBeNull()
    expect(graph.getByText('Other Member')).toBeVisible()
    fireEvent.change(screen.getByRole('combobox',{name:'Filter by team'}),{target:{value:''}})
    fireEvent.change(screen.getByRole('combobox',{name:'Filter by person'}),{target:{value:'m'}})
    expect(graph.queryByText('Other Member')).toBeNull()
  })

  it('shows an early completed task immediately in the selected employee’s target bar', async () => {
    vi.mocked(http.get).mockResolvedValue({data:{can_manage:false,tasks:[],members:[],commitments:[],
      chart_as_of:'2026-12-11T08:03:00Z', profiles:[profile,second], activity_tasks:[
        {...activity,id:'early',status:'DONE',due_at:'2026-12-18T06:30:00Z',completed_at:'2026-12-11T08:02:21Z',people:[{id:'m2',roles:['Assignee']}]},
        {...activity,id:'future',due_at:'2026-12-18T06:30:00Z',people:[{id:'m2',roles:['Assignee']}]},
      ]}})
    renderInsights()
    fireEvent.click(await screen.findByRole('button',{name:'Target bars'}))
    fireEvent.change(screen.getByRole('combobox',{name:'Filter by person'}),{target:{value:'m2'}})
    const graph=within(screen.getByRole('region',{name:'Target bars: task completion by employee'}))
    const bar=within(graph.getByRole('button',{name:/Other Member/}))
    expect(bar.getByText('1 of 1 completed')).toBeVisible()
    expect(bar.getByText('100%')).toBeVisible()
    expect(bar.getByText('Not scored')).toBeVisible()
  })

  it('shows distinct responsibilities and the recorded audit events for the selected task', async () => {
    vi.mocked(http.get).mockImplementation(async url=>{
      if(String(url).endsWith('/activity/'))return {data:[{id:'audit-1',label:'Status changed',details:'Assigned to In progress',actor_name:'Demo User',created_at:'2026-12-09T11:00:00Z'}]}
      if(String(url).includes('/home/tasks/'))return {data:{...task,description:'Approved design handoff',priority:'HIGH',team_name:'Design team',progress_percent:50}}
      return {data:{can_manage:false,tasks:[],members:[],commitments:[commitment],profiles:[profile],
        activity_tasks:[{...activity,people:[{id:'m',roles:['Assignee','Accountable']}]}]}}
    })
    renderInsights()
    fireEvent.click(await screen.findByRole('button',{name:/Demo User/}))
    fireEvent.click(screen.getByRole('button',{name:/Design/}))
    const detail=within(screen.getByRole('dialog',{name:'Design'}))
    expect(await detail.findByText('Approved design handoff')).toBeVisible()
    expect(detail.getByText('50%')).toBeVisible()
    expect(within(detail.getByRole('region',{name:'Audit trail'})).getByText('Assigned to In progress')).toBeVisible()
    expect(detail.getAllByText('Assignee').some(node=>node.classList.contains('assignee'))).toBe(true)
    expect(detail.getAllByText('Accountable').some(node=>node.classList.contains('accountable'))).toBe(true)
  })

  it('opens a person card, then opens a task card with its scoring explanation and no manager actions', async () => {
    mount()
    fireEvent.click(await screen.findByRole('button', {name:/Demo User/}))
    expect(screen.getByRole('heading', {name: 'Demo User'})).toBeVisible()
    expect(screen.queryByText('Review migration')).toBeNull()
    fireEvent.click(screen.getByRole('button', {name:/Design/}))
    const detail = within(await screen.findByRole('dialog', {name: 'Design'}))
    expect(detail.getByText('120 working min')).toBeVisible()
    expect(detail.getByText('Actual task start')).toBeVisible()
    expect(detail.getByText('Scoring deadline')).toBeVisible()
    expect(detail.queryByRole('button', {name:'Approve'})).toBeNull()
    expect(screen.queryByRole('button', {name:'Add commitment'})).toBeNull()
    fireEvent.click(detail.getByRole('button', {name:'Close Design'}))
    expect(screen.queryByRole('dialog', {name:'Design'})).toBeNull()
  })

  it('supports searching the people table and opening an untracked task in list view', async () => {
    mount()
    fireEvent.click(await screen.findByRole('button', {name:'Detailed'}))
    fireEvent.change(screen.getByRole('searchbox', {name:'Search people'}), {target:{value:'other'}})
    const roster = within(screen.getByRole('table'))
    expect(roster.queryByText('Demo User')).toBeNull()
    fireEvent.click(roster.getByRole('button', {name:'Other Member'}))
    expect(screen.getByRole('button', {name:'List'})).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(within(screen.getByRole('table')).getByRole('button', {name:'Review migration'}))
    const detail = within(screen.getByRole('dialog', {name:'Review migration'}))
    expect(detail.getByText(/isn.t counted toward/)).toBeVisible()
    fireEvent.click(detail.getByRole('button', {name:'Close Review migration'}))
    fireEvent.click(screen.getByRole('button', {name:'All people'}))
    expect(screen.getByRole('searchbox', {name:'Search people'})).toHaveValue('other')
  })

  it('filters people by commitment status and clears a combined search', async () => {
    mount()
    const filters=within(await screen.findByRole('group',{name:'Filter people by commitment status'}))
    fireEvent.click(filters.getByRole('button',{name:/Needs review/}))
    expect(screen.getByText('1 of 2 people')).toBeVisible()
    expect(screen.queryByRole('button',{name:/Other Member/})).toBeNull()
    fireEvent.change(screen.getByRole('searchbox',{name:'Search people'}),{target:{value:'Other'}})
    expect(screen.getByRole('heading',{name:'No matching people'})).toBeVisible()
    fireEvent.click(screen.getByRole('button',{name:'Clear filters'}))
    expect(screen.getByRole('button',{name:/Other Member/})).toHaveTextContent('Not scored')
  })

  it('draws scatter dots and trend lines without a task-count fallback', async () => {
    vi.mocked(http.get).mockResolvedValue({data:{can_manage:false,tasks:[],members:[],chart_as_of:'2026-12-10T18:00:00Z',
      commitments:Array.from({length:5},(_,i)=>({...commitment,id:i+1,score:80,handoff_at:'2026-12-08T11:00:00Z'})),
      profiles:[profile,second],activity_tasks:[{...activity,due_at:'2026-12-08T09:00:00Z',completed_at:'2026-12-08T10:00:00Z'}]}})
    renderInsights()
    const graph=within(await screen.findByRole('region',{name:'Scatter: delivery score versus task completion'}))
    expect(graph.getByRole('button',{name:'Demo User: 100%, 84 / 100'})).toBeVisible()
    expect(graph.getByText('Average: 100% completion · 84 / 100 delivery score')).toBeVisible()
    expect(graph.getByText('1 without both metrics aren’t plotted.')).toBeVisible()
    fireEvent.click(screen.getByRole('button',{name:'Trend'}))
    expect(screen.getByRole('region',{name:'Trend: completion and delivery score over time'})).toBeVisible()
    fireEvent.change(screen.getByRole('combobox',{name:'Trend period'}),{target:{value:'month'}})
    expect(screen.getByRole('group',{name:'Average delivery score trend'})).toBeVisible()
    fireEvent.click(screen.getByText('View trend data'))
    expect(screen.getByText('80 / 100')).toBeVisible()
  })

  it('keeps unrated employees in target bars and explains empty scatter plots', async () => {
    vi.mocked(http.get).mockResolvedValue({data:{can_manage:false,tasks:[],members:[],commitments:[],
      profiles:[second],activity_tasks:[]}})
    renderInsights()
    expect(await screen.findByRole('region',{name:'Target bars: task completion by employee'})).toBeVisible()
    expect(screen.queryByText('People in view')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button',{name:'Scatter'}))
    expect(screen.getByText('No employees have both metrics in this view.')).toBeVisible()
    fireEvent.click(screen.getByRole('button',{name:'View target bars'}))
    fireEvent.click(screen.getByRole('button',{name:/Other Member/}))
    expect(screen.getByText('Approved dependency wait')).toBeVisible()
  })

  it('preserves the wait review workflow for managers', async () => {
    mount(true)
    vi.mocked(http.post).mockResolvedValue({data: {ok: true}})
    fireEvent.click(await screen.findByRole('button', {name:/Demo User/}))
    fireEvent.click(screen.getByRole('button', {name:/Design/}))
    fireEvent.click(within(screen.getByRole('dialog', {name:'Design'})).getByRole('button', {name:'Approve'}))
    const review = within(screen.getByRole('dialog', {name:'Approve dependency wait'}))
    fireEvent.change(review.getByLabelText('Reason (saved in the record)'), {target: {value: 'Verified dependency release'}})
    fireEvent.click(review.getByRole('button', {name:'Confirm'}))
    await waitFor(() => expect(http.post).toHaveBeenCalledWith('/workspaces/w1/delivery-insights/1/events/', {action:'approve', wait_id:2, reason:'Verified dependency release'}))
    await waitFor(() => expect(screen.queryByRole('dialog', {name:'Approve dependency wait'})).toBeNull())
    expect(screen.getByRole('dialog', {name:'Design'})).toBeVisible()
  })

  it('shows a denied result without loading the people view', async () => {
    vi.mocked(http.get).mockRejectedValue({response: {data: {detail:'No access here.'}}})
    renderInsights()
    expect(await screen.findByRole('alert')).toHaveTextContent('No access here.')
    expect(screen.queryByRole('searchbox', {name:'Search people'})).toBeNull()
  })
})
