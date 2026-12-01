import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { hierarchyApi } from './hierarchyService'
import { homeApi } from '../home/homeService'
import { workspaceApi } from '../workspaces/workspaceService'
import SpacesPage from './SpacesPage'

vi.mock('./hierarchyService', () => ({ hierarchyApi: {
  spaces: vi.fn(), folders: vi.fn(), lists: vi.fn(), groups: vi.fn(),
  createSpace: vi.fn(), createFolder: vi.fn(), createList: vi.fn(), createGroup: vi.fn(),
  archive: vi.fn(), restore: vi.fn(), reorder: vi.fn(),
  statuses: vi.fn(), configureStatuses: vi.fn(),
  updateSpaceVisibility: vi.fn(), spaceAccess: vi.fn(), grantSpaceAccess: vi.fn(), revokeSpaceAccess: vi.fn(),
  scopeAccess: vi.fn(), grantScopeAccess: vi.fn(), revokeScopeAccess: vi.fn(), updateScopeVisibility: vi.fn(),
} }))
vi.mock('../home/homeService', () => ({ homeApi: { tasks: vi.fn(), saveTask: vi.fn(), updateTask: vi.fn(), moveTask: vi.fn(), addTaskToList: vi.fn(), removeTaskFromList: vi.fn() } }))
vi.mock('../workspaces/workspaceService', () => ({ workspaceApi: { members: vi.fn() } }))

const space = { id: 'space-1', name: 'Engineering', position: 0 }
const list = { id: 'list-1', space: space.id, folder: null, name: 'API', position: 0 }
const otherList = { ...list, id: 'list-2', name: 'Frontend' }
const task = { id: 'task-1', title: 'Build endpoint', work_list: list.id, list_ids: [list.id], work_group: null, status: 'TODO', priority: 'NORMAL' as const, description: '', due_at: null, parent: null, assignee_ids: [], subtasks: [] }

function renderSpaces() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><SpacesPage workspaceId="workspace-1"/></QueryClientProvider>)
}

