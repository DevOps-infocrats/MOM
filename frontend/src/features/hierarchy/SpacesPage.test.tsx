import type { ReactElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { fireEvent, render as renderTestingLibrary, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { hierarchyApi } from './hierarchyService'
import { homeApi } from '../home/homeService'
import { projectApi, type Project } from '../project-planning/projectService'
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
vi.mock('../home/homeService', () => ({ homeApi: { tasks: vi.fn(), saveTask: vi.fn(), updateTask: vi.fn(), updateTaskStatus: vi.fn(), moveTask: vi.fn(), addTaskToList: vi.fn(), removeTaskFromList: vi.fn() } }))
vi.mock('../workspaces/workspaceService', () => ({ workspaceApi: { members: vi.fn() } }))

const space = { id: 'space-1', name: 'Engineering', position: 0 }
const list = { id: 'list-1', space: space.id, folder: null, name: 'API', position: 0 }
const otherList = { ...list, id: 'list-2', name: 'Frontend' }
const task = { id: 'task-1', title: 'Build endpoint', work_list: list.id, list_ids: [list.id], work_group: null, status: 'TODO', priority: 'NORMAL' as const, description: '', due_at: null, parent: null, assignee_ids: [], subtasks: [] }

const render = (ui: ReactElement, path = '/workspace/spaces') => renderTestingLibrary(<MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>)

function renderSpaces(path?: string, onCreateTask?: React.ComponentProps<typeof SpacesPage>['onCreateTask']) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><SpacesPage workspaceId="workspace-1" onCreateTask={onCreateTask}/></QueryClientProvider>, path)
}
async function openSpace(user = userEvent.setup()) { await user.click(await screen.findByRole('button', { name: 'Open Engineering space' })); return user }
async function openPortfolio(user = userEvent.setup()) { await openSpace(user); await user.click(await screen.findByRole('button', { name: 'Open API portfolio' })); return user }

