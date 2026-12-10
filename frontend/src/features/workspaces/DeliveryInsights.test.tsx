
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
    fireEvent.click(await screen.findByRole('button', {name:'List'}))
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