describe('Spaces hierarchy', () => {
  it('collapses a subspace and restores its portfolios', async () => {
    const user = userEvent.setup()
    renderSpaces()
    await user.click(await screen.findByRole('button', { name: 'Collapse Engineering' }))
    expect(screen.queryByRole('button', { name: 'Open API portfolio' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Expand Engineering' })).toHaveAttribute('aria-expanded', 'false')
    await user.click(screen.getByRole('button', { name: 'Expand Engineering' }))
    expect(screen.getByRole('button', { name: 'Open API portfolio' })).toBeInTheDocument()
  })

  it('finds subspaces by their tasks and recovers from an empty search', async () => {
    const user = userEvent.setup()
    vi.mocked(hierarchyApi.spaces).mockResolvedValue([space, { ...space, id: 'space-2', name: 'Marketing' }])
    renderSpaces()
    await screen.findByText('Marketing')
    const search = screen.getByRole('textbox', { name: 'Search hierarchy' })
    await user.type(search, 'Build endpoint')
    expect(screen.getByText('Engineering')).toBeInTheDocument()
    expect(screen.queryByText('Marketing')).not.toBeInTheDocument()
    await user.clear(search)
    await user.type(search, 'no matching project')
    expect(screen.getByText('No matching subspaces')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Clear search' }))
    expect(screen.getByText('Marketing')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open API portfolio' })).toBeInTheDocument()
  })

  it('creates a portfolio in the selected nested subspace', async () => {
    const user = userEvent.setup()
    const folder = { id: 'folder-1', space: space.id, parent: null, name: 'Platform', position: 0 }
    vi.mocked(hierarchyApi.folders).mockResolvedValue([folder])
    vi.mocked(hierarchyApi.createList).mockResolvedValue({ ...list, folder: folder.id })
    renderSpaces()
    const heading = (await screen.findByText(/Platform/)).closest('.hierarchy-node-title')!
    await user.click(Array.from(heading.querySelectorAll('button')).find(button => button.textContent === '+ Portfolio')!)
    await user.type(screen.getByRole('textbox', { name: 'New portfolio name' }), 'Website Delivery')
    await user.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(hierarchyApi.createList).toHaveBeenCalledWith(space.id, 'Website Delivery', folder.id))
  })

  it('opens a parent task and keeps its children in the subtask tree', async () => {
    const child = { ...task, id: 'child-1', title: 'Validation messages', parent: task.id }
    const parent = { ...task, subtasks: [child] }
    vi.mocked(homeApi.tasks).mockResolvedValue([parent, child])
    const onOpenTask = vi.fn()
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><SpacesPage workspaceId="workspace-1" workspaceName="Pratap Technocrats" onOpenTask={onOpenTask}/></QueryClientProvider>)
    expect(screen.getByRole('heading', { name: 'Pratap Technocrats' })).toBeInTheDocument()
    await userEvent.click(await screen.findByRole('button', { name: 'Open API portfolio' }))
    expect(screen.queryByRole('button', { name: 'Validation messages' })).not.toBeInTheDocument()
    await userEvent.click(await screen.findByRole('button', { name: 'Build endpoint' }))
    expect(onOpenTask).toHaveBeenCalledWith(expect.objectContaining({ subtasks: [child] }))
    await userEvent.click(screen.getByRole('button', { name: 'Show subtasks for Build endpoint' }))
    expect(screen.getByRole('button', { name: 'Validation messages' })).toBeInTheDocument()
  })

  beforeEach(() => {
    vi.mocked(hierarchyApi.spaces).mockResolvedValue([space])
    vi.mocked(hierarchyApi.folders).mockResolvedValue([])
    vi.mocked(hierarchyApi.lists).mockResolvedValue([list, otherList])
    vi.mocked(hierarchyApi.groups).mockResolvedValue([])
    vi.mocked(homeApi.tasks).mockResolvedValue([task])
    vi.mocked(hierarchyApi.createSpace).mockResolvedValue(space)
    vi.mocked(homeApi.saveTask).mockResolvedValue(task)
    vi.mocked(homeApi.moveTask).mockResolvedValue({ ...task, work_list: otherList.id })
    vi.mocked(homeApi.addTaskToList).mockImplementation(async () => { const updated = { ...task, list_ids: [list.id, otherList.id] }; vi.mocked(homeApi.tasks).mockResolvedValue([updated]); return updated })
    vi.mocked(homeApi.removeTaskFromList).mockImplementation(async () => { vi.mocked(homeApi.tasks).mockResolvedValue([task]); return task })
    vi.mocked(hierarchyApi.archive).mockResolvedValue({} as never)
    vi.mocked(hierarchyApi.restore).mockResolvedValue({} as never)
    vi.mocked(hierarchyApi.reorder).mockResolvedValue({} as never)
    vi.mocked(hierarchyApi.statuses).mockResolvedValue({ inherited: true, statuses: [{ code: 'TODO', name: 'To do', category: 'NOT_STARTED', color: '#87909E', position: 0 }] })
    vi.mocked(hierarchyApi.configureStatuses).mockResolvedValue({ inherited: false, statuses: [{ code: 'TODO', name: 'To do', category: 'NOT_STARTED', color: '#87909E', position: 0 }] })
    vi.mocked(hierarchyApi.spaceAccess).mockResolvedValue([])
    vi.mocked(hierarchyApi.updateSpaceVisibility).mockResolvedValue({ ...space, visibility: 'PRIVATE' })
    vi.mocked(hierarchyApi.grantSpaceAccess).mockResolvedValue({ user_id: 'user-2', email: 'member@example.test', role: 'VIEWER' })
    vi.mocked(hierarchyApi.revokeSpaceAccess).mockResolvedValue({} as never)
    vi.mocked(hierarchyApi.scopeAccess).mockResolvedValue([])
    vi.mocked(hierarchyApi.grantScopeAccess).mockResolvedValue({ user_id: 'user-2', email: 'member@example.test', role: 'EDITOR' })
    vi.mocked(hierarchyApi.revokeScopeAccess).mockResolvedValue({} as never)
    vi.mocked(hierarchyApi.updateScopeVisibility).mockImplementation(async (_kind, _id, visibility) => ({ visibility }))
    vi.mocked(workspaceApi.members).mockResolvedValue([{ id: 'member-2', workspace_id: 'workspace-1', user_id: 'user-2', email: 'member@example.test', full_name: 'Member', role: 'MEMBER', state: 'ACTIVE', joined_at: '2026-11-26T00:00:00Z' }])
  })

  it('creates a space from the hierarchy screen', async () => {
    const user = userEvent.setup()
    renderSpaces()
    await user.click(screen.getByRole('button', { name: '+ New Subspace' }))
    await user.type(screen.getByRole('textbox', { name: 'New subspace name' }), 'Product')
    await user.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(hierarchyApi.createSpace).toHaveBeenCalledWith('Product', 'WORKSPACE'))
  })

  it('creates a private Space and grants a workspace member access', async () => {
    const user = userEvent.setup()
    renderSpaces()
    await user.click(screen.getByRole('button', { name: '+ New Subspace' }))
    await user.type(screen.getByRole('textbox', { name: 'New subspace name' }), 'Private planning')
    await user.selectOptions(screen.getByRole('combobox', { name: 'New subspace visibility' }), 'PRIVATE')
    await user.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(hierarchyApi.createSpace).toHaveBeenCalledWith('Private planning', 'PRIVATE'))
    await user.click(await screen.findByRole('button', { name: 'Access' }))
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Member for Engineering' }), 'user-2')
    await user.click(screen.getByRole('button', { name: 'Grant access' }))
    await waitFor(() => expect(hierarchyApi.grantSpaceAccess).toHaveBeenCalledWith(space.id, 'user-2', 'VIEWER'))
  })

  it('shows private Space content without edit controls to a Viewer', async () => {
    vi.mocked(hierarchyApi.spaces).mockResolvedValue([{ ...space, visibility: 'PRIVATE', can_edit: false, can_manage: false }])
    renderSpaces()
    expect(await screen.findByText('Engineering')).toBeInTheDocument()
    expect(screen.getByText('🔒 Private')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '+ Task' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Access' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Archive' })).not.toBeInTheDocument()
  })

  it('opens Folder access and saves a private visibility override', async () => {
    const user = userEvent.setup()
    vi.mocked(hierarchyApi.folders).mockResolvedValue([{ id: 'folder-1', space: space.id, parent: null, name: 'Roadmap', position: 0, visibility: null }])
    renderSpaces()
    await user.click(await screen.findByRole('button', { name: 'Access Roadmap' }))
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Visibility for Roadmap' }), 'PRIVATE')
    await user.click(screen.getByRole('button', { name: 'Save visibility' }))
    await waitFor(() => expect(hierarchyApi.updateScopeVisibility).toHaveBeenCalledWith('folders', 'folder-1', 'PRIVATE'))
  })

  it('creates a task in a list and moves an existing task', async () => {
    const user = userEvent.setup()
    renderSpaces()
    await user.click((await screen.findAllByRole('button', { name: '+ Task' }))[0])
    await user.type(screen.getByRole('textbox', { name: 'New task in API' }), 'Ship schema')
    await user.click(screen.getByRole('button', { name: 'Add task' }))
    await waitFor(() => expect(homeApi.saveTask).toHaveBeenCalledWith(expect.objectContaining({ title: 'Ship schema', work_list: list.id })))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Move Build endpoint to portfolio' }), otherList.id)
    await waitFor(() => expect(homeApi.moveTask).toHaveBeenCalledWith(task.id, otherList.id))
  })

  it('archives a space and exposes it for restoration', async () => {
    const user = userEvent.setup()
    vi.mocked(hierarchyApi.spaces).mockImplementation(async includeArchived => includeArchived ? [{ ...space, archived_at: '2026-11-26T00:00:00Z' }] : [space])
    renderSpaces()
    await user.click((await screen.findAllByRole('button', { name: 'Archive' }))[0])
    await waitFor(() => expect(hierarchyApi.archive).toHaveBeenCalledWith('spaces', space.id))
    await user.click(screen.getByRole('checkbox', { name: 'Show archived' }))
    await user.click(await screen.findByRole('button', { name: 'Restore' }))
    await waitFor(() => expect(hierarchyApi.restore).toHaveBeenCalledWith('spaces', space.id))
  })

  it('shows a task in both lists and removes only its additional membership', async () => {
    const user = userEvent.setup()
    renderSpaces()
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Add existing task to Frontend' }), task.id)
    await waitFor(() => expect(homeApi.addTaskToList).toHaveBeenCalledWith(task.id, otherList.id))
    const remove = await screen.findByRole('button', { name: 'Remove Build endpoint from Frontend' })
    expect(screen.getAllByText('◯ Build endpoint')).toHaveLength(2)
    await user.click(remove)
    await waitFor(() => expect(homeApi.removeTaskFromList).toHaveBeenCalledWith(task.id, otherList.id))
    await waitFor(() => expect(screen.getAllByText('◯ Build endpoint')).toHaveLength(1))
  })

  it('moves a list within its siblings', async () => {
    const user = userEvent.setup()
    renderSpaces()
    await user.click(await screen.findByRole('button', { name: 'Move API down' }))
    await waitFor(() => expect(hierarchyApi.reorder).toHaveBeenCalledWith('lists', [otherList.id, list.id]))
  })

  it('drags a List after a sibling', async () => {
    renderSpaces()
    const transfer = { setData: vi.fn(), effectAllowed: '', dropEffect: '' }
    fireEvent.dragStart(await screen.findByRole('button', { name: 'Drag API to reorder' }), { dataTransfer: transfer })
    expect(transfer.setData).toHaveBeenCalledWith('text/plain', 'lists:list-1')
    const target = screen.getByRole('button', { name: 'Drag Frontend to reorder' }).closest('.hierarchy-node-title')!
    fireEvent.dragOver(target, { dataTransfer: transfer, clientY: 10 })
    expect(target).toHaveClass('hierarchy-drop-target')
    fireEvent.drop(target, { dataTransfer: transfer, clientY: 10 })
    await waitFor(() => expect(hierarchyApi.reorder).toHaveBeenCalled())
    expect(vi.mocked(hierarchyApi.reorder).mock.calls[0]).toEqual(['lists', [otherList.id, list.id]])
  })

  it('does not drag a List into a different Space', async () => {
    const anotherSpace = { ...space, id: 'space-2', name: 'Design' }
    const foreignList = { ...list, id: 'list-3', space: anotherSpace.id, name: 'Design backlog' }
    vi.mocked(hierarchyApi.spaces).mockResolvedValue([space, anotherSpace])
    vi.mocked(hierarchyApi.lists).mockResolvedValue([list, otherList, foreignList])
    renderSpaces()
    const transfer = { setData: vi.fn(), effectAllowed: '', dropEffect: '' }
    fireEvent.dragStart(await screen.findByRole('button', { name: 'Drag API to reorder' }), { dataTransfer: transfer })
    const target = screen.getByRole('button', { name: 'Drag Design backlog to reorder' }).closest('.hierarchy-node-title')!
    fireEvent.dragOver(target, { dataTransfer: transfer, clientY: 10 })
    fireEvent.drop(target, { dataTransfer: transfer, clientY: 10 })
    expect(hierarchyApi.reorder).not.toHaveBeenCalled()
  })

  it('drags a Group before an earlier sibling', async () => {
    vi.mocked(hierarchyApi.groups).mockResolvedValue([
      { id: 'group-1', list: list.id, name: 'First', position: 0 },
      { id: 'group-2', list: list.id, name: 'Second', position: 1 },
    ])
    renderSpaces()
    const transfer = { setData: vi.fn(), effectAllowed: '', dropEffect: '' }
    fireEvent.dragStart(await screen.findByRole('button', { name: 'Drag Second to reorder' }), { dataTransfer: transfer })
    const target = screen.getByRole('button', { name: 'Drag First to reorder' }).closest('.hierarchy-group')!
    fireEvent.dragOver(target, { dataTransfer: transfer })
    fireEvent.drop(target, { dataTransfer: transfer })
    await waitFor(() => expect(hierarchyApi.reorder).toHaveBeenCalledWith('groups', ['group-2', 'group-1']))
  })

  it('configures list statuses after turning off space inheritance', async () => {
    const user = userEvent.setup()
    renderSpaces()
    await user.click((await screen.findAllByRole('button', { name: 'Statuses' }))[1])
    await user.click(await screen.findByRole('radio', { name: 'Use custom statuses' }))
    await user.clear(screen.getByRole('textbox', { name: 'Status 1 name' }))
    await user.type(screen.getByRole('textbox', { name: 'Status 1 name' }), 'Ready')
    await user.click(screen.getByRole('button', { name: 'Apply changes' }))
    await waitFor(() => expect(hierarchyApi.configureStatuses).toHaveBeenCalledWith('lists', list.id, expect.objectContaining({ inherit: false, statuses: [expect.objectContaining({ code: 'TODO', name: 'Ready' })] })))
  })

  it('opens a List with its tasks and applies a Kanban status template', async () => {
    const user = userEvent.setup()
    const onOpenTask = vi.fn()
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><SpacesPage workspaceId="workspace-1" onOpenTask={onOpenTask}/></QueryClientProvider>)
    await user.click(await screen.findByRole('button', { name: 'Open API portfolio' }))
    for (const view of ['Board', 'Calendar', 'Gantt', 'Table', 'List']) {
      const tab = screen.getByRole('button', { name: new RegExp(`^${view}$`) })
      await user.click(tab)
      expect(tab.className).toContain('selected')
    }
    await user.click(await screen.findByRole('button', { name: 'Build endpoint' }))
    expect(onOpenTask).toHaveBeenCalledWith(expect.objectContaining({ id: task.id }))
    await user.click(screen.getByRole('button', { name: 'Status for Build endpoint' }))
    await user.click(screen.getByRole('button', { name: 'Edit statuses' }))
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Status template' }), 'Kanban')
    await user.click(screen.getByRole('button', { name: 'Apply changes' }))
    await waitFor(() => expect(hierarchyApi.configureStatuses).toHaveBeenCalledWith('lists', list.id, expect.objectContaining({
      inherit: false,
      statuses: expect.arrayContaining([expect.objectContaining({ code: 'REVIEW', category: 'ACTIVE' })]),
    })))
  })
})
