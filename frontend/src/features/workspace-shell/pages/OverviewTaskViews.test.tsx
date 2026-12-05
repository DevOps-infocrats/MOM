import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { homeApi, type Task, type OverviewTaskPage } from '../../home/homeService'
import OverviewTaskViews from './OverviewTaskViews'

vi.mock('../../home/homeService', () => ({
  homeApi: { overviewAllTasks: vi.fn(), overviewTaskViewPreference: vi.fn(), saveOverviewTaskViewPreference: vi.fn() },
}))

const makeTask = (id: string, title: string): Task => ({
  id, title, workspace_id: 'workspace-1', workspace_name: 'Main workspace', workspace_time_zone: 'UTC',
  description: '', status: 'TODO', priority: 'NORMAL', due_at: null, parent: null, assignee_ids: [], subtasks: [],
})
const workspace = { id: 'workspace-1', name: 'Main workspace', time_zone: 'UTC', role: 'OWNER' }
const page = (tasks: Task[]): OverviewTaskPage => ({
  counts: { open_tasks: tasks.length, overdue_tasks: 0, completed_tasks: 0, unread_inbox: 0 },
  workspaces: [workspace], count: tasks.length, task_count: tasks.length, limit: 200, offset: 0, next_offset: null,
  results: tasks, recent_tasks: [], upcoming_meetings: [], task_statuses: [],
})
function renderOverview(tasks: Task[], nextOffset: number | null = null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const onOpen = vi.fn()
  const onCreate = vi.fn()
  const onUpdate = vi.fn()
  render(<QueryClientProvider client={client}>
    <OverviewTaskViews workspaceId={workspace.id} userId="reviewer" workspaces={[workspace]} tasks={tasks} loading={false} error={false}
      nextOffset={nextOffset} onLoadMore={vi.fn()} onOpenTask={onOpen} onUpdateTask={onUpdate} onCreateTask={onCreate}/>
  </QueryClientProvider>)
  return { onOpen, onCreate, onUpdate }
}