describe('Spaces hierarchy', () => {
  it('opens the matching records from workspace summary cards', async () => {
    const user = userEvent.setup()
    const onOpenTask = vi.fn()
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><SpacesPage workspaceId="workspace-1" onOpenTask={onOpenTask}/></QueryClientProvider>)
    await user.click(screen.getByRole('link', { name: /^Portfolios$/ }))
    expect(await screen.findByRole('button', { name: 'Open API' })).toBeVisible()
    await user.click(screen.getByRole('link', { name: /^Tasks$/ }))
    await user.click(await screen.findByRole('button', { name: 'Open Build endpoint' }))
    expect(onOpenTask).toHaveBeenCalledWith(expect.objectContaining({ id: task.id }))
    await user.click(screen.getByRole('link', { name: /^Spaces$/ }))
    expect(await screen.findByRole('button', { name: 'Open Engineering space' })).toBeVisible()
  })

  it('separates project lists from portfolios and opens the canonical project and task', async () => {
    const ownerTask = {...task,id:'workspace-task',title:'Workspace task',work_list:null,list_ids:[]}
    const projectTask = {...task,id:'project-task',title:'Project task',source:{
      project:{id:'project-1',name:'Release'},space_id:space.id,space_name:space.name,list_id:'project-list',list_name:'Tasks',
    }}
    vi.mocked(homeApi.tasks).mockResolvedValue([ownerTask,projectTask,{...projectTask},task])
    vi.mocked(hierarchyApi.lists).mockResolvedValue([list,{...list,id:'project-list',name:'Project internal list',is_project_list:true}])
    const projects=vi.spyOn(projectApi,'browseProjects').mockResolvedValue([{
      id:'project-1',name:'Release',space_id:space.id,status:'ACTIVE',archived_at:null,
    } as Project])
    try {
      const client = new QueryClient({defaultOptions:{queries:{retry:false}}})
      const user=userEvent.setup()
      render(<QueryClientProvider client={client}><SpacesPage workspaceId="workspace-1" canBrowseProjects onOpenTask={vi.fn()}/></QueryClientProvider>)
      await user.click(screen.getByRole('link',{name:'Portfolios'}))
      expect(await screen.findByRole('button',{name:'Open API'})).toBeVisible()
      expect(screen.queryByRole('button',{name:'Open Project internal list'})).not.toBeInTheDocument()
      await user.click(screen.getByRole('link',{name:'Projects'}))
      expect(await screen.findByRole('link',{name:'Open Release'})).toHaveAttribute('href','/workspace/projects?workspace=workspace-1&project=project-1')
      await user.click(screen.getByRole('link',{name:'Tasks'}))
      expect(await screen.findByRole('link',{name:'Open Project task'})).toHaveAttribute('href','/workspace/projects?workspace=workspace-1&project=project-1&task=project-task')
      expect(screen.getByRole('button',{name:'Open Workspace task'})).toBeVisible()
      expect(screen.getByRole('link',{name:'Home Overview'})).toHaveAttribute('href','/workspace/')
    } finally {projects.mockRestore()}
  })

  it('shows only this Space’s projects and opens New project with this Space selected', async () => {
    const found={id:'project-in-space',name:'PM Tool Project',space_id:space.id,root_folder_id:'project-root',status:'ACTIVE',archived_at:null}
    const projects=vi.spyOn(projectApi,'browseProjects').mockResolvedValue([found,{...found,id:'external-project',name:'Other Space Project',space_id:'other-space'}] as Project[])
    const context=vi.spyOn(projectApi,'context').mockResolvedValue({spaces:[{id:space.id,name:space.name,can_create:true}]})
    vi.mocked(hierarchyApi.folders).mockResolvedValue([{id:'project-root',space:space.id,parent:null,name:found.name,position:0}])
    try {
      const client = new QueryClient({defaultOptions:{queries:{retry:false}}})
      render(<QueryClientProvider client={client}><SpacesPage workspaceId="workspace-1" canBrowseProjects/></QueryClientProvider>)
      await openSpace()
      const region=within(await screen.findByRole('region',{name:'Projects in Engineering'}))
      expect(await region.findByRole('link',{name:'Open project PM Tool Project'})).toHaveAttribute('href','/workspace/projects?workspace=workspace-1&project=project-in-space')
      expect(region.queryByText('Other Space Project')).not.toBeInTheDocument()
      expect(await region.findByRole('link',{name:'New project'})).toHaveAttribute('href','/workspace/projects?workspace=workspace-1&space=space-1&create=1')
      expect(screen.queryByText('Open PM Tool Project subspace')).not.toBeInTheDocument()
    } finally {projects.mockRestore();context.mockRestore()}
  })

  it('opens the shared task creator for the selected portfolio from Board view', async () => {
    const user = userEvent.setup()
    const onCreateTask = vi.fn()
    renderSpaces('/workspace/spaces?workspace=workspace-1&portfolio=list-1', onCreateTask)
    expect(await screen.findByRole('heading', { name: 'API' })).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Board' }))
    await user.click(screen.getByRole('button', { name: 'New task' }))
    expect(onCreateTask).toHaveBeenCalledExactlyOnceWith(list)
    expect(screen.queryByPlaceholderText('Task name')).not.toBeInTheDocument()
  })

  it('opens a portfolio from its card without hijacking the card controls', async () => {
    const user = userEvent.setup()
    renderSpaces()
    await openSpace(user)
    const card = await screen.findByRole('article', { name: 'API portfolio' })
    await user.click(screen.getByRole('button', { name: 'Access API' }))
    const settings = screen.getByRole('region', { name: 'Access settings for API' })
    await user.click(settings)
    expect(card).toBeVisible()
    expect(screen.queryByRole('heading', { name: /^API$/ })).not.toBeInTheDocument()
    await user.click(card)
    expect(await screen.findByRole('heading', { name: /^API$/ })).toBeVisible()
  })

  it('copies a reopenable portfolio link and keeps access unchanged', async () => {
    const user = userEvent.setup()
    renderSpaces()
    await openPortfolio(user)
    const more = screen.getByLabelText('More')
    const menu = more.closest('details')
    expect(menu).not.toHaveAttribute('open')
    await user.click(more)
    expect(menu).toHaveAttribute('open')
    await user.keyboard('{Escape}')
    expect(menu).not.toHaveAttribute('open')
    await user.click(more)
    await user.click(screen.getByRole('button', { name: 'Copy link' }))
    expect(menu).not.toHaveAttribute('open')
    expect(new URL(await navigator.clipboard.readText()).pathname).toBe('/workspace/spaces')
    expect(new URL(await navigator.clipboard.readText()).searchParams.get('workspace')).toBe('workspace-1')
    expect(new URL(await navigator.clipboard.readText()).searchParams.get('portfolio')).toBe('list-1')
    expect(hierarchyApi.grantScopeAccess).not.toHaveBeenCalled()
  })

  it('does not query statuses for a missing portfolio link', async () => {
    const user = userEvent.setup()
    renderSpaces('/workspace/spaces?workspace=workspace-1&portfolio=not-visible')
    expect(await screen.findByRole('alert')).toHaveTextContent('This portfolio is unavailable or you do not have access.')
    expect(hierarchyApi.statuses).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Back to Spaces' }))
    expect(await screen.findByRole('button', { name: 'Open Engineering space' })).toBeVisible()
  })

  it('opens a matching portfolio directly from search', async () => {
    const user = userEvent.setup()
    renderSpaces()
    await user.type(screen.getByRole('textbox', { name: 'Search hierarchy' }), 'API')
    await user.click(await screen.findByRole('button', { name: 'Open API (Portfolio)' }))
    expect(screen.getByRole('heading', { name: 'API' })).toBeInTheDocument()
    const board = screen.getByRole('button', { name: 'Board' })
    await user.click(board)
    expect(board).toHaveAttribute('aria-pressed', 'true')
  })

  it('opens a matching task without drilling through the hierarchy', async () => {
    const user = userEvent.setup()
    const onOpenTask = vi.fn()
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><SpacesPage workspaceId="workspace-1" onOpenTask={onOpenTask}/></QueryClientProvider>)
    await user.type(screen.getByRole('textbox', { name: 'Search hierarchy' }), 'Build endpoint')
    await user.click(await screen.findByRole('button', { name: 'Open Build endpoint (Task in API)' }))
    expect(onOpenTask).toHaveBeenCalledWith(expect.objectContaining({ id: task.id }))
  })

  it('drills into a space and nested subspace, then navigates back with breadcrumbs', async () => {
    const user = userEvent.setup()
    vi.mocked(hierarchyApi.folders).mockResolvedValue([{ id: 'folder-1', space: space.id, parent: null, name: 'Platform', position: 0 }])
    renderSpaces()
    await openSpace(user)
    expect(screen.getByRole('heading', { name: 'Engineering' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Open Platform subspace' }))
    expect(screen.getByRole('heading', { name: 'Platform' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Engineering' }))
    expect(screen.getByRole('button', { name: 'Open API portfolio' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Workspace' }))
    expect(screen.getByRole('button', { name: 'Open Engineering space' })).toBeInTheDocument()
  })

  it('navigates across multiple subspace levels into a portfolio and its tasks', async () => {
    const user = userEvent.setup()
    vi.mocked(hierarchyApi.folders).mockResolvedValue([
      { id: 'folder-1', space: space.id, parent: null, name: 'Platform', position: 0 },
      { id: 'folder-2', space: space.id, parent: 'folder-1', name: 'Services', position: 0 },
    ])
    vi.mocked(hierarchyApi.lists).mockResolvedValue([{ ...list, folder: 'folder-2' }])
    renderSpaces()
    await openSpace(user)
    await user.click(screen.getByRole('button', { name: 'Open Platform subspace' }))
    await user.click(screen.getByRole('button', { name: 'Open Services subspace' }))
    expect(screen.getByRole('navigation', { name: 'Space location' })).toHaveTextContent('WorkspaceEngineeringPlatformServices')
    await user.click(screen.getByRole('button', { name: 'Open API portfolio' }))
    expect(await screen.findByRole('button', { name: 'Build endpoint' })).toBeInTheDocument()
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
    expect(screen.getByText('No matching spaces')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Clear search' }))
    expect(screen.getByText('Marketing')).toBeInTheDocument()
    await openSpace(user)
    expect(screen.getByRole('button', { name: 'Open API portfolio' })).toBeInTheDocument()
  })

  it('creates a portfolio in the selected nested subspace', async () => {
    const user = userEvent.setup()
    const folder = { id: 'folder-1', space: space.id, parent: null, name: 'Platform', position: 0 }
    vi.mocked(hierarchyApi.folders).mockResolvedValue([folder])
    vi.mocked(hierarchyApi.createList).mockResolvedValue({ ...list, folder: folder.id })
    renderSpaces()
    await openSpace(user)
    await user.click(await screen.findByRole('button', { name: 'Open Platform subspace' }))
    await user.click(screen.getByRole('button', { name: '+ Portfolio' }))
    await user.type(screen.getByRole('textbox', { name: 'New portfolio name' }), 'Website Delivery')
    await user.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(hierarchyApi.createList).toHaveBeenCalledWith(space.id, 'Website Delivery', folder.id))
  })

  it('shows view-only users which portfolio task controls are unavailable', async () => {
    vi.mocked(hierarchyApi.lists).mockResolvedValue([{ ...list, can_edit: false, can_manage: false }])
    renderSpaces()
    await openPortfolio()
    expect(screen.getByText(/View only/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Manage statuses' })).not.toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Status for Build endpoint' })).toBeDisabled()
    expect(screen.getByRole('combobox', { name: 'Priority for Build endpoint' })).toBeDisabled()
  })

  it('updates an assigned nested task from In Progress and offers assignment for an unassigned one', async () => {
    const user = userEvent.setup()
    const unassigned = { ...task, id: 'child-unassigned', title: 'Unassigned review', parent: task.id, status: 'IN_PROGRESS' }
    const assigned = { ...unassigned, id: 'child-assigned', title: 'Assigned review', assignee_ids: ['user-2'], available_statuses: [] }
    const parent = { ...task, subtasks: [unassigned, assigned] }
    const done = { ...assigned, status: 'DONE' }
    vi.mocked(homeApi.tasks).mockResolvedValue([parent])
    vi.mocked(homeApi.updateTaskStatus).mockImplementationOnce(async () => {
      vi.mocked(homeApi.tasks).mockResolvedValue([{ ...parent, subtasks: [unassigned, done] }])
      return done
    })
    vi.mocked(hierarchyApi.statuses).mockResolvedValueOnce({ inherited: true, statuses: [
      { code: 'TODO', name: 'To do', category: 'NOT_STARTED', color: '#888888', position: 0 },
      { code: 'IN_PROGRESS', name: 'In Progress', category: 'ACTIVE', color: '#995500', position: 1 },
      { code: 'DONE', name: 'Done', category: 'DONE', color: '#228855', position: 2 },
    ] })
    const onAssignTask = vi.fn()
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><SpacesPage workspaceId="workspace-1" onAssignTask={onAssignTask}/></QueryClientProvider>)
    await openPortfolio(user)
    await user.click(await screen.findByRole('button', { name: 'Show subtasks for Build endpoint' }))
    const locked = screen.getByRole('button', { name: 'Status for Unassigned review' })
    expect(locked).toBeDisabled()
    expect(locked).toHaveAttribute('title', 'Assign a person before changing the task status.')
    await user.click(screen.getByRole('button', { name: 'Assign a person to Unassigned review before changing status' }))
    expect(onAssignTask).toHaveBeenCalledWith(unassigned)
    await user.click(screen.getByRole('button', { name: 'Status for Assigned review' }))
    await user.click(screen.getByRole('button', { name: 'Done' }))
    expect(homeApi.updateTaskStatus).toHaveBeenCalledExactlyOnceWith(assigned.id, 'DONE', 'workspace-1')
    expect(homeApi.updateTask).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Status for Assigned review' })).toHaveTextContent('Done'))
  })

  it('opens a parent task and keeps its children in the subtask tree', async () => {
    const child = { ...task, id: 'child-1', title: 'Validation messages', parent: task.id }
    const parent = { ...task, subtasks: [child] }
    vi.mocked(homeApi.tasks).mockResolvedValue([parent, child])
    const onOpenTask = vi.fn()
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><SpacesPage workspaceId="workspace-1" workspaceName="Pratap Technocrats" onOpenTask={onOpenTask}/></QueryClientProvider>)
    expect(screen.getByRole('heading', { name: 'Pratap Technocrats' })).toBeInTheDocument()
    await openPortfolio()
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
    await user.click(screen.getByRole('button', { name: '+ New Space' }))
    await user.type(screen.getByRole('textbox', { name: 'New space name' }), 'Product')
    await user.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(hierarchyApi.createSpace).toHaveBeenCalledWith('Product', 'WORKSPACE'))
  })

  it('creates a private Space and grants a workspace member access', async () => {
    const user = userEvent.setup()
    renderSpaces()
    await user.click(screen.getByRole('button', { name: '+ New Space' }))
    await user.type(screen.getByRole('textbox', { name: 'New space name' }), 'Private planning')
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
    expect(screen.getByLabelText('Private')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Open Engineering space' }))
    expect(screen.queryByRole('button', { name: '+ Task' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Access' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Archive' })).not.toBeInTheDocument()
  })

  it('opens Folder access and saves a private visibility override', async () => {
    const user = userEvent.setup()
    vi.mocked(hierarchyApi.folders).mockResolvedValue([{ id: 'folder-1', space: space.id, parent: null, name: 'Roadmap', position: 0, visibility: null }])
    renderSpaces()
    await user.click(await screen.findByRole('button', { name: 'Open Engineering space' }))
    await user.click(await screen.findByRole('button', { name: 'Access Roadmap' }))
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Visibility for Roadmap' }), 'PRIVATE')
    await user.click(screen.getByRole('button', { name: 'Save visibility' }))
    await waitFor(() => expect(hierarchyApi.updateScopeVisibility).toHaveBeenCalledWith('folders', 'folder-1', 'PRIVATE'))
  })

  it('opens task creation from a portfolio card and moves an existing task', async () => {
    const user = userEvent.setup()
    const onCreateTask = vi.fn()
    renderSpaces(undefined, onCreateTask)
    await openSpace(user)
    await user.click((await screen.findAllByRole('button', { name: '+ Task' }))[0])
    expect(onCreateTask).toHaveBeenCalledExactlyOnceWith(list)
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
    await openSpace(user)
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
    await openSpace(user)
    await user.click(await screen.findByRole('button', { name: 'Move API down' }))
    await waitFor(() => expect(hierarchyApi.reorder).toHaveBeenCalledWith('lists', [otherList.id, list.id]))
  })

  it('drags a List after a sibling', async () => {
    renderSpaces()
    await openSpace()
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

  it('keeps other spaces outside the current folder level', async () => {
    const anotherSpace = { ...space, id: 'space-2', name: 'Design' }
    const foreignList = { ...list, id: 'list-3', space: anotherSpace.id, name: 'Design backlog' }
    vi.mocked(hierarchyApi.spaces).mockResolvedValue([space, anotherSpace])
    vi.mocked(hierarchyApi.lists).mockResolvedValue([list, otherList, foreignList])
    renderSpaces()
    await openSpace()
    expect(screen.queryByRole('button', { name: 'Drag Design backlog to reorder' })).not.toBeInTheDocument()
  })

  it('drags a Group before an earlier sibling', async () => {
    vi.mocked(hierarchyApi.groups).mockResolvedValue([
      { id: 'group-1', list: list.id, name: 'First', position: 0 },
      { id: 'group-2', list: list.id, name: 'Second', position: 1 },
    ])
    renderSpaces()
    await openSpace()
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
    await openSpace(user)
    await user.click((await screen.findAllByRole('button', { name: 'Statuses' }))[0])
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
    await openPortfolio(user)
    for (const view of ['Board', 'Calendar', 'Gantt', 'Table', 'List']) {
      const tab = screen.getByRole('button', { name: new RegExp(`^${view}$`) })
      await user.click(tab)
      expect(tab.className).toContain('selected')
    }
    await user.click(await screen.findByRole('button', { name: 'Build endpoint' }))
    expect(onOpenTask).toHaveBeenCalledWith(expect.objectContaining({ id: task.id }))
    expect(screen.getByRole('button', { name: 'Status for Build endpoint' })).toBeDisabled()
    await user.click(screen.getByLabelText('More'))
    await user.click(screen.getByRole('button', { name: 'Manage statuses' }))
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Status template' }), 'Kanban')
    await user.click(screen.getByRole('button', { name: 'Apply changes' }))
    await waitFor(() => expect(hierarchyApi.configureStatuses).toHaveBeenCalledWith('lists', list.id, expect.objectContaining({
      inherit: false,
      statuses: expect.arrayContaining([expect.objectContaining({ code: 'REVIEW', category: 'ACTIVE' })]),
    })))
  })
})
