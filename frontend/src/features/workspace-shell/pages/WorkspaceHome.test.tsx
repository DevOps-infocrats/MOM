import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthProvider } from '../../auth/context/AuthContext'
import { restoreUser } from '../../auth/services/authService'
import type { UserProfile } from '../../auth/types/auth'
import { homeApi } from '../../home/homeService'
import { workspaceApi } from '../../workspaces/workspaceService'
import WorkspaceHome from './WorkspaceHome'

vi.mock('../../auth/services/authService', () => ({
  confirmPasswordReset: vi.fn(), requestPasswordReset: vi.fn(), restoreUser: vi.fn(),
  signIn: vi.fn(), signOut: vi.fn(), signUp: vi.fn(),
}))
vi.mock('../../home/homeService', () => ({
  homeApi: {
    overview: vi.fn(), tasks: vi.fn(), statuses: vi.fn(), addStatus: vi.fn(), saveTask: vi.fn(), updateTask: vi.fn(),
    deleteTask: vi.fn(), addSubtask: vi.fn(), checkpoints: vi.fn(), addCheckpoint: vi.fn(), updateCheckpoint: vi.fn(), workItems: vi.fn(), generateWorkPlan: vi.fn(), timeEntries: vi.fn(), addTimeEntry: vi.fn(), taskTimer: vi.fn(), startTaskTimer: vi.fn(), stopTaskTimer: vi.fn(), dependencyEdges: vi.fn(), saveDependencyEdge: vi.fn(), removeDependencyEdge: vi.fn(), deployments: vi.fn(), recordDeployment: vi.fn(), customFields: vi.fn(), setCustomField: vi.fn(), taskFieldDefinitions: vi.fn(), createTaskField: vi.fn(), progressUpdates: vi.fn(), addProgressUpdate: vi.fn(), reviews: vi.fn(), requestReview: vi.fn(), reviewDecision: vi.fn(), inbox: vi.fn(), moveInbox: vi.fn(), setInboxRead: vi.fn(), clearInbox: vi.fn(), posts: vi.fn(),
    savePost: vi.fn(), updatePost: vi.fn(), deletePost: vi.fn(), meetings: vi.fn(), saveMeeting: vi.fn(), updateMeeting: vi.fn(),
    deleteMeeting: vi.fn(), comments: vi.fn(), taskComments: vi.fn(), saveComment: vi.fn(), setCommentRead: vi.fn(), resolveComment: vi.fn(),
  },
}))
vi.mock('../../workspaces/workspaceService', () => ({
  workspaceApi: { list: vi.fn(), create: vi.fn(), update: vi.fn(), members: vi.fn(), teams: vi.fn(), teamMembers: vi.fn(), teamAgents: vi.fn(), teamBookmarks: vi.fn(), teamActivity: vi.fn(), heartbeat: vi.fn(), presence: vi.fn(), memberTaskPriorities: vi.fn(), memberActivity: vi.fn(), timeOff: vi.fn() },
}))

const profile: UserProfile = { id: 'local-user', email: 'home@example.test', full_name: 'Home Member', role: 'MEMBER', avatar_url: '', permissions: [], created_at: '2026-11-26T00:00:00Z' }
const task = { id: 'task-1', owner_id: profile.id, title: 'Plan launch', description: '', status: 'TODO', priority: 'NORMAL' as const, due_at: null, parent: null, assignee_ids: [], subtasks: [] }
const workspace = { id: 'workspace-1', name: 'Home workspace', slug: 'home', role: 'OWNER' as const, created_at: '2026-11-26T00:00:00Z', updated_at: '2026-11-26T00:00:00Z' }

function renderHome(path = '/workspace/my-tasks?view=all') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const rendered = render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[path]}><AuthProvider><WorkspaceHome /></AuthProvider></MemoryRouter></QueryClientProvider>)
  return { ...rendered, client }
}