describe('Overview task board', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(homeApi.overviewTaskViewPreference).mockResolvedValue({ scope: 'ALL_WORKSPACES', configured: false, configuration: {} })
    vi.mocked(homeApi.saveOverviewTaskViewPreference).mockImplementation(async (scope, configuration) => ({ scope, configured: true, configuration }))
    vi.mocked(homeApi.overviewAllTasks).mockResolvedValue(page([]))
  })

  it('searches beyond the initial task page and clears task filters', async () => {
    const user = userEvent.setup()
    const remote = makeTask('remote', 'Find me on a later page')
    vi.mocked(homeApi.overviewAllTasks).mockResolvedValue(page([remote]))
    const { onOpen } = renderOverview([makeTask('first', 'First loaded task')], 200)
    const input = await screen.findByRole('textbox', { name: 'Search all tasks' })
    await waitFor(() => expect(homeApi.overviewTaskViewPreference).toHaveBeenCalled())
    await user.type(input, 'later page')
    await user.click(await screen.findByRole('button', { name: remote.title }))
    expect(homeApi.overviewAllTasks).toHaveBeenCalledWith(expect.objectContaining({ search: 'later page', offset: 0 }))
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 'remote' }))
    await user.click(screen.getByRole('button', { name: /^Clear filters$/ }))
    expect(input).toHaveValue('')
    expect(screen.getByRole('button', { name: 'First loaded task' })).toBeVisible()
  })

  it('retries a failed search without erasing the search text', async () => {
    const user = userEvent.setup()
    const remote = makeTask('remote', 'Repair release task')
    vi.mocked(homeApi.overviewAllTasks).mockRejectedValueOnce(new Error('Offline')).mockResolvedValue(page([remote]))
    renderOverview([])
    await waitFor(() => expect(homeApi.overviewTaskViewPreference).toHaveBeenCalled())
    await user.type(screen.getByRole('textbox', { name: 'Search all tasks' }), 'release')
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Could not load all matching tasks.')
    await user.click(within(alert).getByRole('button', { name: 'Retry results' }))
    expect(await screen.findByRole('button', { name: remote.title })).toBeVisible()
    expect(screen.getByRole('textbox', { name: 'Search all tasks' })).toHaveValue('release')
  })

  it('lists all tasks on a busy calendar day when expanded', async () => {
    const user = userEvent.setup()
    const tasks = Array.from({ length: 6 }, (_, n) => ({ ...makeTask(String(n + 1), 'Task ' + (n + 1)), due_at: '2026-12-12' }))
    vi.mocked(homeApi.overviewTaskViewPreference).mockResolvedValue({ scope: 'ALL_WORKSPACES', configured: true, configuration: { view: 'CALENDAR', calendar_date: '2026-12-12' } })
    vi.mocked(homeApi.overviewAllTasks).mockResolvedValue(page(tasks))
    const { onOpen } = renderOverview(tasks)
    const expand = await screen.findByRole('button', { name: /Show 2 more tasks for/ })
    expect(screen.queryByRole('button', { name: /Task 6/ })).not.toBeInTheDocument()
    await user.click(expand)
    expect(expand).toHaveAttribute('aria-expanded', 'true')
    await user.click(screen.getByRole('button', { name: /Task 6/ }))
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: '6' }))
    expect(homeApi.saveOverviewTaskViewPreference).not.toHaveBeenCalled()
  })

  it('shows start-only tasks on the calendar and in the month agenda', async () => {
    const user = userEvent.setup()
    const task = { ...makeTask('start-only', 'Write handoff notes'), planned_start_date: '2026-12-18' }
    vi.mocked(homeApi.overviewTaskViewPreference).mockResolvedValue({ scope: 'ALL_WORKSPACES', configured: true, configuration: { view: 'CALENDAR', calendar_date: '2026-12-12' } })
    vi.mocked(homeApi.overviewAllTasks).mockResolvedValue(page([task]))
    const { onOpen } = renderOverview([])
    expect(await screen.findByRole('button', { name: /Write handoff notes/ })).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Agenda' }))
    expect(screen.queryByRole('region', { name: 'Scrollable month calendar' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Write handoff notes/ }))
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 'start-only' }))
  })

  it('aligns monthly Gantt bars to month columns and exposes task dates', async () => {
    const task = { ...makeTask('feb', 'February release'), planned_start_date: '2027-02-01', due_at: '2027-02-28' }
    vi.mocked(homeApi.overviewTaskViewPreference).mockResolvedValue({ scope: 'ALL_WORKSPACES', configured: true, configuration: { view: 'GANTT', calendar_date: '2027-01-01', gantt_scale: 'MONTH' } })
    vi.mocked(homeApi.overviewAllTasks).mockResolvedValue(page([task]))
    renderOverview([])
    const bar = await screen.findByRole('button', { name: 'Open timeline for February release' })
    expect(parseFloat(bar.style.left)).toBeCloseTo(100 / 12)
    expect(parseFloat(bar.style.width)).toBeCloseTo(100 / 12)
    expect(bar.title).toMatch(/2027.*2027/)
    expect(homeApi.overviewAllTasks).toHaveBeenCalledWith(expect.objectContaining({ date_from: '2027-01-01', date_to: '2027-12-31' }))
  })

  it('shows Kanban columns, moves cards using the status menu, and saves the view', async () => {
    const user = userEvent.setup()
    const available_statuses = [
      { code: 'TODO', name: 'To do', category: 'NOT_STARTED' as const, color: '#808080', position: 0 },
      { code: 'IN_PROGRESS', name: 'In progress', category: 'ACTIVE' as const, color: '#6056db', position: 1 },
    ]
    const task = { ...makeTask('card', 'Write release notes'), available_statuses }
    const blocked = { ...task, id: 'blocked', title: 'Await sign-off', is_blocked: true }
    vi.mocked(homeApi.overviewAllTasks).mockResolvedValue(page([task, blocked]))
    const { onUpdate } = renderOverview([task, blocked])
    await waitFor(() => expect(homeApi.overviewTaskViewPreference).toHaveBeenCalled())
    await user.click(screen.getByRole('button', { name: 'Kanban' }))
    const board = await screen.findByRole('region', { name: 'Kanban board' })
    expect(within(board).getByRole('region', { name: 'In progress column' })).toHaveTextContent('No tasks in this column.')
    await user.click(within(board).getByRole('button', { name: 'Status for Write release notes' }))
    await user.click(within(board).getByRole('button', { name: 'In progress' }))
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ id: 'card', status: 'IN_PROGRESS' }))
    await user.click(within(board).getByRole('button', { name: 'Status for Await sign-off' }))
    expect(within(board).getByRole('button', { name: 'In progress' })).toBeDisabled()
    await waitFor(() => expect(homeApi.saveOverviewTaskViewPreference).toHaveBeenCalledWith('ALL_WORKSPACES', expect.objectContaining({ view: 'KANBAN' }), undefined))
  })

  it('lets users create the first task inside the active workspace', async () => {
    const user = userEvent.setup()
    const { onCreate } = renderOverview([])
    await user.click(screen.getByRole('button', { name: 'Create first task' }))
    expect(onCreate).toHaveBeenCalledWith(workspace.id)
  })
})
