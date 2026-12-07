import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthProvider } from '../../auth/context/AuthContext'
import { restoreUser, updateDisplayName } from '../../auth/services/authService'
import type { UserProfile } from '../../auth/types/auth'
import { homeApi } from '../../home/homeService'
import { hierarchyApi } from '../../hierarchy/hierarchyService'
import { workspaceApi } from '../../workspaces/workspaceService'
import { chatApi, type ChatMessage } from '../../chat/chatService'
import WorkspaceHome from './WorkspaceHome'

vi.mock('../../auth/services/authService', () => ({
  confirmPasswordReset: vi.fn(), requestPasswordReset: vi.fn(), restoreUser: vi.fn(),
  signIn: vi.fn(), signOut: vi.fn(), signUp: vi.fn(), updateDisplayName: vi.fn(),
}))
vi.mock('../../chat/chatService', () => ({ chatApi: { taskMessages: vi.fn(), taskMentionCandidates: vi.fn(), sendTaskMessage: vi.fn(), markTaskRead: vi.fn() } }))
vi.mock('../../chat/useChatSocket', () => ({ useChatSocket: () => ({ connected: false, send: () => {} }) }))
vi.mock('../../home/homeService', () => ({
  homeApi: {
    overview: vi.fn(), overviewAllTasks: vi.fn(), overviewTaskViewPreference: vi.fn(), saveOverviewTaskViewPreference: vi.fn(), overviewPreferences: vi.fn(), saveOverviewPreferences: vi.fn(), tasks: vi.fn(), statuses: vi.fn(), tasksForWorkspace: vi.fn(), statusesForWorkspace: vi.fn(), addStatus: vi.fn(), saveTask: vi.fn(), updateTask: vi.fn(), updateTaskStatus: vi.fn(), taskActivity: vi.fn(),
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

function renderHome(path = '/workspace/my-tasks?view=all&layout=list') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const rendered = render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[path]}><AuthProvider><WorkspaceHome /></AuthProvider></MemoryRouter></QueryClientProvider>)
  return { ...rendered, client }
}

describe('Workboard Home interactions', () => {
  it('opens the avatar menu, saves a display name and reflects it in the menu', async () => {
    const user = userEvent.setup()
    vi.mocked(updateDisplayName).mockResolvedValue({ ...profile, full_name: 'Updated Member' })
    renderHome()
    const avatar = await screen.findByRole('button', { name: 'Account menu' })
    await user.click(avatar)
    const account = screen.getByRole('region', { name: 'Account options' })
    expect(within(account).getByText(profile.email)).toBeInTheDocument()
    await user.tab()
    expect(within(account).getByRole('link', { name: 'My profile' })).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(avatar).toHaveFocus()
    expect(account).not.toBeInTheDocument()
    await user.click(avatar)
    await user.click(screen.getByRole('link', { name: 'My profile' }))
    expect(await screen.findByRole('heading', {name: 'My Profile', level: 1})).toBeInTheDocument()
    expect(screen.getByRole('heading', {name: 'Sign-in details'})).toBeInTheDocument()
    const form = await screen.findByRole('form', {name: 'My profile'})
    const field = within(form).getByRole('textbox', { name: 'Display name' })
    await user.clear(field)
    await user.type(field, 'Updated Member')
    await user.click(within(form).getByRole('button', { name: 'Save profile' }))
    await waitFor(() => expect(updateDisplayName).toHaveBeenCalledWith('Updated Member'))
    await user.click(avatar)
    expect(within(screen.getByRole('region', { name: 'Account options' })).getByText('Updated Member')).toBeInTheDocument()
  })

  it('creates from the top bar without leaving Overview and searches workspace tasks with Ctrl+K', async () => {
    renderHome('/workspace/')
    const quickCreate = await screen.findByRole('button', { name: 'Create task from top bar' })
    await waitFor(() => expect(quickCreate).toBeEnabled())
    fireEvent.click(quickCreate)
    const dialog = await screen.findByRole('dialog', {name:'Create a task'})
    expect(within(dialog).getByPlaceholderText('Task name')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'My Tasks' })).not.toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    fireEvent.keyDown(window, {key:'k', ctrlKey:true})
    const input = screen.getByRole('searchbox', { name: 'Search workspace tasks' })
    expect(input).toHaveFocus()
    fireEvent.change(input,{target:{value:'Plan launch'}})
    fireEvent.submit(input.closest('form')!)
    expect(await screen.findByRole('heading', { name: 'My Tasks' })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Search your tasks' })).toHaveValue('Plan launch')
  }, 15000)

  it('keeps a Business Analyst out of workspace administration settings', async () => {
    vi.mocked(workspaceApi.list).mockResolvedValue([{...workspace, role:'MEMBER', work_role:'BUSINESS_ANALYST', effective_permissions:{view_analytics:true}}])
    renderHome('/workspace/settings?section=access')
    expect(await screen.findByRole('heading', {name:'Personal preferences'})).toBeInTheDocument()
    expect(screen.queryByRole('button', {name:'People & access'})).not.toBeInTheDocument()
    expect(screen.queryByRole('button', {name:'Workspace & calendar'})).not.toBeInTheDocument()
  })

  it('does not render cross-workspace reports when opened by a team-only Developer', async () => {
    vi.mocked(workspaceApi.list).mockResolvedValue([{...workspace, role:'MEMBER', work_role:'DEVELOPER'}])
    renderHome('/workspace/dashboard')
    expect(await screen.findByText('Not available for your workspace role')).toBeInTheDocument()
    expect(screen.queryByRole('button', {name:'Connectors'})).not.toBeInTheDocument()
    expect(screen.queryByRole('button', {name:'Create task from top bar'})).not.toBeInTheDocument()
    expect(screen.getByRole('link', {name:'Open My Tasks'})).toBeInTheDocument()
  })

  it('renders shared Developer tasks with read-only details and no editing controls', async () => {
    const user=userEvent.setup()
    vi.mocked(workspaceApi.list).mockResolvedValue([{...workspace, role:'MEMBER', work_role:'DEVELOPER'}])
    vi.mocked(homeApi.tasksForWorkspace).mockResolvedValue([{...task,visible_collaboration_team_ids:['team-1']}])
    renderHome('/workspace/my-tasks')
    const taskButton=await screen.findByRole('button',{name:/Plan launch/})
    await user.click(taskButton)
    const detail=await screen.findByRole('dialog',{name:'Plan launch'})
    expect(within(detail).getByText('READ-ONLY TASK')).toBeInTheDocument()
    expect(within(detail).queryByRole('button',{name:/save|edit|add subtask/i})).not.toBeInTheDocument()
    expect(screen.queryByRole('button',{name:'Create task from top bar'})).not.toBeInTheDocument()
    expect(homeApi.tasksForWorkspace).toHaveBeenCalledWith(workspace.id)
  },15000)

  it('opens Workspace workflows in a dialog and closes without saving', async () => {
    const user=userEvent.setup()
    renderHome('/workspace/settings?section=workflows')
    const manage=await screen.findByRole('button',{name:/Manage columns/i})
    await user.click(manage)
    const modal=screen.getByRole('dialog',{name:'Manage board columns'})
    expect(within(modal).getByRole('button',{name:'Add Done status'})).toBeInTheDocument()
    expect(within(modal).getByRole('textbox',{name:'New task status'})).toBeInTheDocument()
    await user.click(within(modal).getByRole('button',{name:'Done'}))
    expect(manage).toHaveFocus()
    expect(homeApi.addStatus).not.toHaveBeenCalled()
  },15000)

  it('opens the workspace Inbox from the notifications bell', async () => {
    const user = userEvent.setup()
    renderHome('/workspace/')
    await user.click(await screen.findByRole('link', { name: /^Notifications/ }))
    expect(await screen.findByRole('heading', { name: 'Inbox' })).toBeInTheDocument()
  })


  beforeEach(() => {
    if (!HTMLDialogElement.prototype.showModal) HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
    if (!HTMLDialogElement.prototype.close) HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
    vi.clearAllMocks()
    localStorage.clear()
    vi.mocked(homeApi.inbox).mockResolvedValue([])
    vi.mocked(restoreUser).mockResolvedValue(profile)
    vi.mocked(homeApi.tasks).mockResolvedValue([task])
    vi.mocked(homeApi.overview).mockResolvedValue({ counts: { open_tasks: 1, overdue_tasks: 0, completed_tasks: 0, unread_inbox: 0 }, recent_tasks: [task], upcoming_meetings: [], task_statuses: [] })
    const viewStatuses = [{ code: 'TODO', name: 'To do', category: 'NOT_STARTED' as const, color: '#8991a2', position: 0 }, { code: 'IN_PROGRESS', name: 'In progress', category: 'ACTIVE' as const, color: '#6855df', position: 1 }]
    const overviewTask = { ...task, available_statuses: viewStatuses, due_at: '2026-12-04', workspace_id: workspace.id, workspace_name: workspace.name, workspace_time_zone: 'Asia/Kolkata', subtasks: [{ ...task, id: 'subtask-1', title: 'Prepare release', parent: task.id, available_statuses: viewStatuses, due_at: '2026-12-05', workspace_id: workspace.id, workspace_name: workspace.name, workspace_time_zone: 'Asia/Kolkata' }] }
    vi.mocked(homeApi.overviewAllTasks).mockResolvedValue({ counts: { open_tasks: 1, overdue_tasks: 0, completed_tasks: 0, unread_inbox: 0 }, recent_tasks: [overviewTask], upcoming_meetings: [], task_statuses: [], workspaces: [{ id: workspace.id, name: workspace.name, time_zone: 'Asia/Kolkata', role: 'OWNER' }], count: 1, task_count: 2, limit: 200, offset: 0, next_offset: null, results: [overviewTask] })
    vi.mocked(homeApi.overviewTaskViewPreference).mockResolvedValue({ scope: 'ALL_WORKSPACES', configuration: { view: 'TABLE', workspace_filter: 'ALL' }, configured: false })
    vi.mocked(homeApi.saveOverviewTaskViewPreference).mockImplementation(async (scope, configuration) => ({ scope, configuration, configured: true }))
    vi.mocked(homeApi.overviewPreferences).mockResolvedValue({widgets:[],configured:false})
    vi.mocked(homeApi.saveOverviewPreferences).mockImplementation(async widgets=>({widgets,configured:true}))
    vi.mocked(homeApi.statuses).mockResolvedValue([])
    vi.mocked(homeApi.tasksForWorkspace).mockResolvedValue([])
    vi.mocked(homeApi.statusesForWorkspace).mockResolvedValue([])
    vi.mocked(homeApi.meetings).mockResolvedValue([])
    vi.mocked(homeApi.saveTask).mockResolvedValue(task)
    vi.mocked(homeApi.updateTask).mockResolvedValue(task)
    vi.mocked(homeApi.updateTaskStatus).mockResolvedValue({ ...task, status: 'IN_PROGRESS' })
    vi.mocked(homeApi.taskActivity).mockResolvedValue([])
    vi.mocked(homeApi.taskComments).mockResolvedValue([])
    vi.mocked(chatApi.taskMessages).mockResolvedValue({ results: [], has_more: false })
    vi.mocked(chatApi.taskMentionCandidates).mockResolvedValue([])
    vi.mocked(chatApi.markTaskRead).mockResolvedValue(undefined as never)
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
    vi.mocked(workspaceApi.teams).mockResolvedValue([{id:'team-1',workspace:workspace.id,parent_id:null,parent_name:null,child_team_count:0,name:'Delivery',description:'',member_count:1,is_member:true,created_by:null,created_at:'2026-11-26T00:00:00Z',updated_at:'2026-11-26T00:00:00Z'}])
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

  it('switches to the workspace in a portfolio link before querying its lists', async () => {
    const otherWorkspace = { ...workspace, id: 'workspace-2', name: 'Delivery workspace' }
    const linkedSpace = { id: 'space-2', name: 'Platform', position: 0 }
    vi.mocked(workspaceApi.list).mockResolvedValue([workspace, otherWorkspace])
    localStorage.setItem('active-workspace-id', workspace.id)
    vi.spyOn(hierarchyApi, 'spaces').mockResolvedValue([linkedSpace])
    vi.spyOn(hierarchyApi, 'folders').mockResolvedValue([])
    vi.spyOn(hierarchyApi, 'groups').mockResolvedValue([])
    vi.spyOn(hierarchyApi, 'statuses').mockResolvedValue({ inherited: true, statuses: [] })
    const lists = vi.spyOn(hierarchyApi, 'lists').mockImplementation(async () => {
      expect(localStorage.getItem('active-workspace-id')).toBe(otherWorkspace.id)
      return [{ id: 'portfolio-2', name: 'Release portfolio', space: linkedSpace.id, folder: null, position: 0 }]
    })
    renderHome('/workspace/spaces?workspace=workspace-2&portfolio=portfolio-2')
    expect(await screen.findByRole('heading', { name: 'Release portfolio' })).toBeVisible()
    expect(lists).toHaveBeenCalledOnce()
  })

  it('does not look up portfolio link contents in a workspace the user cannot access', async () => {
    const lists = vi.spyOn(hierarchyApi, 'lists')
    renderHome('/workspace/spaces?workspace=not-member&portfolio=portfolio-2')
    expect(await screen.findByRole('alert')).toHaveTextContent('This portfolio is unavailable or you do not have access.')
    expect(lists).not.toHaveBeenCalled()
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

  it('finds a matching nested subtask and clears the task filters', async () => {
    const user = userEvent.setup()
    const child = { ...task, id: 'child-filter', parent: task.id, title: 'Prepare handover', description: 'Record the new escalation process' }
    vi.mocked(homeApi.tasks).mockResolvedValue([{ ...task, subtasks: [child] }, child])
    renderHome()
    expect(await screen.findByRole('button', { name: 'Plan launch' })).toBeInTheDocument()
    const search = screen.getByRole('textbox', { name: 'Search your tasks' })
    fireEvent.change(search, { target: { value: 'escalation' } })
    expect(await screen.findByRole('button', { name: 'Prepare handover' })).toBeVisible()
    expect(screen.getAllByRole('button', { name: 'Prepare handover' })).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: 'Table' }))
    expect(screen.getByRole('button', { name: 'Prepare handover' })).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(search).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Plan launch' })).toBeVisible()
  })

  it('retries task loading instead of showing an empty task list on error', async () => {
    const user = userEvent.setup()
    vi.mocked(homeApi.tasks).mockRejectedValueOnce(new Error('Offline')).mockResolvedValue([task])
    renderHome()
    const error = await screen.findByRole('alert')
    expect(error).toHaveTextContent('Could not load tasks.')
    expect(screen.queryByText('Nothing on your list yet')).not.toBeInTheDocument()
    await user.click(within(error).getByRole('button', { name: 'Retry tasks' }))
    expect(await screen.findByRole('button', { name: 'Plan launch' })).toBeVisible()
  })

  it('opens a modal without replacing the task list and returns focus when canceled', async () => {
    const user = userEvent.setup()
    renderHome()
    const trigger = await screen.findByRole('button', { name: 'New Task' })
    expect(screen.queryByRole('dialog', { name: 'Create a task' })).not.toBeInTheDocument()
    await user.click(trigger)
    const modal = screen.getByRole('dialog', { name: 'Create a task' })
    expect(modal).toHaveAttribute('open')
    expect(within(modal).getByRole('textbox', { name: 'Task name' })).toHaveFocus()
    expect(within(modal).queryByLabelText('Review policy', { selector: 'select' })?.closest('details')).not.toHaveAttribute('open')
    await user.type(within(modal).getByRole('textbox', { name: 'Task name' }), 'Draft only')
    await user.click(within(modal).getByRole('button', { name: 'Cancel' }))
    expect(modal).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
    expect(homeApi.saveTask).not.toHaveBeenCalled()
    await user.click(trigger)
    expect(screen.getByRole('textbox', { name: 'Task name' })).toHaveValue('')
    fireEvent(screen.getByRole('dialog', { name: 'Create a task' }), new Event('cancel', { cancelable: true }))
    expect(trigger).toHaveFocus()
  })

  it('preserves the selected Board view and prefills the status of its lane', async () => {
    const user = userEvent.setup()
    renderHome()
    const board = await screen.findByRole('button', { name: /^Kanban$/ })
    await user.click(board)
    const lane = screen.getByRole('button', { name: 'Add task to Blocked' })
    await user.click(lane)
    const modal = screen.getByRole('dialog', { name: 'Create a task' })
    expect(within(modal).getByLabelText('Status')).toHaveValue('BLOCKED')
    await user.click(within(modal).getByRole('button', { name: 'Cancel' }))
    expect(board).toHaveAttribute('aria-pressed', 'true')
    expect(lane).toHaveFocus()
  })

  it('keeps the draft available when saving fails', async () => {
    const user = userEvent.setup()
    vi.mocked(homeApi.saveTask).mockRejectedValueOnce(new Error('Unavailable'))
    renderHome()
    await user.click(await screen.findByRole('button', { name: 'New Task' }))
    const modal = screen.getByRole('dialog', { name: 'Create a task' })
    const title = within(modal).getByRole('textbox', { name: 'Task name' })
    await user.type(title, 'Retry the release')
    await user.click(within(modal).getByRole('button', { name: 'Create task' }))
    expect(await within(modal).findByRole('alert')).toBeVisible()
    expect(title).toHaveValue('Retry the release')
    await user.click(within(modal).getByRole('button', { name: 'Create task' }))
    await waitFor(() => expect(modal).not.toBeInTheDocument())
  })

  it('offers a manual accountable person when the assignee has no reporting manager', async () => {
    const user = userEvent.setup()
    renderHome()
    await user.click(await screen.findByRole('button', { name: 'New Task' }))
    const modal = screen.getByRole('dialog', { name: 'Create a task' })
    await user.type(within(modal).getByRole('textbox', { name: 'Task name' }), 'Personal task')
    await user.click(within(modal).getByLabelText('Assign to me'))
    const submit = within(modal).getByRole('button', { name: 'Create task' })
    expect(submit).toBeDisabled()
    await user.selectOptions(within(modal).getByLabelText('Accountable person'), 'user-2')
    await user.click(submit)
    await waitFor(() => expect(homeApi.saveTask).toHaveBeenCalledWith(expect.objectContaining({
      assignee_ids: [profile.id], accountable_person_id: 'user-2', accountability_source: 'MANUAL',
    })))
  })


  it('requires a reviewer before creating a task with review enabled', async () => {
    const user = userEvent.setup()
    renderHome()
    await user.click(await screen.findByRole('button', { name: 'New Task' }))
    fireEvent.change(await screen.findByRole('textbox', { name: 'Task name' }), { target: { value: 'Review release notes' } })
    await user.click(screen.getByText('More options'))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Review policy' }), 'ANY')
    const submit = screen.getByRole('button', { name: /^Create task$/ })
    expect(submit).toBeDisabled()
    expect(screen.getByText('Select at least one reviewer or choose No review.')).toBeVisible()
    expect(homeApi.saveTask).not.toHaveBeenCalled()
    await user.selectOptions(screen.getByRole('combobox', { name: 'Review policy' }), 'NONE')
    await user.click(submit)
    await waitFor(() => expect(homeApi.saveTask).toHaveBeenCalledWith(expect.objectContaining({ title: 'Review release notes', review_policy: 'NONE' })))
  })

  it('creates a task from My Tasks', async () => {
    const user = userEvent.setup()
    renderHome()
    await user.click(await screen.findByRole('button', { name: 'New Task' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Task name' }), { target: { value: 'Release checklist' } })
    fireEvent.input(screen.getByLabelText('Due date'), { target: { value: '2026-12-08' } })
    await user.click(screen.getByRole('button', { name: /^Create task$/i }))
    await waitFor(() => expect(homeApi.saveTask).toHaveBeenCalledWith(expect.objectContaining({ title: 'Release checklist', status: 'TODO', due_at: '2026-12-08T00:00:00.000Z' })))
  })

  it('shows workspace tasks in the Overview table, collapses subtasks, and displays them in Calendar and Gantt', async () => {
    const user = userEvent.setup()
    renderHome('/workspace/')
    await waitFor(() => expect(homeApi.overviewAllTasks).toHaveBeenCalled())
    await screen.findByRole('textbox', { name: 'Search all tasks' })
    const panel = await screen.findByRole('region', { name: 'All workspace tasks' })
    expect(await within(panel).findByRole('button', { name: 'Plan launch' })).toBeVisible()
    expect(within(panel).getByRole('button', { name: 'Prepare release' })).toBeVisible()
    await user.click(within(panel).getByRole('button', { name: 'Hide subtasks for Plan launch' }))
    expect(within(panel).queryByRole('button', { name: 'Prepare release' })).not.toBeInTheDocument()
    await user.click(within(panel).getByRole('button', { name: 'Status for Plan launch' }))
    await user.click(within(panel).getByRole('button', { name: 'In progress' }))
    await waitFor(() => expect(homeApi.updateTask).toHaveBeenCalledWith(expect.objectContaining({ id: task.id, status: 'IN_PROGRESS' }), workspace.id))
    await user.click(within(panel).getByRole('button', { name: 'Calendar' }))
    expect(await within(panel).findByRole('button', { name: /^Plan launch/ })).toBeVisible()
    await user.click(within(panel).getByRole('button', { name: 'Gantt' }))
    await user.click(within(panel).getByRole('button', { name: 'Fit schedule' }))
    expect(await within(panel).findByRole('button', { name: /^Plan launch/ })).toBeVisible()
    expect(homeApi.overviewAllTasks).toHaveBeenCalledWith(expect.objectContaining({ date_from: expect.any(String), date_to: expect.any(String), limit: 200 }))
  })

  it('keeps dependency warnings separate from Kanban status and moves cards by keyboard-accessible controls', async () => {
    const user = userEvent.setup()
    const statuses = [
      {code:'TODO',name:'Assigned',category:'NOT_STARTED' as const,color:'#777777',position:0},
      {code:'IN_PROGRESS',name:'In progress',category:'ACTIVE' as const,color:'#6655dd',position:1},
      {code:'BLOCKED',name:'Blocked',category:'ACTIVE' as const,color:'#b12848',position:2},
    ]
    const waiting = {...task,id:'waiting',title:'Waiting card',is_blocked:true,due_at:'2010-01-01',workspace_id:workspace.id,workspace_name:workspace.name,available_statuses:statuses}
    const clear = {...task,id:'ready',title:'Ready card',workspace_id:workspace.id,workspace_name:workspace.name,available_statuses:statuses}
    vi.mocked(homeApi.overviewAllTasks).mockResolvedValue({counts:{open_tasks:2,overdue_tasks:1,completed_tasks:0,unread_inbox:0},recent_tasks:[waiting,clear],upcoming_meetings:[],task_statuses:[],workspaces:[{id:workspace.id,name:workspace.name,role:'OWNER',time_zone:'Asia/Kolkata'}],count:2,task_count:2,limit:200,offset:0,next_offset:null,results:[waiting,clear]})
    renderHome('/workspace/')
    await screen.findByRole('navigation',{name:'Task views'})
    const panel = screen.getByRole('region',{name:'All workspace tasks'})
    await user.click(within(panel).getByRole('button',{name:'Kanban'}))
    const board = await within(panel).findByRole('region',{name:'Kanban board'})
    const assigned = within(board).getByRole('region',{name:'Assigned column'})
    expect(within(assigned).getByText('Waiting on dependency')).toBeVisible()
    expect(within(assigned).getByText(/^Overdue/)).toBeVisible()
    expect(within(assigned).queryByText('Normal')).not.toBeInTheDocument()
    const waitingMenu = within(assigned).getByRole('combobox',{name:'Move Waiting card'})
    expect(within(waitingMenu).queryByRole('option',{name:'In progress'})).not.toBeInTheDocument()
    expect(within(board).getByRole('region',{name:'Blocked column'})).toHaveTextContent('Drop tasks here')
    await user.click(within(panel).getByRole('checkbox',{name:'Hide empty columns'}))
    expect(within(board).queryByRole('region',{name:'Blocked column'})).not.toBeInTheDocument()
    await user.selectOptions(within(assigned).getByRole('combobox',{name:'Move Ready card'}),'IN_PROGRESS')
    await waitFor(()=>expect(homeApi.updateTask).toHaveBeenCalledWith(expect.objectContaining({id:'ready',status:'IN_PROGRESS'}),workspace.id))
    expect(screen.getAllByRole('combobox',{name:'Workspace selector'})).toHaveLength(1)
    expect(screen.queryByRole('combobox',{name:'Active workspace'})).not.toBeInTheDocument()
  })

  it('groups Kanban cards, clears due filter chips, and preselects a column status for a new task', async () => {
    const user=userEvent.setup()
    const statuses=[
      {code:'TODO',name:'Assigned',category:'NOT_STARTED' as const,color:'#6b7280',position:0},
      {code:'IN_PROGRESS',name:'In progress',category:'ACTIVE' as const,color:'#2563eb',position:1},
    ]
    const urgent={...task,title:'Urgent follow-up',priority:'URGENT' as const,due_at:'2010-01-01',workspace_id:workspace.id,workspace_name:workspace.name,workspace_time_zone:'Asia/Kolkata',available_statuses:statuses}
    const routine={...urgent,id:'routine',title:'Routine follow-up',priority:'NORMAL' as const,due_at:null}
    vi.mocked(homeApi.overviewAllTasks).mockResolvedValue({counts:{open_tasks:2,overdue_tasks:1,completed_tasks:0,unread_inbox:0},recent_tasks:[urgent,routine],upcoming_meetings:[],task_statuses:[],workspaces:[{id:workspace.id,name:workspace.name,role:'OWNER',time_zone:'Asia/Kolkata'}],count:2,task_count:2,limit:200,offset:0,next_offset:null,results:[urgent,routine]})
    renderHome('/workspace/')
    const views=await screen.findByRole('navigation',{name:'Task views'})
    await user.click(within(views).getByRole('button',{name:'Kanban'}))
    const board=await screen.findByRole('region',{name:'Kanban board'})
    await user.selectOptions(screen.getByRole('combobox',{name:'Group by'}),'PRIORITY')
    expect(within(board).getByRole('heading',{name:/Urgent 1 task/i})).toBeVisible()
    await user.selectOptions(screen.getByRole('combobox',{name:/^Due$/}),'OVERDUE')
    expect(within(board).queryByRole('button',{name:'Routine follow-up'})).not.toBeInTheDocument()
    expect(within(board).getByRole('button',{name:'Urgent follow-up'})).toBeVisible()
    await user.click(screen.getByRole('button',{name:'Remove due date filter'}))
    expect(within(board).getByRole('button',{name:'Routine follow-up'})).toBeVisible()
    await user.selectOptions(screen.getByRole('combobox',{name:'Group by'}),'NONE')
    await user.click(within(board).getByRole('button',{name:'New task in In progress'}))
    expect(within(screen.getByRole('dialog',{name:'Create a task'})).getByLabelText('Status')).toHaveValue('IN_PROGRESS')
  },15000)

  it('opens an Overview task preview as a popup and restores focus to its board card', async () => {
    const user=userEvent.setup()
    renderHome('/workspace/')
    await user.click(within(await screen.findByRole('navigation',{name:'Task views'})).getByRole('button',{name:'Kanban'}))
    const board=await screen.findByRole('region',{name:'Kanban board'})
    const card=within(board).getByRole('button',{name:'Plan launch'})
    await user.click(card)
    const preview=screen.getByRole('dialog',{name:'Task preview: Plan launch'})
    expect(within(preview).getByRole('heading',{name:'Task properties'})).toBeVisible()
    await user.click(within(preview).getByRole('button',{name:/^Edit$/}))
    expect(screen.getByRole('dialog',{name:'Edit task: Plan launch'})).toBe(preview)
    expect(within(preview).getByRole('textbox',{name:'Task title'})).toHaveValue('Plan launch')
    await user.click(within(preview).getByRole('button',{name:'Close task details'}))
    expect(screen.queryByRole('dialog',{name:'Edit task: Plan launch'})).not.toBeInTheDocument()
    expect(card).toHaveFocus()
  },15000)

  it('opens and closes Overview’s New Task popup without changing screens', async () => {
    const user = userEvent.setup()
    renderHome('/workspace/')
    await screen.findByRole('button', { name: 'New task' })
    const panel = await screen.findByRole('region', { name: 'All workspace tasks' })
    const trigger = within(panel).getByRole('button', { name: 'New task' })
    await user.click(trigger)
    const popup = screen.getByRole('dialog', { name: 'Create a task' })
    expect(within(popup).getByText('Home workspace')).toBeVisible()
    expect(within(popup).getByRole('textbox', { name: 'Task name' })).toHaveFocus()
    await user.click(within(popup).getByRole('button', { name: 'Cancel' }))
    expect(trigger).toHaveFocus()
    expect(panel).toBeInTheDocument()
    expect(homeApi.saveTask).not.toHaveBeenCalled()
  })

  it('creates from Overview in the selected workspace without switching the active workspace', async () => {
    const user = userEvent.setup()
    const other = { ...workspace, id:'workspace-2', name:'Second workspace', slug:'second' }
    vi.mocked(workspaceApi.list).mockResolvedValue([workspace,other])
    vi.mocked(homeApi.overviewAllTasks).mockImplementation(async ()=>({ counts:{open_tasks:0,overdue_tasks:0,completed_tasks:0,unread_inbox:0},recent_tasks:[],upcoming_meetings:[],task_statuses:[],workspaces:[workspace,other].map(({id,name,role})=>({id,name,role,time_zone:'UTC'})),count:0,task_count:0,limit:200,offset:0,next_offset:null,results:[] }))
    renderHome('/workspace/')
    await screen.findByRole('combobox', { name: 'Filter by workspace' })
    const panel = await screen.findByRole('region', { name: 'All workspace tasks' })
    const scope = within(panel).getByRole('combobox', { name: 'Filter by workspace' })
    await user.selectOptions(scope, other.id)
    const trigger = within(panel).getByRole('button', { name: 'New task' })
    await user.click(trigger)
    const popup = screen.getByRole('dialog', { name: 'Create a task' })
    expect(within(popup).getByText(other.name)).toBeVisible()
    await user.type(within(popup).getByRole('textbox', { name: 'Task name' }), 'Prepare second workspace launch')
    await user.click(within(popup).getByRole('button', { name: 'Create task' }))
    await waitFor(()=>expect(homeApi.saveTask).toHaveBeenCalledWith(expect.objectContaining({title:'Prepare second workspace launch'}),other.id))
    expect(homeApi.statusesForWorkspace).toHaveBeenCalledWith(other.id)
    expect(homeApi.tasksForWorkspace).toHaveBeenCalledWith(other.id)
    expect(workspaceApi.members).toHaveBeenCalledWith(other.id)
    expect(localStorage.getItem('active-workspace-id')).toBe(workspace.id)
    await waitFor(()=>expect(popup).not.toBeInTheDocument())
    expect(scope).toHaveValue(other.id)
    expect(trigger).toHaveFocus()
  })


  it('opens the task board first and keeps Overview cards in a separate Insights tab', async () => {
    const user = userEvent.setup()
    renderHome('/workspace/')
    await waitFor(() => expect(homeApi.overviewAllTasks).toHaveBeenCalled())
    const panel = await screen.findByRole('region', { name: 'All workspace tasks' })
    expect(await within(panel).findByRole('button', { name: 'Plan launch' })).toBeVisible()
    expect(screen.getByRole('heading', { name: 'Workspace overview', level: 1 })).toHaveClass('sr-only')
    expect(screen.queryByText('Find tasks, check deadlines, and see what needs attention.')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Refresh overview' })).toBeVisible()
    expect(screen.queryByRole('region', { name: 'Overview cards' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: 'Insights' }))
    expect(await screen.findByRole('region', { name: 'Overview cards' })).toBeVisible()
    expect(screen.queryByRole('region', { name: 'All workspace tasks' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: 'All tasks' }))
    const restoredPanel = await screen.findByRole('region', { name: 'All workspace tasks' })
    expect(await within(restoredPanel).findByRole('button', { name: 'Plan launch' })).toBeVisible()
  })

  it('opens the separate reporting dashboard and saves priority colors per workspace', async () => {
    const user = userEvent.setup()
    vi.mocked(homeApi.overviewTaskViewPreference).mockResolvedValue({ scope: 'WORKSPACE', configuration: {}, configured: false })
    renderHome('/workspace/dashboard')
    expect(await screen.findByRole('heading', { name: 'Dashboard & reporting' })).toBeVisible()
    expect(await screen.findByRole('region', { name: 'Dashboard task list' })).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Dashboard settings' }))
    fireEvent.change(screen.getByLabelText('Urgent priority color'), { target: { value: '#1234ab' } })
    await user.click(screen.getByRole('button', { name: 'Save colors' }))
    await waitFor(() => expect(homeApi.saveOverviewTaskViewPreference).toHaveBeenCalledWith('WORKSPACE', expect.objectContaining({ priority_colors: expect.objectContaining({ URGENT: '#1234ab' }) }), workspace.id))
    await waitFor(() => expect((document.querySelector('.workboard-app') as HTMLElement).style.getPropertyValue('--priority-urgent')).toBe('#1234ab'))
  })

  it('returns from an Overview-linked task detail to the Overview page', async () => {
    const user = userEvent.setup()
    renderHome(`/workspace/my-tasks?view=all&task=${task.id}&workspace=${workspace.id}&return=overview`)
    expect(await screen.findByRole('region', { name: `Task details: ${task.title}` })).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Close task details' }))
    expect(await screen.findByRole('region', { name: 'All workspace tasks' })).toBeVisible()
  })

  it('creates a team task with human-only assignments and allocations', async () => {
    const user = userEvent.setup()
    renderHome()
    await user.click(await screen.findByRole('button', { name: 'New Task' }))
    await user.type(await screen.findByRole('textbox', { name: 'Task name' }), 'Prepare sprint plan')
    await user.selectOptions(screen.getByLabelText('Team'), 'team-1')
    expect(screen.queryByText(/AI agents/i)).not.toBeInTheDocument()
    await user.click(await screen.findByText(/Assignees · None/))
    await user.click(await within(screen.getByRole('group', { name: 'Task assignees' })).findByRole('checkbox', { name: 'Home Member' }))
    await user.selectOptions(screen.getByLabelText('Accountable person'), 'user-2')
    await user.click(screen.getByRole('button', { name: /^Create task$/i }))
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
    expect(screen.getByLabelText('Team')).toHaveValue('team-1')
    expect(screen.getByLabelText('Assign to me')).not.toBeChecked()
    await user.type(screen.getByRole('textbox', { name: 'Task name' }), 'Team handoff verification')
    await user.click(within(screen.getByRole('dialog', { name: 'Create a task' })).getByRole('button', { name: 'Create task' }))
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
    await user.click(await screen.findByRole('button', { name: 'New Task' }))
    fireEvent.change(await screen.findByRole('textbox', { name: 'Task name' }), { target: { value: 'Release checkpoint' } })
    await user.click(screen.getByText('More options'))
    await user.selectOptions(screen.getAllByRole('combobox', { name: 'Task type' }).at(-1)!, 'MILESTONE')
    await user.type(screen.getByRole('spinbutton', { name: 'Estimate (minutes)' }), '90')
    await user.type(screen.getByRole('textbox', { name: 'Tags' }), 'launch, review')
    fireEvent.change(screen.getByRole('textbox', { name: 'Checklist items' }), { target: { value: 'Review build\nNotify team' } })
    await user.click(screen.getByText('Dependencies · None'))
    await user.click(within(screen.getByRole('group', { name: 'Tasks this depends on' })).getByRole('checkbox', { name: 'Plan launch' }))
    await user.click(screen.getByRole('button', { name: /^Create task$/i }))
    await waitFor(() => expect(homeApi.saveTask).toHaveBeenCalledWith(expect.objectContaining({
      task_type: 'MILESTONE', time_estimate_minutes: 90, tags: ['launch', 'review'],
      checklist: [{ text: 'Review build', done: false }, { text: 'Notify team', done: false }], dependency_ids: ['task-1'],
    })))
  })

  it('defaults to an Overview-style grouped table and reuses the Gantt without loading Overview data', async () => {
    const user = userEvent.setup()
    vi.mocked(homeApi.tasks).mockResolvedValue([{ ...task, due_at:'2026-12-18T00:00:00.000Z', assignee_ids:['user-2'] }])
    renderHome('/workspace/my-tasks?view=all')
    const table = await screen.findByRole('region', { name: 'Scrollable task table' })
    expect(within(table).getByRole('columnheader', { name: 'Schedule' })).toBeVisible()
    expect(within(table).getByText('Teammate')).toBeVisible()
    const collapse = within(table).getByRole('button', { name: 'Collapse Assigned tasks' })
    await user.click(collapse)
    expect(within(table).queryByRole('button', { name: 'Plan launch' })).not.toBeInTheDocument()
    await user.click(within(table).getByRole('button', { name: 'Expand Assigned tasks' }))
    expect(within(table).getByRole('button', { name: 'Plan launch' })).toBeVisible()
    await user.click(screen.getByRole('button', { name: /^Gantt$/ }))
    expect(screen.getByRole('region', { name: 'Scrollable Gantt timeline' })).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Fit schedule' }))
    expect(screen.getByRole('button', { name: /^Plan launch/ })).toBeVisible()
    expect(homeApi.overviewAllTasks).not.toHaveBeenCalled()
    expect(homeApi.saveOverviewTaskViewPreference).not.toHaveBeenCalled()
  })


  it('groups secondary task controls and offers a docked or expanded detail panel', async () => {
    const user = userEvent.setup()
    renderHome()
    const taskButton = await screen.findByRole('button', { name: 'Plan launch' })
    const saved = screen.getByText('Saved views', { selector: 'summary' })
    expect(saved.closest('details')).not.toHaveAttribute('open')
    await user.click(saved)
    expect(screen.getByLabelText('Save current view')).toBeVisible()
    const options = screen.getByText('Filters', { selector: 'summary' })
    await user.click(options)
    expect(saved.closest('details')).not.toHaveAttribute('open')
    expect(screen.getByLabelText('Sort tasks')).toBeVisible()
    await user.selectOptions(screen.getByLabelText('Sort tasks'), 'TITLE')
    await user.keyboard('{Escape}')
    expect(options).toHaveFocus()
    await user.click(taskButton)
    const detail = await screen.findByRole('region', { name: 'Task details: Plan launch' })
    const close = within(detail).getByRole('button', { name: 'Close task details' })
    expect(close).toHaveFocus()
    expect(detail.parentElement).toHaveClass('task-workspace-docked')
    await user.click(within(detail).getByRole('button', { name: 'Expand task details' }))
    expect(detail.parentElement).not.toHaveClass('task-workspace-docked')
    await user.click(within(detail).getByRole('button', { name: 'Dock task details' }))
    expect(detail.parentElement).toHaveClass('task-workspace-docked')
    await user.click(close)
    expect(taskButton).toHaveFocus()
  })


  it('opens the task workspace and saves its fields', async () => {
    const user = userEvent.setup()
    renderHome()
    await user.click(await screen.findByRole('button', { name: 'Plan launch' }))
    await user.click(await screen.findByRole('button', { name: /^edit$/i }))
    const title = await screen.findByRole('textbox', { name: 'Task title' })
    await user.clear(title)
    await user.type(title, 'Launch plan')
    await user.selectOptions(screen.getAllByRole('combobox', { name: 'Task type' }).at(-1)!, 'MILESTONE')
    fireEvent.change(screen.getAllByRole('combobox', { name: 'Task priority' }).at(-1)!, { target: { value: 'HIGH' } })
    fireEvent.change(screen.getByRole('textbox', { name: 'Task tags' }), { target: { value: 'launch, review' } })
    await user.click(screen.getByText('Select a team and members'))
    await user.click(screen.getAllByRole('checkbox').find(element => element.getAttribute('aria-label') === 'Teammate')!)
    expect(screen.getAllByRole('checkbox').find(element => element.getAttribute('aria-label') === 'Teammate')).toBeChecked()
    await user.selectOptions(screen.getByRole('combobox', { name: 'Accountable person' }), 'user-2')
    await user.click(screen.getByText('Planning & review'))
    await user.click(screen.getByText('Add reviewers'))
    await user.click(await screen.findByLabelText('Reviewer Teammate'))
    await user.selectOptions(screen.getAllByRole('combobox', { name: 'Review policy' }).at(-1)!, 'ALL')
    fireEvent.change(screen.getByLabelText('Dependency buffer in minutes'), { target: { value: '120' } })
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(homeApi.updateTask).toHaveBeenCalledWith(expect.objectContaining({ id: task.id, title: 'Launch plan', task_type: 'MILESTONE', priority: 'HIGH', tags: ['launch', 'review'], assignee_ids: ['user-2'], accountable_person_id: 'user-2', reviewer_ids: ['user-2'], review_policy: 'ALL', dependency_buffer_minutes: 120 })))
  }, 15000)

  it('updates status in task details and shows the activity timeline', async () => {
    const user = userEvent.setup()
    const assignment = { id: 'audit-1', label: 'Assignment updated', details: '', actor_name: 'Teammate', created_at: '2026-12-05T10:00:00Z' }
    const change = { id: 'audit-2', label: 'Status changed', details: 'To do to In progress', actor_name: profile.full_name, created_at: '2026-12-05T11:00:00Z' }
    vi.mocked(homeApi.taskActivity).mockResolvedValueOnce([assignment]).mockResolvedValue([change, assignment])
    renderHome()
    await user.click(await screen.findByRole('button', { name: /^Plan launch$/ }))
    const detail = screen.getByRole('region', { name: 'Task details: Plan launch' })
    expect(await within(detail).findByText('Assignment updated')).toBeVisible()
    expect(within(detail).queryByText('Status changed')).not.toBeInTheDocument()
    const status = within(detail).getByRole('button', { name: 'Status for Plan launch' })
    await user.click(status)
    await user.click(within(detail).getByRole('button', { name: /^In Progress$/i }))
    await waitFor(() => expect(status).toHaveTextContent(/In Progress/i))
    expect(homeApi.updateTaskStatus).toHaveBeenCalledWith(task.id, 'IN_PROGRESS', workspace.id)
    expect(homeApi.taskActivity).toHaveBeenCalledWith(task.id, workspace.id)
    expect(await within(detail).findByText('Status changed')).toBeVisible()
    expect(await within(detail).findByText('Assignment updated')).toBeVisible()
  }, 15000)

  it('starts the per-task stopwatch from task details', async () => {
    const user = userEvent.setup()
    renderHome()
    await user.click(await screen.findByRole('button', { name: 'Plan launch' }))
    await user.type(screen.getByRole('textbox', { name: 'Timer note' }), 'Implement feature')
    await user.click(screen.getByRole('button', { name: 'Start timer' }))
    await waitFor(() => expect(homeApi.startTaskTimer).toHaveBeenCalledWith(task.id, { note: 'Implement feature', is_billable: false, tags: [] }))
  }, 15000)

  it('creates a workspace custom field from task details', async () => {
    const user = userEvent.setup()
    renderHome()
    await user.click(await screen.findByRole('button', { name: 'Plan launch' }))
    await user.click(await screen.findByRole('button', { name: /^edit$/i }))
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
    await user.click(await screen.findByRole('button', { name: /^edit$/i }))
    await user.click(screen.getByText('Planning & review'))
    fireEvent.change(await screen.findByLabelText('Planned start'), { target: { value: '2026-12-01' } })
    fireEvent.change(screen.getByLabelText('Planned duration in minutes'), { target: { value: '4800' } })
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(homeApi.updateTask).toHaveBeenCalledWith(expect.objectContaining({ planned_start_date: '2026-12-01', planned_duration_minutes: 4800 })))
    await user.click(await screen.findByRole('button', { name: /^edit$/i }))
    await user.type(screen.getByRole('textbox', { name: 'Task description' }), 'Unsaved draft')
    fireEvent.change(screen.getByLabelText('Updated progress percent'), { target: { value: '25' } })
    await user.type(screen.getByLabelText('Progress update note'), 'Core flow complete')
    await user.click(screen.getByRole('button', { name: 'Record progress update' }))
    await waitFor(() => expect(homeApi.addProgressUpdate).toHaveBeenCalledWith(task.id, { progress_percent: 25, note: 'Core flow complete' }))
    expect(screen.getByRole('textbox', { name: 'Task description' })).toHaveValue('Unsaved draft')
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
    await user.click(await screen.findByRole('button', { name: /^edit$/i }))
    await user.click(await screen.findByRole('button', { name: 'Generate work plan' }))
    await waitFor(() => expect(homeApi.generateWorkPlan).toHaveBeenCalledWith(task.id, { slice_percent: 25, start_date: '2026-12-01', end_date: '2026-12-10' }))
  }, 15000)

  it('can request a review when an assigned reviewer policy is configured', async () => {
    const user = userEvent.setup()
    vi.mocked(homeApi.tasks).mockResolvedValue([{ ...task, reviewer_ids: ['user-2'], review_policy: 'ANY' }])
    renderHome()
    await user.click(await screen.findByRole('button', { name: 'Plan launch' }))
    await user.click(await screen.findByRole('button', { name: /^edit$/i }))
    await user.click(await screen.findByRole('button', { name: 'Request review' }))
    await waitFor(() => expect(homeApi.requestReview).toHaveBeenCalledWith(task.id))
  })

  it('loads and posts comments in the task detail workspace', async () => {
    const message: ChatMessage = { id: 'task-comment', task: task.id, author: profile.id, author_name: profile.full_name, parent: null, body: 'Build is ready for review', reply_count: 0, edited_at: null, deleted_at: null, mentioned_user_ids: [], attachments: [], reactions: [], created_at: '2026-11-26T00:00:00Z' }
    vi.mocked(chatApi.taskMessages).mockResolvedValue({ results: [message], has_more: false })
    vi.mocked(chatApi.sendTaskMessage).mockResolvedValue({ ...message, id: 'task-comment-2', body: 'QA can begin' })
    const user = userEvent.setup()
    renderHome()
    await user.click(await screen.findByRole('button', { name: 'Plan launch' }))
    expect(await screen.findByText('Build is ready for review')).toBeInTheDocument()
    expect(chatApi.taskMessages).toHaveBeenCalledWith(task.id)
    await user.type(screen.getByRole('textbox', { name: 'Write a message' }), 'QA can begin')
    await user.click(screen.getByRole('button', { name: /^send$/i }))
    expect(await screen.findByText('QA can begin')).toBeVisible()
    expect(chatApi.sendTaskMessage).toHaveBeenCalledWith(task.id, expect.objectContaining({ parent: null, body: 'QA can begin' }))
  })

  it('switches task views and groups board tasks by status', async () => {
    const user = userEvent.setup()
    vi.mocked(homeApi.tasks).mockResolvedValue([task, { ...task, id: 'task-blocked', title: 'Waiting on handoff', status: 'BLOCKED' }])
    renderHome()
    await user.click(await screen.findByRole('button', { name: 'Kanban' }))
    const lane = (await screen.findByRole('heading', { name: /^assigned\s+1$/i })).closest('section')!
    expect(within(lane).getByRole('button', { name: 'Open task Plan launch' })).toBeVisible()
    const blockedLane = screen.getByRole('heading', { name: /^blocked\s+1$/i }).closest('section')!
    expect(within(blockedLane).getByRole('button', { name: 'Open task Waiting on handoff' })).toBeVisible()
    expect(within(lane).queryByRole('button', { name: 'Open task Waiting on handoff' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Calendar' }))
    expect(await screen.findByText(/^Unscheduled$/i)).toBeInTheDocument()
  })

  it('moves a task to another Board status column by drag and drop', async () => {
    const user = userEvent.setup()
    vi.mocked(homeApi.tasks).mockResolvedValue([
      task,
      { ...task, id: 'task-2', title: 'In progress task', status: 'IN_PROGRESS' },
    ])
    const rendered = renderHome()
    await waitFor(() => expect(rendered.client.getQueryState(['home-tasks', workspace.id])?.status).toBe('success'))
    await user.click(screen.getByRole('button', { name: 'Kanban' }))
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
    await user.click(await screen.findByRole('button', { name: 'Kanban' }))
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
    await userEvent.setup().click(screen.getByRole('button', { name: 'Kanban' }))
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
    expect(rendered.container.querySelectorAll('.calendar-day .calendar-task').length).toBe(1)
    await user.click(screen.getByRole('button', { name: 'Next month' }))
    const next = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
    expect(screen.getByRole('heading', { name: next })).toBeInTheDocument()
    expect(rendered.container.querySelectorAll('.calendar-day .calendar-task').length).toBe(0)
  })

  it('shows scheduled nested tasks and opens task details with its completion date', async () => {
    const user = userEvent.setup()
    const due = new Date(new Date().getFullYear(), new Date().getMonth(), 12, 12).toISOString()
    const completedAt = new Date(new Date().getFullYear(), new Date().getMonth(), 11, 12).toISOString()
    vi.mocked(homeApi.tasks).mockResolvedValue([{ ...task, due_at: due, completed_at: completedAt, subtasks: [{ ...task, id: 'child-1', title: 'Prepare checklist', parent: task.id, due_at: due, subtasks: [] }] }])
    const rendered = renderHome()
    await waitFor(() => expect(rendered.client.getQueryState(['home-tasks', workspace.id])?.status).toBe('success'))
    await user.click(screen.getByRole('button', { name: 'Calendar' }))
    const parentCard = await screen.findByRole('button', { name: /Plan launch, completed/ })
    expect(screen.getByRole('button', { name: /Subtask: Prepare checklist/ })).toBeInTheDocument()
    await user.click(parentCard)
    expect(await screen.findByText('Completed')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Subtasks' })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /Prepare checklist/ }).length).toBeGreaterThan(0)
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
    expect(screen.queryByRole('button', { name: 'Other member task' })).not.toBeInTheDocument()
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
    await userEvent.setup().click(screen.getByText('Filters', { selector: 'summary' }))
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

  it('saves appearance and the Teams layout for the signed-in account and can reset them', async () => {
    const user = userEvent.setup()
    renderHome('/workspace/settings?section=personal')
    await user.click(await screen.findByRole('radio', { name: /^Dark/ }))
    await user.click(screen.getByRole('radio', { name: 'Teal' }))
    const teamSettings = screen.getByRole('group', { name:'Default Teams layout' })
    await user.click(within(teamSettings).getByRole('radio', {name:'List'}))
    await user.click(screen.getByRole('checkbox', { name: /keep the navigation collapsed/i }))
    expect(JSON.parse(localStorage.getItem('workboard.personal.'+profile.id)!)).toMatchObject({theme:'dark',accent:'teal',teamLayout:'list',sidebarCollapsed:true})
    expect(document.querySelector('.workboard-app')).toHaveClass('dark','rail-collapsed')
    expect(document.querySelector('.workboard-app')).toHaveAttribute('data-personal-accent','teal')
    await user.click(screen.getByRole('button', {name:'Reset preferences'}))
    expect(screen.getByRole('radio', {name:/^System/})).toBeChecked()
    expect(within(teamSettings).getByRole('radio', {name:'Hierarchy'})).toBeChecked()
  }, 15000)

  it('creates a workspace and switches the active workspace', async () => {
    const user = userEvent.setup()
    renderHome('/workspace/')
    await user.click(await screen.findByRole('button', { name: 'Add workspace' }))
    await user.type(screen.getByRole('textbox', { name: 'Workspace name' }), 'Design team')
    await user.click(screen.getByRole('button', { name: 'Create workspace' }))
    await waitFor(() => expect(workspaceApi.create).toHaveBeenCalledWith('Design team'))
    expect(localStorage.getItem('active-workspace-id')).toBe('workspace-2')
  })

  it('shows a busy state instead of zero-valued metrics while Overview loads', async () => {
    vi.mocked(homeApi.overviewAllTasks).mockImplementation(() => new Promise(() => {}))
    renderHome('/workspace/')
    expect(await screen.findByRole('heading', { name: 'Workspace overview' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'All workspace tasks' })).toHaveAttribute('aria-busy', 'true')
  })

  it('shows an Overview error and retries the API request', async () => {
    const page = { counts: { open_tasks: 2, overdue_tasks: 0, completed_tasks: 1, unread_inbox: 0 }, recent_tasks: [task], upcoming_meetings: [], task_statuses: [], workspaces: [{ id: workspace.id, name: workspace.name, time_zone: 'Asia/Kolkata', role: 'OWNER' }], count: 1, task_count: 1, limit: 200, offset: 0, next_offset: null, results: [task] }
    vi.mocked(homeApi.overviewAllTasks).mockRejectedValueOnce(new Error('network unavailable')).mockResolvedValueOnce(page)
    const user = userEvent.setup()
    renderHome('/workspace/')
    expect(await screen.findByRole('alert')).toHaveTextContent('Overview data could not be loaded')
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(homeApi.overviewAllTasks).toHaveBeenCalledTimes(2))
    expect(screen.getByRole('heading', { name: 'Workspace overview' })).toBeInTheDocument()
  })

  it('filters all-workspace tasks by search and priority', async () => {
    const statuses = [{ code: 'TODO', name: 'To do', category: 'NOT_STARTED' as const, color: '#8991a2', position: 0 }, { code: 'IN_PROGRESS', name: 'In progress', category: 'ACTIVE' as const, color: '#6855df', position: 1 }]
    const planTask = { ...task, available_statuses: statuses, workspace_id: workspace.id, workspace_name: workspace.name }
    const urgent = { ...task, id: 'urgent-task', title: 'Resolve launch blocker', status: 'IN_PROGRESS', priority: 'URGENT' as const, available_statuses: statuses, workspace_id: workspace.id, workspace_name: workspace.name }
    vi.mocked(homeApi.overviewAllTasks).mockResolvedValue({ counts: { open_tasks: 2, overdue_tasks: 0, completed_tasks: 0, unread_inbox: 0 }, recent_tasks: [planTask, urgent], upcoming_meetings: [], task_statuses: [], workspaces: [{ id: workspace.id, name: workspace.name, time_zone: 'Asia/Kolkata', role: 'OWNER' }], count: 2, task_count: 2, limit: 200, offset: 0, next_offset: null, results: [planTask, urgent] })
    const user = userEvent.setup()
    renderHome('/workspace/')
    await screen.findByRole('textbox', { name: 'Search all tasks' })
    const panel = screen.getByRole('region', { name: 'All workspace tasks' })
    expect(within(panel).queryByRole('combobox', { name: 'Filter by priority' })).not.toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: 'Plan launch' })).toBeVisible()
    expect(within(panel).getByRole('button', { name: 'Resolve launch blocker' })).toBeVisible()
    await user.type(within(panel).getByRole('textbox', { name: 'Search all tasks' }), 'blocker')
    expect(within(panel).getByRole('button', { name: 'Resolve launch blocker' })).toBeVisible()
    expect(within(panel).queryByRole('button', { name: 'Plan launch' })).not.toBeInTheDocument()
    await user.clear(within(panel).getByRole('textbox', { name: 'Search all tasks' }))
    await user.click(within(panel).getByRole('button', { name: 'Filters' }))
    await user.selectOptions(within(panel).getByRole('combobox', { name: 'Filter by priority' }), 'NORMAL')
    expect(within(panel).getByRole('button', { name: 'Plan launch' })).toBeVisible()
    expect(within(panel).queryByRole('button', { name: 'Resolve launch blocker' })).not.toBeInTheDocument()
  })

  it('uses the selected workspace role and shows explicit empty task and meeting states', async () => {
    vi.mocked(homeApi.overview).mockResolvedValue({ counts: { open_tasks: 0, overdue_tasks: 0, completed_tasks: 0, unread_inbox: 0 }, recent_tasks: [], upcoming_meetings: [], task_statuses: [] })
    vi.mocked(homeApi.overviewAllTasks).mockResolvedValue({ counts: { open_tasks: 0, overdue_tasks: 0, completed_tasks: 0, unread_inbox: 0 }, recent_tasks: [], upcoming_meetings: [], task_statuses: [], workspaces: [{ id: workspace.id, name: workspace.name, time_zone: 'Asia/Kolkata', role: 'OWNER' }], count: 0, task_count: 0, limit: 200, offset: 0, next_offset: null, results: [] })
    const user = userEvent.setup()
    renderHome('/workspace/')
    await waitFor(() => expect(homeApi.overviewAllTasks).toHaveBeenCalled())
    expect(await screen.findByRole('region', { name: 'All workspace tasks' })).toHaveTextContent('No tasks yet')
    await user.click(screen.getByRole('tab', { name: 'Insights' }))
    expect(screen.getByText('Scheduled meetings will show up here.')).toBeInTheDocument()
  })

  it('loads all-workspace task and member sources on Overview so data-backed cards can be added', async () => {
    renderHome('/workspace/')
    await screen.findByRole('region', { name: 'All workspace tasks' })
    await waitFor(() => expect(homeApi.overviewAllTasks).toHaveBeenCalled())
    await waitFor(() => expect(workspaceApi.members).toHaveBeenCalledWith(workspace.id))
  })

  it('adds and removes a live status card from the Add Card gallery', async () => {
    const user = userEvent.setup(), rendered = renderHome('/')
    await user.click(await screen.findByRole('tab', { name: 'Insights' }))
    await screen.findByRole('heading', { name: 'Task List' })
    await user.click(screen.getByRole('button', { name: 'Add card' }))
    expect(screen.getByRole('dialog', { name: 'Add Card' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Statuses' }))
    await user.click(within(screen.getByRole('dialog', { name: 'Add Card' })).getByRole('button', { name: 'Add card' }))
    await waitFor(() => expect(homeApi.saveOverviewPreferences).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ type: 'workload_by_status' })])))
    expect(await screen.findByRole('region', { name: 'Workload by Status' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Remove Workload by Status' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Workload by Status' })).not.toBeInTheDocument())
    expect(rendered.container.querySelectorAll('.overview-widget')).toHaveLength(4)
  })

  it('configures custom charts and marks unconfigured AI cards unavailable', async () => {
    const user = userEvent.setup()
    renderHome('/')
    await user.click(await screen.findByRole('tab', { name: 'Insights' }))
    await user.click(await screen.findByRole('button', { name: 'Add card' }))
    await user.click(screen.getByRole('button', { name: 'Custom' }))
    await user.click(screen.getByRole('button', { name: 'Configure' }))
    await user.selectOptions(screen.getByLabelText('Group tasks by'), 'priority')
    await user.click(screen.getByRole('button', { name: 'Add chart' }))
    await waitFor(() => expect(homeApi.saveOverviewPreferences).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ type: 'custom_chart', settings: { dimension: 'priority' } })])))
    await user.click(screen.getByRole('button', { name: 'Add card' }))
    await user.click(screen.getByRole('button', { name: 'AI Cards' }))
    expect(screen.getAllByRole('button', { name: 'AI service not configured' })).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: 'AI service not configured' }).every(button => (button as HTMLButtonElement).disabled)).toBe(true)
  })
})