describe('Workboard Home interactions', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.mocked(restoreUser).mockResolvedValue(profile)
    vi.mocked(homeApi.tasks).mockResolvedValue([task])
    vi.mocked(homeApi.overview).mockResolvedValue({ counts: { open_tasks: 1, overdue_tasks: 0, completed_tasks: 0, unread_inbox: 0 }, recent_tasks: [task], upcoming_meetings: [], task_statuses: [] })
    vi.mocked(homeApi.statuses).mockResolvedValue([])
    vi.mocked(homeApi.meetings).mockResolvedValue([])
    vi.mocked(homeApi.saveTask).mockResolvedValue(task)
    vi.mocked(homeApi.updateTask).mockResolvedValue(task)
    vi.mocked(homeApi.taskComments).mockResolvedValue([])
    vi.mocked(homeApi.checkpoints).mockResolvedValue([])
    vi.mocked(homeApi.workItems).mockResolvedValue({results:[],planned_percent:0,progress_percent:0})
    vi.mocked(homeApi.generateWorkPlan).mockResolvedValue({results:[25,25,25,25].map((weight,index)=>({id:`slice-${index+1}`,sequence:index+1,title:`Work slice ${index+1}`,weight_percent:weight,target_at:null,is_completed:false,completed_at:null,completed_by_id:null,created_at:'2026-11-27T00:00:00Z',updated_at:'2026-11-27T00:00:00Z'})),planned_percent:100,progress_percent:0})
    vi.mocked(homeApi.timeEntries).mockResolvedValue([])
    vi.mocked(homeApi.taskTimer).mockResolvedValue(null)
    vi.mocked(homeApi.customFields).mockResolvedValue([])
    vi.mocked(homeApi.dependencyEdges).mockResolvedValue([])
    vi.mocked(homeApi.deployments).mockResolvedValue([])
    vi.mocked(homeApi.progressUpdates).mockResolvedValue([])
    vi.mocked(homeApi.addCheckpoint).mockResolvedValue({ id:'cp-1', sequence:1, target_percent:25, title:'First delivery', target_at:null, state:'UPCOMING', created_at:'2026-11-27T00:00:00Z' })
    vi.mocked(homeApi.addTimeEntry).mockResolvedValue({ id:'te-1', user_id:profile.id, duration_minutes:90, note:'Implementation', started_at:'2026-11-27T00:00:00Z', created_at:'2026-11-27T00:00:00Z' })
    vi.mocked(homeApi.addProgressUpdate).mockResolvedValue({ id:'pu-1', progress_percent:25, note:'Core flow complete', author_id:profile.id, created_at:'2026-11-27T00:00:00Z' })
    vi.mocked(homeApi.reviews).mockResolvedValue([])
    vi.mocked(homeApi.requestReview).mockResolvedValue({ id:'review-1', task:task.id, requested_by_name:profile.full_name, reviewer_ids:['user-2'], policy:'ALL', quorum_required:1, state:'PENDING', decisions:[], created_at:'2026-11-27T00:00:00Z', closed_at:null })
    vi.mocked(homeApi.reviewDecision).mockResolvedValue({ id:'review-1', task:task.id, requested_by_name:'Other', reviewer_ids:[profile.id], policy:'ANY', quorum_required:1, state:'APPROVED', decisions:[], created_at:'2026-11-27T00:00:00Z', closed_at:'2026-11-27T00:00:00Z' })
    vi.mocked(homeApi.saveComment).mockResolvedValue({ id: 'comment-1', task: task.id, author: profile.id, assignee: profile.id, parent: null, body: 'Follow up', resolved_at: null, is_read: false, created_at: '2026-11-26T00:00:00Z' })
    vi.mocked(workspaceApi.list).mockResolvedValue([workspace])
    vi.mocked(workspaceApi.members).mockResolvedValue([{ id: 'member-2', workspace_id: workspace.id, user_id: 'user-2', email: 'teammate@example.test', full_name: 'Teammate', role: 'MEMBER', state: 'ACTIVE', joined_at: '2026-11-26T00:00:00Z' }])
    vi.mocked(workspaceApi.teams).mockResolvedValue([{id:'team-1',workspace:workspace.id,name:'Delivery',description:'',member_count:1,is_member:true,created_by:null,created_at:'2026-11-26T00:00:00Z',updated_at:'2026-11-26T00:00:00Z'}])
    vi.mocked(workspaceApi.teamMembers).mockResolvedValue([{id:'team-member-1',user_id:profile.id,email:profile.email,full_name:profile.full_name,role:'OWNER',state:'ACTIVE',added_at:'2026-11-26T00:00:00Z'}])
    vi.mocked(workspaceApi.teamAgents).mockResolvedValue([{id:'team-agent-1',agent_id:'agent-1',agent_name:'Planner Bot',agent_kind:'PROJECT_MANAGER',agent_state:'ACTIVE',manager_agent_id:null,manager_name:null,added_at:'2026-11-26T00:00:00Z'}])
    vi.mocked(workspaceApi.heartbeat).mockResolvedValue({last_seen_at:'2026-11-27T00:00:00Z'})
    vi.mocked(workspaceApi.teamBookmarks).mockResolvedValue([])
    vi.mocked(workspaceApi.teamActivity).mockResolvedValue([])
    vi.mocked(workspaceApi.presence).mockResolvedValue({observed_at:'2026-11-27T00:00:00Z',online_window_seconds:300,members:[]})
    vi.mocked(workspaceApi.memberTaskPriorities).mockResolvedValue([])
    vi.mocked(workspaceApi.memberActivity).mockResolvedValue([])
    vi.mocked(workspaceApi.timeOff).mockResolvedValue([])
    vi.mocked(workspaceApi.create).mockResolvedValue({ ...workspace, id: 'workspace-2', name: 'Design team', slug: 'design-team' })
    vi.mocked(workspaceApi.update).mockResolvedValue(workspace)
  })

  it('configures the workspace calendar from Home settings', async () => {
    const user = userEvent.setup()
    renderHome()
    await user.click(await screen.findByRole('button', { name: 'Settings' }))
    fireEvent.change(screen.getByLabelText('Workspace time zone'), { target: { value: 'Asia/Kolkata' } })
    await user.click(screen.getByRole('checkbox', { name: 'Sat' }))
    await user.click(screen.getByRole('button', { name: 'Save calendar' }))
    await waitFor(() => expect(workspaceApi.update).toHaveBeenCalledWith(workspace.id, expect.objectContaining({ time_zone: 'Asia/Kolkata', work_days: [0, 1, 2, 3, 4, 5] })))
  })

  it('creates a task from My Tasks', async () => {
    const user = userEvent.setup()
    renderHome()
    await user.type(await screen.findByLabelText('New task title'), 'Release checklist')
    await user.click(screen.getByRole('button', { name: /add task/i }))
    await waitFor(() => expect(homeApi.saveTask).toHaveBeenCalledWith(expect.objectContaining({ title: 'Release checklist', status: 'TODO' })))
  })

  it('creates a team task with human-only assignments and allocations', async () => {
    const user = userEvent.setup()
    renderHome()
    await user.type(await screen.findByLabelText('New task title'), 'Prepare sprint plan')
    await user.selectOptions(screen.getByLabelText('Task team'), 'team-1')
    expect(screen.queryByText(/AI agents/i)).not.toBeInTheDocument()
    await user.click(await screen.findByText(/Assignees · None/))
    await user.click(await screen.findByRole('checkbox', { name: 'Home Member' }))
    await user.click(screen.getByRole('button', { name: /add task/i }))
    await waitFor(() => expect(homeApi.saveTask).toHaveBeenCalledWith(expect.objectContaining({
      title:'Prepare sprint plan', team_id:'team-1', assignee_ids:[profile.id],
      assignee_allocations:[{user_id:profile.id,allocation_percent:100}],
    })))
  })

  it('creates a task from a team Overview with that team preselected and no stale assignees', async () => {
    const user = userEvent.setup()
    renderHome('/workspace/teams')
    const teamCard = await waitFor(() => screen.getAllByRole('button', { name: /Delivery/ }).find(button => button.classList.contains('teams-team-card'))!)
    await user.click(teamCard)
    await user.click(await screen.findByRole('button', { name: /Create task/ }))
    expect(await screen.findByRole('heading', { name: 'My Tasks' })).toBeInTheDocument()
    expect(screen.getByLabelText('Task team')).toHaveValue('team-1')
    expect(screen.getByLabelText('Assign to me')).not.toBeChecked()
    await user.type(screen.getByLabelText('New task title'), 'Team handoff verification')
    await user.click(screen.getByRole('button', { name: /Add task/i }))
    await waitFor(() => expect(homeApi.saveTask).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Team handoff verification', team_id: 'team-1', assignee_ids: [], reviewer_ids: [],
    })))
  }, 20000)

  it('expands and collapses subtasks beneath their parent task', async () => {
    const child = { ...task, id: 'task-child', title: 'Prepare launch notes', parent: task.id, subtasks: [] }
    vi.mocked(homeApi.tasks).mockResolvedValue([{ ...task, subtasks: [child] }])
    const user = userEvent.setup()
    renderHome()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Show subtasks for Plan launch' })).toBeInTheDocument())
    const toggle = screen.getByRole('button', { name: 'Show subtasks for Plan launch' })
    await user.click(toggle)
    expect(await screen.findByText('Prepare launch notes')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Hide subtasks for Plan launch' }))
    expect(screen.queryByText('Prepare launch notes')).not.toBeInTheDocument()
  })

  it('saves task type, estimate, tags, checklist, and dependency selections', async () => {
    const user = userEvent.setup()
    renderHome()
    await user.type(await screen.findByLabelText('New task title'), 'Release checkpoint')
    await user.selectOptions(screen.getAllByRole('combobox', { name: 'Task type' }).at(-1)!, 'MILESTONE')
    await user.type(screen.getByRole('spinbutton', { name: 'New task estimate in minutes' }), '90')
    await user.type(screen.getByRole('textbox', { name: 'New task tags' }), 'launch, review')
    await user.type(screen.getByRole('textbox', { name: 'Checklist items' }), 'Review build{Enter}Notify team')
    await user.selectOptions(screen.getByRole('listbox', { name: 'Tasks this depends on' }), 'task-1')
    await user.click(screen.getByRole('button', { name: /add task/i }))
    await waitFor(() => expect(homeApi.saveTask).toHaveBeenCalledWith(expect.objectContaining({
      task_type: 'MILESTONE', time_estimate_minutes: 90, tags: ['launch', 'review'],
      checklist: [{ text: 'Review build', done: false }, { text: 'Notify team', done: false }], dependency_ids: ['task-1'],
    })))
  })

  it('opens the task workspace and saves its fields', async () => {
    const user = userEvent.setup()
    renderHome()
    await user.click(await screen.findByRole('button', { name: 'Plan launch' }))
    const title = await screen.findByRole('textbox', { name: 'Task title' })
    await user.clear(title)
    await user.type(title, 'Launch plan')
    await user.selectOptions(screen.getAllByRole('combobox', { name: 'Task type' }).at(-1)!, 'MILESTONE')
    fireEvent.change(screen.getAllByRole('combobox', { name: 'Task priority' }).at(-1)!, { target: { value: 'HIGH' } })
    fireEvent.change(screen.getByRole('textbox', { name: 'Task tags' }), { target: { value: 'launch, review' } })
    await user.click(screen.getByText('Assign people'))
    await user.click(screen.getAllByRole('checkbox').find(element => element.getAttribute('aria-label') === 'Teammate')!)
    expect(screen.getAllByRole('checkbox').find(element => element.getAttribute('aria-label') === 'Teammate')).toBeChecked()
    await user.click(screen.getByText('Planning & review'))
    await user.click(screen.getByText('Add reviewers'))
    await user.click(await screen.findByLabelText('Reviewer Teammate'))
    await user.selectOptions(screen.getAllByRole('combobox', { name: 'Review policy' }).at(-1)!, 'ALL')
    fireEvent.change(screen.getByLabelText('Dependency buffer in minutes'), { target: { value: '120' } })
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(homeApi.updateTask).toHaveBeenCalledWith(expect.objectContaining({ id: task.id, title: 'Launch plan', task_type: 'MILESTONE', priority: 'HIGH', tags: ['launch', 'review'], assignee_ids: ['user-2'], reviewer_ids: ['user-2'], review_policy: 'ALL', dependency_buffer_minutes: 120 })))
  }, 15000)

  it('starts the per-task stopwatch from task details', async () => {
    const user = userEvent.setup()
    renderHome()
    await user.click(await screen.findByRole('button', { name: 'Plan launch' }))
    await user.type(screen.getByRole('textbox', { name: 'Timer note' }), 'Implement feature')
    await user.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => expect(homeApi.startTaskTimer).toHaveBeenCalledWith(task.id, { note: 'Implement feature', is_billable: false, tags: [] }))
  }, 15000)

  it('creates a workspace custom field from task details', async () => {
    const user = userEvent.setup()
    renderHome()
    await user.click(await screen.findByRole('button', { name: 'Plan launch' }))
    await user.click(screen.getByText('Add fields'))
    await user.type(screen.getByRole('textbox', { name: 'New custom field name' }), 'Story points')
    await user.selectOptions(screen.getByRole('combobox', { name: 'New custom field type' }), 'NUMBER')
    await user.click(screen.getByRole('button', { name: 'Add field' }))
    await waitFor(() => expect(homeApi.createTaskField).toHaveBeenCalledWith({ name: 'Story points', field_type: 'NUMBER', options: [] }))
  })

  it('saves planned schedule, records progress, adds checkpoints, and logs actual time', async () => {
    const user = userEvent.setup()
    renderHome()
    await user.click(await screen.findByRole('button', { name: 'Plan launch' }))
    await user.click(screen.getByText('Planning & review'))
    fireEvent.change(await screen.findByLabelText('Planned start'), { target: { value: '2026-12-01' } })
    fireEvent.change(screen.getByLabelText('Planned duration in minutes'), { target: { value: '4800' } })
    fireEvent.change(screen.getByLabelText('Updated progress percent'), { target: { value: '25' } })
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(homeApi.updateTask).toHaveBeenCalledWith(expect.objectContaining({ planned_start_date: '2026-12-01', planned_duration_minutes: 4800 })))
    await user.type(screen.getByLabelText('Progress update note'), 'Core flow complete')
    await user.click(screen.getByRole('button', { name: 'Record progress update' }))
    await waitFor(() => expect(homeApi.addProgressUpdate).toHaveBeenCalledWith(task.id, { progress_percent: 25, note: 'Core flow complete' }))
    await user.type(screen.getByLabelText('Checkpoint title'), 'First delivery')
    fireEvent.change(screen.getByLabelText('Checkpoint target date'), { target: { value: '2026-12-03' } })
    await user.click(screen.getByRole('button', { name: /add checkpoint/i }))
    await waitFor(() => expect(homeApi.addCheckpoint).toHaveBeenCalledWith(task.id, expect.objectContaining({ target_percent: 25, title: 'First delivery', target_at: expect.any(String) })))
    await user.type(screen.getByLabelText('Minutes worked'), '90')
    await user.type(screen.getByLabelText('Time entry note'), 'Implementation')
    await user.click(screen.getByRole('button', { name: /log time/i }))
    await waitFor(() => expect(homeApi.addTimeEntry).toHaveBeenCalledWith(task.id, expect.objectContaining({ duration_minutes: 90, note: 'Implementation', is_billable: false, tags: [] })))
  }, 15000)

  it('generates even work slices and schedules them across a ten-day task', async () => {
    vi.mocked(homeApi.tasks).mockResolvedValue([{ ...task, planned_start_date: '2026-12-01', due_at: '2026-12-10T12:00:00Z' }])
    const user = userEvent.setup()
    renderHome()
    await user.click(await screen.findByRole('button', { name: 'Plan launch' }))
    await user.click(await screen.findByRole('button', { name: 'Generate work plan' }))
    await waitFor(() => expect(homeApi.generateWorkPlan).toHaveBeenCalledWith(task.id, { slice_percent: 25, start_date: '2026-12-01', end_date: '2026-12-10' }))
  }, 15000)

  it('can request a review when an assigned reviewer policy is configured', async () => {
    const user = userEvent.setup()
    vi.mocked(homeApi.tasks).mockResolvedValue([{ ...task, reviewer_ids: ['user-2'], review_policy: 'ANY' }])
    renderHome()
    await user.click(await screen.findByRole('button', { name: 'Plan launch' }))
    await user.click(await screen.findByRole('button', { name: 'Request review' }))
    await waitFor(() => expect(homeApi.requestReview).toHaveBeenCalledWith(task.id))
  })

  it('loads and posts comments in the task detail workspace', async () => {
    vi.mocked(homeApi.taskComments).mockResolvedValue([{ id: 'task-comment', task: task.id, author: profile.id, assignee: null, parent: null, body: 'Build is ready for review', resolved_at: null, is_read: false, created_at: '2026-11-26T00:00:00Z' }])
    const user = userEvent.setup()
    renderHome()
    await user.click(await screen.findByRole('button', { name: 'Plan launch' }))
    expect(await screen.findByText('Build is ready for review')).toBeInTheDocument()
    expect(homeApi.taskComments).toHaveBeenCalledWith(task.id)
    await user.type(screen.getByRole('textbox', { name: 'Write a comment' }), 'QA can begin')
    await user.click(screen.getByRole('button', { name: 'Post comment' }))
    await waitFor(() => expect(homeApi.saveComment).toHaveBeenCalledWith({ task: task.id, parent: null, body: 'QA can begin', assignee: null }))
  })

  it('switches task views and groups board tasks by status', async () => {
    const user = userEvent.setup()
    renderHome()
    await user.click(await screen.findByRole('button', { name: 'Board' }))
    expect(await screen.findByRole('heading', { name: /to do/i })).toBeInTheDocument()
    expect(screen.getAllByText('Plan launch').some(element => element.tagName === 'B')).toBe(true)
    await user.click(screen.getByRole('button', { name: 'Calendar' }))
    expect(await screen.findByRole('heading', { name: /unscheduled/i })).toBeInTheDocument()
  })

  it('moves a task to another Board status column by drag and drop', async () => {
    const user = userEvent.setup()
    vi.mocked(homeApi.tasks).mockResolvedValue([
      task,
      { ...task, id: 'task-2', title: 'In progress task', status: 'IN_PROGRESS' },
    ])
    const rendered = renderHome()
    await waitFor(() => expect(rendered.client.getQueryState(['home-tasks', workspace.id])?.status).toBe('success'))
    await user.click(screen.getByRole('button', { name: 'Board' }))
    const card = screen.getAllByText('Plan launch').find(element => element.tagName === 'H3')?.closest('.board-task-card')
    const target = screen.getAllByRole('heading', { name: /in progress/i }).find(element => element.tagName === 'H2')?.closest('section')
    expect(card).toHaveAttribute('draggable', 'true')
    const dragPayload = new Map<string, string>()
    const dataTransfer = {
      setData: (type: string, value: string) => dragPayload.set(type, value),
      getData: (type: string) => dragPayload.get(type) || '',
      effectAllowed: '', dropEffect: 'none',
    }
    fireEvent.dragStart(card!, { dataTransfer })
    fireEvent.dragOver(target!, { dataTransfer })
    fireEvent.drop(target!, { dataTransfer })
    await waitFor(() => expect(vi.mocked(homeApi.updateTask).mock.calls[0]?.[0]).toEqual(expect.objectContaining({ id: task.id, status: 'IN_PROGRESS' })))
  }, 15000)

  it('uses the active drag ref when the drop event omits DataTransfer', async () => {
    const user = userEvent.setup()
    vi.mocked(homeApi.tasks).mockResolvedValue([task])
    renderHome()
    await user.click(await screen.findByRole('button', { name: 'Board' }))
    const card = (await screen.findAllByText('Plan launch')).find(element => element.tagName === 'H3')?.closest('.board-task-card')
    const target = screen.getAllByRole('heading', { name: /in progress/i }).find(element => element.tagName === 'H2')?.closest('section')
    fireEvent.dragStart(card!, { dataTransfer: { setData: vi.fn(), effectAllowed: '' } })
    fireEvent.dragOver(target!, { preventDefault: vi.fn() })
    fireEvent.drop(target!, { preventDefault: vi.fn() })
    await waitFor(() => expect(vi.mocked(homeApi.updateTask).mock.calls[0]?.[0]).toEqual(expect.objectContaining({ id: task.id, status: 'IN_PROGRESS' })))
  })

  it('keeps an empty configured status column available as a Board drop target', async () => {
    vi.mocked(homeApi.statuses).mockResolvedValue([
      { id: 'todo', name: 'TODO', color: '#777777', position: 0 },
      { id: 'doing', name: 'IN_PROGRESS', color: '#777777', position: 1 },
    ])
    vi.mocked(homeApi.tasks).mockResolvedValue([task])
    const rendered = renderHome()
    await waitFor(() => expect(rendered.client.getQueryState(['home-tasks', workspace.id])?.status).toBe('success'))
    await userEvent.setup().click(screen.getByRole('button', { name: 'Board' }))
    const column = screen.getByRole('heading', { name: /in progress/i }).closest('section')
    expect(column).toBeInTheDocument()
    expect(column?.textContent).toContain('0')
  })

  it('shows a month calendar with navigable dates and places dated tasks', async () => {
    const user = userEvent.setup()
    const due = new Date(new Date().getFullYear(), new Date().getMonth(), 12, 12).toISOString()
    vi.mocked(homeApi.tasks).mockResolvedValue([{ ...task, due_at: due }])
    const rendered = renderHome()
    await waitFor(() => expect(rendered.client.getQueryState(['home-tasks', workspace.id])?.status).toBe('success'))
    await user.click(screen.getByRole('button', { name: 'Calendar' }))
    const currentMonth = new Date().toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
    expect(await screen.findByRole('heading', { name: currentMonth })).toBeInTheDocument()
    expect(rendered.container.querySelectorAll('.calendar-day .home-row b').length).toBe(1)
    await user.click(screen.getByRole('button', { name: 'Next month' }))
    const next = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
    expect(screen.getByRole('heading', { name: next })).toBeInTheDocument()
    expect(rendered.container.querySelectorAll('.calendar-day .home-row b').length).toBe(0)
  })

  it('uses the home List status choices when updating a task', async () => {
    const user = userEvent.setup()
    vi.mocked(homeApi.tasks).mockResolvedValue([{ ...task, work_list: 'list-1', status: 'READY', available_statuses: [
      { code: 'READY', name: 'Ready', category: 'NOT_STARTED', color: '#777777', position: 0 },
      { code: 'SHIPPED', name: 'Shipped', category: 'DONE', color: '#22AA66', position: 1 },
    ] }])
    renderHome()
    const status = await screen.findByRole('button', { name: 'Status for Plan launch' })
    await user.click(status)
    expect(screen.getByRole('button', { name: 'Shipped' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'In progress' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Shipped' }))
    await waitFor(() => expect(homeApi.updateTask).toHaveBeenCalled())
    expect(vi.mocked(homeApi.updateTask).mock.calls[0][0]).toEqual(expect.objectContaining({ id: task.id, status: 'SHIPPED' }))
  })

  it('filters Personal List to tasks created by the signed-in member', async () => {
    vi.mocked(homeApi.tasks).mockResolvedValue([
      task,
      { ...task, id: 'task-2', owner_id: 'another-member', title: 'Other member task' },
    ])
    const rendered = renderHome('/workspace/my-tasks?view=all&filter=personal')
    await waitFor(() => expect(rendered.client.getQueryState(['home-tasks', workspace.id])?.status).toBe('success'))
    expect(screen.getAllByText('Plan launch').some(element => element.classList.contains('task-list-open'))).toBe(true)
    expect(screen.queryByText('Other member task')).not.toBeInTheDocument()
  })

  it('filters the task views by status and priority', async () => {
    vi.mocked(homeApi.statuses).mockResolvedValue([
      { id: 'todo', name: 'TODO', color: '#777777', position: 0 },
      { id: 'doing', name: 'IN_PROGRESS', color: '#777777', position: 1 },
    ])
    vi.mocked(homeApi.tasks).mockResolvedValue([
      task,
      { ...task, id: 'task-2', title: 'Urgent fix', priority: 'URGENT', status: 'CUSTOM_READY', work_list: 'list-9', available_statuses: [{ code: 'CUSTOM_READY', name: 'Custom ready', category: 'ACTIVE', color: '#777777', position: 0 }] },
    ])
    const rendered = renderHome()
    await waitFor(() => expect(rendered.client.getQueryState(['home-tasks', workspace.id])?.status).toBe('success'))
    expect(screen.getAllByRole('option', { name: 'Custom ready' }).length).toBeGreaterThan(0)
    fireEvent.change(screen.getByRole('combobox', { name: 'Filter tasks by priority' }), { target: { value: 'URGENT' } })
    expect(screen.getAllByText('Urgent fix').some(element => element.classList.contains('task-list-open'))).toBe(true)
    expect(screen.queryAllByText('Plan launch').some(element => element.classList.contains('task-list-open'))).toBe(false)
    fireEvent.change(screen.getByRole('combobox', { name: 'Filter tasks by status' }), { target: { value: 'TODO' } })
    expect(screen.queryAllByText('Urgent fix').some(element => element.classList.contains('task-list-open'))).toBe(false)
  })

  it('loads unread replies and can switch to the read tab', async () => {
    const user = userEvent.setup()
    vi.mocked(homeApi.comments).mockResolvedValueOnce([
      { id: 'comment-1', task: task.id, author: profile.id, assignee: profile.id, parent: null, body: 'Please review', resolved_at: null, is_read: false, created_at: '2026-11-26T00:00:00Z' },
    ])
    renderHome('/workspace/replies')
    expect(await screen.findByText('Please review')).toBeInTheDocument()
    expect(homeApi.comments).toHaveBeenCalledWith('replies', false)
    await user.click(screen.getByRole('button', { name: 'Read' }))
    await waitFor(() => expect(homeApi.comments).toHaveBeenCalledWith('replies', true))
  })

  it('adds a task comment assigned to the current member', async () => {
    const user = userEvent.setup()
    renderHome()
    await user.click(await screen.findByRole('button', { name: 'Comment on Plan launch' }))
    await user.type(screen.getByRole('textbox', { name: 'Comment' }), 'Follow up')
    await user.click(screen.getByRole('button', { name: 'Post comment' }))
    await waitFor(() => expect(homeApi.saveComment).toHaveBeenCalledWith({ task: task.id, parent: null, body: 'Follow up', assignee: profile.id }))
  })

  it('saves Home sidebar and theme preferences', async () => {
    const user = userEvent.setup()
    renderHome()
    await user.click(await screen.findByRole('button', { name: 'Settings' }))
    await user.click(screen.getByRole('checkbox', { name: /keep home sidebar collapsed/i }))
    await user.click(screen.getByRole('checkbox', { name: /dark theme/i }))
    expect(localStorage.getItem('home-sidebar-collapsed')).toBe('true')
    expect(localStorage.getItem('home-theme')).toBe('dark')
  })

  it('creates a workspace and switches the active workspace', async () => {
    const user = userEvent.setup()
    renderHome('/workspace/')
    await user.click(await screen.findByRole('button', { name: 'Add workspace' }))
    await user.type(screen.getByRole('textbox', { name: 'Workspace name' }), 'Design team')
    await user.click(screen.getByRole('button', { name: 'Create workspace' }))
    await waitFor(() => expect(workspaceApi.create).toHaveBeenCalledWith('Design team'))
    expect(localStorage.getItem('active-workspace-id')).toBe('workspace-2')
  })

  it('shows accessible loading skeletons instead of zero-valued metrics while Overview loads', async () => {
    vi.mocked(homeApi.overview).mockImplementation(() => new Promise(() => {}))
    renderHome('/workspace/')
    expect(await screen.findByRole('heading', { name: /good to have you here/i })).toBeInTheDocument()
    expect(screen.getAllByLabelText('Loading metric')).toHaveLength(4)
    expect(screen.getByRole('region', { name: 'Workspace metrics' }).closest('.overview-dashboard')).toHaveAttribute('aria-busy', 'true')
  })

  it('shows an Overview error and retries the API request', async () => {
    vi.mocked(homeApi.overview).mockRejectedValueOnce(new Error('network unavailable')).mockResolvedValueOnce({ counts: { open_tasks: 2, overdue_tasks: 0, completed_tasks: 1, unread_inbox: 0 }, recent_tasks: [task], upcoming_meetings: [], task_statuses: [] })
    const user = userEvent.setup()
    renderHome('/workspace/')
    expect(await screen.findByRole('alert')).toHaveTextContent('Overview data could not be loaded')
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('Workspace task completion')).toBeInTheDocument()
    expect(homeApi.overview).toHaveBeenCalledTimes(2)
  })

  it('filters recent tasks by search, status and priority', async () => {
    const urgent = { ...task, id: 'urgent-task', title: 'Resolve launch blocker', status: 'IN_PROGRESS', priority: 'URGENT' as const }
    vi.mocked(homeApi.overview).mockResolvedValue({ counts: { open_tasks: 2, overdue_tasks: 0, completed_tasks: 0, unread_inbox: 0 }, recent_tasks: [task, urgent], upcoming_meetings: [], task_statuses: [] })
    const user = userEvent.setup()
    const rendered = renderHome('/workspace/')
    await screen.findByText('Workspace task completion')
    const list = rendered.container.querySelector('.overview-task-list')!
    expect(list).toHaveTextContent('Plan launch')
    expect(list).toHaveTextContent('Resolve launch blocker')
    await user.type(screen.getByRole('textbox', { name: 'Search recent tasks' }), 'blocker')
    expect(list).toHaveTextContent('Resolve launch blocker')
    expect(list).not.toHaveTextContent('Plan launch')
    await user.clear(screen.getByRole('textbox', { name: 'Search recent tasks' }))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Filter recent tasks by priority' }), 'NORMAL')
    expect(list).toHaveTextContent('Plan launch')
    expect(list).not.toHaveTextContent('Resolve launch blocker')
  })

  it('uses the selected workspace role and shows explicit empty task and meeting states', async () => {
    vi.mocked(homeApi.overview).mockResolvedValue({ counts: { open_tasks: 0, overdue_tasks: 0, completed_tasks: 0, unread_inbox: 0 }, recent_tasks: [], upcoming_meetings: [], task_statuses: [] })
    const rendered = renderHome('/workspace/')
    await waitFor(() => expect(homeApi.overview).toHaveBeenCalled())
    await waitFor(() => expect(rendered.container).toHaveTextContent('No tasks yet'))
    expect(screen.getByText('No upcoming meetings')).toBeInTheDocument()
    expect(screen.getByText('Home workspace · OWNER')).toBeInTheDocument()
  })

  it('loads the full task catalog only when editing a task from Overview', async () => {
    const user = userEvent.setup()
    renderHome('/workspace/')
    await screen.findByRole('heading', { name: /good to have you here/i })
    await waitFor(() => expect(homeApi.overview).toHaveBeenCalled())
    expect(homeApi.tasks).not.toHaveBeenCalled()
    await user.click(await screen.findByRole('button', { name: 'Edit' }))
    await waitFor(() => expect(homeApi.tasks).toHaveBeenCalled())
  })
})



