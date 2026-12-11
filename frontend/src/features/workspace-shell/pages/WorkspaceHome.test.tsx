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
import { projectApi, type Project } from '../../project-planning/projectService'
import { workspaceApi } from '../../workspaces/workspaceService'
import { chatApi, type ChatMessage } from '../../chat/chatService'
import { http } from '../../../core/api/http'
import WorkspaceHome from './WorkspaceHome'

vi.mock('../../auth/services/authService', () => ({
  confirmPasswordReset: vi.fn(), requestPasswordReset: vi.fn(), restoreUser: vi.fn(),
  signIn: vi.fn(), signOut: vi.fn(), signUp: vi.fn(), updateDisplayName: vi.fn(),
}))
vi.mock('../../chat/chatService', () => ({ chatApi: { rooms: vi.fn(), taskMessages: vi.fn(), taskMentionCandidates: vi.fn(), sendTaskMessage: vi.fn(), markTaskRead: vi.fn() } }))
vi.mock('../../chat/useChatSocket', () => ({ useChatSocket: () => ({ connected: false, send: () => {} }) }))
vi.mock('../../home/homeService', () => ({
  homeApi: {
    overview: vi.fn(), overviewAllTasks: vi.fn(), overviewTaskViewPreference: vi.fn(), saveOverviewTaskViewPreference: vi.fn(), overviewPreferences: vi.fn(), saveOverviewPreferences: vi.fn(), tasks: vi.fn(), taskForWorkspace: vi.fn(), statuses: vi.fn(), tasksForWorkspace: vi.fn(), statusesForWorkspace: vi.fn(), addStatus: vi.fn(), saveTask: vi.fn(), saveProjectTask: vi.fn(), updateTask: vi.fn(), updateTaskStatus: vi.fn(), taskActivity: vi.fn(),
    deleteTask: vi.fn(), canDeleteTodo: vi.fn().mockResolvedValue(false), deleteTodo: vi.fn(), addSubtask: vi.fn(), checkpoints: vi.fn(), addCheckpoint: vi.fn(), updateCheckpoint: vi.fn(), workItems: vi.fn(), updateWorkItem: vi.fn(), workItemComments: vi.fn(), addWorkItemComment: vi.fn(), generateWorkPlan: vi.fn(), timeEntries: vi.fn(), addTimeEntry: vi.fn(), taskTimer: vi.fn(), startTaskTimer: vi.fn(), stopTaskTimer: vi.fn(), dependencyEdges: vi.fn(), saveDependencyEdge: vi.fn(), removeDependencyEdge: vi.fn(), deployments: vi.fn(), recordDeployment: vi.fn(), customFields: vi.fn(), setCustomField: vi.fn(), taskFieldDefinitions: vi.fn(), createTaskField: vi.fn(), progressUpdates: vi.fn(), addProgressUpdate: vi.fn(), reviews: vi.fn(), requestReview: vi.fn(), reviewDecision: vi.fn(), inbox: vi.fn(), moveInbox: vi.fn(), setInboxRead: vi.fn(), clearInbox: vi.fn(), posts: vi.fn(),
    savePost: vi.fn(), updatePost: vi.fn(), deletePost: vi.fn(), meetings: vi.fn(), saveMeeting: vi.fn(), updateMeeting: vi.fn(),
    deleteMeeting: vi.fn(), comments: vi.fn(), taskComments: vi.fn(), saveComment: vi.fn(), setCommentRead: vi.fn(), resolveComment: vi.fn(),
  },
}))
vi.mock('../../workspaces/workspaceService', () => ({
  workspaceApi: { agents: vi.fn(), roles: vi.fn(), invitations: vi.fn(), list: vi.fn(), create: vi.fn(), update: vi.fn(), members: vi.fn(), teams: vi.fn(), teamMembers: vi.fn(), teamAgents: vi.fn(), teamBookmarks: vi.fn(), teamActivity: vi.fn(), heartbeat: vi.fn(), presence: vi.fn(), memberTaskPriorities: vi.fn(), memberActivity: vi.fn(), timeOff: vi.fn() },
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
  it('keeps the Posts composer usable and distinguishes a filtered feed from an empty workspace', async () => {
    const sample = { id:'post-a', title:'Release update', body:'The build is ready.', channel:'General', post_type:'ANNOUNCEMENT', scheduled_for:null, mentioned_user_ids:[], mention_all:false, created_at:'2026-12-10T09:00:00Z' }
    vi.mocked(homeApi.posts).mockResolvedValue([sample])
    vi.mocked(homeApi.savePost).mockResolvedValue(sample)
    const user = userEvent.setup()
    renderHome('/workspace/posts')
    expect(await screen.findByRole('heading',{name:'Release update'})).toBeVisible()
    const composer = within(screen.getByRole('form',{name:'Write a post'}))
    expect(composer.getByRole('button',{name:'Publish post'})).toBeDisabled()
    await user.click(screen.getByRole('button',{name:'New post'}))
    expect(composer.getByLabelText('Post channel')).toHaveFocus()
    await user.click(composer.getByRole('button',{name:'Expand composer'}))
    expect(composer.getByRole('button',{name:'Exit expanded composer'})).toHaveAttribute('aria-expanded','true')
    await user.selectOptions(screen.getByLabelText('Filter posts by channel'),'Welcome')
    expect(screen.getByRole('heading',{name:'No posts match these filters'})).toBeVisible()
    await user.click(screen.getByRole('button',{name:'Clear filters'}))
    expect(screen.getByRole('heading',{name:'Release update'})).toBeVisible()
    await user.selectOptions(composer.getByLabelText('Post channel'),'General')
    await user.type(composer.getByLabelText('Title'),'New update')
    await user.type(composer.getByLabelText('Post body'),'Ready to share.')
    await user.click(composer.getByRole('button',{name:'Publish post'}))
    await waitFor(()=>expect(homeApi.savePost).toHaveBeenCalledWith(expect.objectContaining({title:'New update',body:'Ready to share.',channel:'General'})))
  })
  it('changes the side panel during a touch swipe without activating a route', async () => {
    renderHome('/workspace/my-tasks?view=all&layout=list')
    const home=await screen.findByRole('button',{name:'Home'})
    const spaces=screen.getByRole('button',{name:'Spaces'})
    const prior=Object.getOwnPropertyDescriptor(document,'elementFromPoint')
    Object.defineProperty(document,'elementFromPoint',{configurable:true,value:()=>spaces})
    const touch=(target:HTMLElement,type:string,x:number,y:number)=>{
      const event = new Event(type,{bubbles:true})
      Object.defineProperties(event,{
        pointerType:{value:'touch'},pointerId:{value:1},clientX:{value:x},clientY:{value:y},
      })
      fireEvent(target,event)
    }
    try {
      touch(home,'pointerdown',25,100)
      touch(home,'pointermove',25,165)
      touch(home,'pointerup',25,165)
      fireEvent.click(home)
      expect(spaces).toHaveAttribute('aria-pressed','true')
      expect(screen.getByRole('navigation',{name:'Spaces navigation'})).toBeVisible()
      expect(screen.getByRole('heading',{name:'My Tasks'})).toBeVisible()
    } finally {
      if(prior)Object.defineProperty(document,'elementFromPoint',prior)
      else Reflect.deleteProperty(document,'elementFromPoint')
    }
  })

  it('previews More on hover without leaving the page and opens API Docs from the sidebar', async () => {
    const user=userEvent.setup()
    const mock=vi.spyOn(http,'get').mockResolvedValue({data:{workspace_id:'workspace-1',endpoints:[]}})
    try {
      renderHome('/workspace/my-tasks?view=all&layout=list')
      const more=await screen.findByRole('button',{name:'More'})
      await user.hover(more)
      expect(more).toHaveAttribute('aria-pressed','true')
      expect(screen.getByRole('heading',{name:'My Tasks'})).toBeVisible()
      expect(mock.mock.calls.some(([url])=>url==='/api-docs/')).toBe(false)
      await user.click(within(screen.getByRole('navigation',{name:'More navigation'})).getByRole('link',{name:'API Docs'}))
      expect(await screen.findByRole('heading',{name:'API Docs'})).toBeVisible()
      expect(await screen.findByText('No matching endpoints.')).toBeVisible()
    } finally {mock.mockRestore()}
  })

  it('shows installation instructions from the More sidebar when no browser prompt exists', async () => {
    const user=userEvent.setup()
    renderHome()
    await user.hover(await screen.findByRole('button',{name:'More'}))
    const menu=within(screen.getByRole('navigation',{name:'More navigation'}))
    await user.click(menu.getByRole('button',{name:'Download app'}))
    const dialog=within(await screen.findByRole('dialog',{name:'Install Workday'}))
    expect(dialog.getByText('Windows')).toBeVisible()
    expect(dialog.getByText('Android')).toBeVisible()
  })

  it('opens the browser install prompt from More without changing the page', async () => {
    const prompt=vi.fn().mockResolvedValue(undefined)
    const event=Object.assign(new Event('beforeinstallprompt',{cancelable:true}),{
      prompt,userChoice:Promise.resolve({outcome:'dismissed'}),
    })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    const user=userEvent.setup()
    renderHome()
    await user.click(await screen.findByRole('button',{name:'More'}))
    await user.click(within(screen.getByRole('navigation',{name:'More navigation'})).getByRole('button',{name:'Browse apps'}))
    const menu=within(screen.getByRole('dialog',{name:'More workspace apps'}))
    await user.click(menu.getByRole('button',{name:'Download app'}))
    expect(prompt).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog',{name:'Install Workday'})).toBeNull()
    expect(screen.getByRole('heading',{name:'My Tasks'})).toBeVisible()
  })

  it('opens the searchable file library from the Docs sidebar button', async () => {
    const mock=vi.spyOn(http,'get').mockResolvedValue({data:{files:[],portfolios:[],has_more:false,can_upload_workspace:true}})
    try {
      renderHome()
      fireEvent.click(await screen.findByRole('button',{name:'Docs'}))
      expect(await screen.findByRole('heading',{name:'Docs'})).toBeVisible()
      expect(screen.getByRole('searchbox',{name:'Search files'})).toBeVisible()
      expect(mock.mock.calls.some(([url])=>url==='/home/docs/')).toBe(true)
    } finally {mock.mockRestore()}
  })

  it('shows Performance Insights after All Teams with View permission', async () => {
    const mock = vi.spyOn(http, 'get').mockResolvedValue({data: {can_manage: false, commitments: [], profiles: [], tasks: [], members: []}})
    try {
      renderHome('/workspace/delivery-insights')
      expect(await screen.findByRole('heading', {name: 'Performance Insights'})).toBeVisible()
      const links = within(screen.getByRole('navigation', {name: 'Teams navigation'})).getAllByRole('link')
      expect(links.map(link => link.textContent?.toLowerCase())).toEqual(['all members', 'all teams', 'performance insights'])
      expect(screen.queryByText('Add commitment')).not.toBeInTheDocument()
    } finally { mock.mockRestore() }
  })

  it('shows a Performance Insights setup link to role managers but does not fetch scores', async () => {
    vi.mocked(workspaceApi.list).mockResolvedValue([{...workspace, role:'ADMIN', effective_permissions:{manage_roles:true,view_delivery_insights:false}}])
    const mock = vi.spyOn(http,'get')
    try {
      renderHome('/workspace/delivery-insights')
      expect(await screen.findByRole('link',{name:'Open Roles & Privileges'})).toBeVisible()
      expect(screen.getByRole('link',{name:'Performance Insights'})).toBeVisible()
      expect(mock.mock.calls.filter(([url])=>String(url).includes('/delivery-insights/'))).toHaveLength(0)
    } finally {mock.mockRestore()}
  })

  it('does not fetch Performance Insights when View is denied', async () => {
    vi.mocked(workspaceApi.list).mockResolvedValue([{...workspace, role: 'MEMBER', effective_permissions: {view_delivery_insights: false}}])
    const mock = vi.spyOn(http, 'get')
    try {
      renderHome('/workspace/delivery-insights')
      expect(await screen.findByText('You do not have access to Performance Insights.')).toBeVisible()
      expect(screen.queryByRole('link', {name: 'Performance Insights'})).toBeNull()
      expect(mock.mock.calls.filter(([url]) => String(url).includes('/delivery-insights/'))).toHaveLength(0)
    } finally { mock.mockRestore() }
  })
  it('shows full names for all task assignees in My Tasks List', async () => {
    vi.mocked(homeApi.tasks).mockResolvedValue([{ ...task, assignee_ids: ['external-a','external-b','external-c','external-d'],
      assignee_details: [{id:'external-a',name:'Amira Hasan'},{id:'external-b',name:'Naveen Shukla'},
        {id:'external-c',name:'Ruby Chen'},{id:'external-d',name:'Hannah Rossi'}] }])
    const user = userEvent.setup()
    renderHome('/workspace/my-tasks?view=all')
    const layouts = within(await screen.findByRole('navigation', { name: 'Task layouts' }))
    await user.click(layouts.getByRole('button', { name: 'List' }))
    for (const name of ['Amira Hasan', 'Naveen Shukla', 'Ruby Chen', 'Hannah Rossi'])
      expect(await screen.findByText(name)).toBeVisible()
  })

  it('shows full assignee names on My Tasks Kanban cards, including linked workspace names', async () => {
    vi.mocked(homeApi.tasks).mockResolvedValue([{ ...task, assignee_ids: ['external-a','external-b'],
      assignee_details: [{id:'external-a',name:'Amira Hasan'},{id:'external-b',name:'Naveen Shukla'}] }])
    renderHome('/workspace/my-tasks?view=all')
    const card = within((await screen.findByRole('button', { name: 'Plan launch' })).closest('article')!)
    expect(card.getByText('Amira Hasan')).toBeVisible()
    expect(card.getByText('Naveen Shukla')).toBeVisible()
  })

  it('defaults My Tasks to Kanban and keeps the other layouts selectable', async () => {
    const user = userEvent.setup()
    renderHome('/workspace/my-tasks?view=all')
    const layouts = within(await screen.findByRole('navigation', { name: 'Task layouts' }))
    expect(layouts.getAllByRole('button').map(button=>button.textContent?.trim())).toEqual(['Kanban', 'Gantt', 'Calendar', 'Table', 'List'])
    expect(layouts.getByRole('button', { name: 'Kanban' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(layouts.getByRole('button', { name: 'Table' }))
    expect(layouts.getByRole('button', { name: 'Table' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('uses Overview board controls without querying or displaying unrelated tasks', async () => {
    vi.mocked(homeApi.tasks).mockResolvedValue([
      { ...task, status: 'ASSIGNED', assignee_ids: [profile.id] },
      { ...task, id: 'other-task', title: 'Someone else’s task' },
    ])
    const user = userEvent.setup()
    renderHome('/workspace/my-tasks?view=all&filter=assigned')
    const board = await screen.findByRole('region', { name: 'Kanban board' })
    expect(await within(board).findByRole('button', { name: 'Plan launch' })).toBeVisible()
    expect(within(board).queryByRole('button', { name: 'Someone else’s task' })).not.toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Group by' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Due' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Compact cards' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(screen.getByRole('button', { name: 'Compact cards' }))
    expect(screen.getByRole('button', { name: 'Compact cards' })).toHaveAttribute('aria-pressed', 'false')
    await user.click(screen.getByRole('checkbox', { name: 'Hide empty columns' }))
    expect(within(board).queryByRole('region', { name: 'Done column' })).not.toBeInTheDocument()
    expect(homeApi.overviewAllTasks).not.toHaveBeenCalled()
    expect(homeApi.saveOverviewTaskViewPreference).not.toHaveBeenCalled()
  })

  it('honors an explicit My Tasks List link instead of the default', async () => {
    renderHome('/workspace/my-tasks?view=all&layout=list')
    const layouts = within(await screen.findByRole('navigation', { name: 'Task layouts' }))
    expect(layouts.getByRole('button', { name: 'List' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('attaches selected files when creating a task and clears them for the next draft', async () => {
    const user = userEvent.setup()
    vi.mocked(homeApi.saveTask).mockResolvedValue({ ...task, id: 'new-with-files', title: 'Task with files' })
    renderHome()
    const trigger = await screen.findByRole('button', { name: /^New Task$/i })
    await user.click(trigger)
    const modal = within(await screen.findByRole('dialog', { name: 'Create a task' }))
    const brief = new File(['%PDF-1.7'], 'brief.pdf', { type: 'application/pdf' })
    const notes = new File(['notes'], 'notes.txt', { type: 'text/plain' })
    await user.upload(modal.getByLabelText('Choose task attachments'), [brief, notes])
    expect(modal.getByText('brief.pdf')).toBeVisible()
    await user.click(modal.getByRole('button', { name: 'Remove notes.txt' }))
    expect(modal.queryByText('notes.txt')).not.toBeInTheDocument()
    await user.type(modal.getByRole('textbox', { name: 'Task name' }), 'Task with files')
    await user.click(modal.getByRole('button', { name: 'Create task' }))
    await waitFor(() => expect(homeApi.saveTask).toHaveBeenCalledWith(expect.objectContaining({ title: 'Task with files' }), workspace.id, [brief]))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Create a task' })).not.toBeInTheDocument())
    await user.click(trigger)
    expect(screen.queryByText('brief.pdf')).not.toBeInTheDocument()
  })

  it('keeps the copyable task ID in the header and displays the portfolio name instead of its UUID', async () => {
    const user=userEvent.setup()
    const item={...task,work_list:'19d7392c-8315-47e7-a37a-f46f8f4c780d',work_list_name:'Release board'}
    vi.mocked(homeApi.tasksForWorkspace).mockResolvedValue([item])
    vi.mocked(homeApi.tasks).mockResolvedValue([item])
    renderHome()
    await user.click(await screen.findByRole('button',{name:item.title}))
    const popup=within(await screen.findByRole('dialog',{name:'Task preview: '+item.title}))
    expect(popup.getByRole('button',{name:'Copy task ID'}).closest('header')).not.toBeNull()
    expect(popup.getByText('Release board')).toBeVisible()
    expect(popup.queryByText(item.work_list)).not.toBeInTheDocument()
    expect(popup.getAllByRole('button',{name:'Copy task ID'})).toHaveLength(1)
  })

  it('saves the checklist in preview without changing unrelated task fields', async () => {
    const user=userEvent.setup()
    const patch=vi.spyOn(http,'patch').mockResolvedValue({data:{...task,checklist:[{text:'Review rollout',done:false}]}})
    try {
      renderHome()
      await user.click(await screen.findByRole('button',{name:task.title}))
      const popup=screen.getByRole('dialog',{name:'Task preview: '+task.title})
      await user.click(within(popup).getByRole('button',{name:'Create checklist'}))
      const editor=within(popup).getByRole('region',{name:'checklist editor'})
      await user.type(within(editor).getByRole('textbox',{name:'New checklist item'}),'Review rollout')
      await user.click(within(editor).getByRole('button',{name:'Add item'}))
      await user.click(within(editor).getByRole('button',{name:'Save'}))
      await waitFor(()=>expect(patch).toHaveBeenCalledWith('/home/tasks/'+task.id+'/',{checklist:[{text:'Review rollout',done:false}]},{headers:{'X-Workspace-ID':workspace.id}}))
      expect(await within(popup).findByText('Review rollout')).toBeVisible()
      expect(popup).toHaveAccessibleName('Task preview: '+task.title)
      expect(within(popup).queryByRole('button',{name:'Mark task complete'})).not.toBeInTheDocument()
    } finally {patch.mockRestore()}
  })

  it('returns to the previous task on Back and closes the trail from outside', async () => {
    const user=userEvent.setup()
    const child={...task,id:'task-nested-preview',title:'Prepare launch notes',parent:task.id,subtasks:[]}
    const parent={...task,subtasks:[child]}
    vi.mocked(homeApi.tasks).mockResolvedValue([parent])
    vi.mocked(homeApi.tasksForWorkspace).mockResolvedValue([parent])
    renderHome()
    await user.click(await screen.findByRole('button',{name:task.title}))
    let popup=screen.getByRole('dialog',{name:'Task preview: '+task.title})
    await user.click(within(popup).getByRole('button',{name:child.title}))
    popup=screen.getByRole('dialog',{name:'Task preview: '+child.title})
    await user.click(within(popup).getByRole('button',{name:'Back to previous task or task list'}))
    popup=screen.getByRole('dialog',{name:'Task preview: '+task.title})
    await user.click(within(popup).getByRole('button',{name:'Quick add subtask'}))
    const creator=await screen.findByRole('dialog',{name:/create a subtask/i})
    fireEvent.mouseDown(creator,{clientX:-1,clientY:-1})
    expect(screen.queryByRole('dialog',{name:/create a subtask/i})).not.toBeInTheDocument()
    expect(popup).toBeInTheDocument()
    await user.click(within(popup).getByRole('button',{name:child.title}))
    popup=screen.getByRole('dialog',{name:'Task preview: '+child.title})
    fireEvent.mouseDown(popup,{clientX:-1,clientY:-1})
    expect(screen.queryByRole('dialog',{name:/Task preview:/})).not.toBeInTheDocument()
  })

  it('switches Comments and Activity, then opens the checklist editor from the same task pop-up', async () => {
    const user = userEvent.setup()
    vi.mocked(homeApi.taskActivity).mockResolvedValue([{id:'e1',label:'Due date changed',details:'2026-12-11T12:00:00Z',actor_name:'Portal Admin',created_at:'2026-12-10T09:00:00Z'}])
    renderHome()
    await user.click(await screen.findByRole('button',{name:task.title}))
    const dialog=await screen.findByRole('dialog',{name:'Task preview: '+task.title})
    const popup=within(dialog)
    expect(popup.getByRole('button',{name:'Comments'})).toHaveAttribute('aria-pressed','true')
    await user.click(popup.getByRole('button',{name:'Activity'}))
    expect(await popup.findByText('Due date changed')).toBeVisible()
    expect(popup.queryByRole('textbox',{name:'Write a message'})).toBeNull()
    await user.type(popup.getByRole('searchbox',{name:'Search task activity'}),'missing')
    expect(await popup.findByText('No matching activity.')).toBeVisible()
    await user.click(popup.getByRole('button',{name:'Comments'}))
    expect(popup.getByRole('textbox',{name:'Write a message'})).toBeVisible()
    await user.click(popup.getByRole('button',{name:'Create checklist'}))
    expect(screen.getByRole('dialog',{name:'Task preview: '+task.title})).toBe(dialog)
    await waitFor(()=>expect(popup.getByRole('textbox',{name:'New checklist item'})).toHaveFocus())
  })

  it('attaches a file to an existing task directly from preview', async () => {
    const user=userEvent.setup()
    const endpoint='/home/tasks/'+task.id+'/attachments/'
    const originalGet=http.get.bind(http)
    let saved=false
    const get=vi.spyOn(http,'get').mockImplementation((url,config)=>url===endpoint
      ? Promise.resolve({data:saved?[{id:2,name:'new.txt',size:4}]:[]}) : originalGet(url,config))
    const post=vi.spyOn(http,'post').mockImplementation(async()=>{saved=true;return {data:[]}})
    try {
      renderHome()
      await user.click(await screen.findByRole('button',{name:task.title}))
      const popup=within(await screen.findByRole('dialog',{name:'Task preview: '+task.title}))
      await user.click(popup.getByRole('button',{name:'Attach file'}))
      await user.upload(popup.getByLabelText('Choose task attachments'),new File(['note'],'new.txt',{type:'text/plain'}))
      await user.click(popup.getByRole('button',{name:'Upload to task'}))
      expect(await popup.findByRole('button',{name:'Download new.txt'})).toBeVisible()
      expect(post).toHaveBeenCalledWith(endpoint,expect.any(FormData),expect.objectContaining({headers:expect.objectContaining({'X-Workspace-ID':workspace.id})}))
    } finally {get.mockRestore();post.mockRestore()}
  })

  it('uses one icon rail for task tools and opens attachments from its paperclip', async () => {
    const user = userEvent.setup()
    const endpoint = '/home/tasks/' + task.id + '/attachments/'
    const originalGet = http.get.bind(http)
    const get = vi.spyOn(http, 'get').mockImplementation((url, config) => url === endpoint
      ? Promise.resolve({ data: [{ id: 1, name: 'notes.txt', size: 42 }] })
      : url === endpoint + '1/download/' ? Promise.resolve({ data: { size: 42, slice: () => ({ text: async () => 'Document preview content' }) } })
      : originalGet(url, config))
    try {
      renderHome()
      await user.click(await screen.findByRole('button', { name: task.title }))
      const preview = within(await screen.findByRole('dialog', { name: 'Task preview: ' + task.title }))
      expect(preview.getByRole('heading', { name: task.title, level: 1 })).toBeVisible()
      const rail = within(preview.getByRole('group', { name: 'Task quick tools' }))
      const actions = within(preview.getByRole('group', { name: 'Task actions' }))
      const dependencyButton = rail.getByRole('button', { name: 'Dependencies' })
      const checklistButton = rail.getByRole('button', { name: 'Create checklist' })
      const button = rail.getByRole('button', { name: 'Attach file' })
      for (const icon of [dependencyButton, checklistButton, button]) {
        expect(icon).toHaveTextContent(/^$/)
        expect(icon).toHaveAccessibleDescription(/.+/)
      }
      expect(actions.getAllByRole('button')).toHaveLength(1)
      expect(rail.getByLabelText('More task actions')).toBeInTheDocument()
      expect(preview.queryByRole('button', { name: 'Task attachments' })).not.toBeInTheDocument()
      await user.click(dependencyButton)
      expect(preview.getByRole('region', { name: 'dependencies editor' })).toBeVisible()
      await user.click(preview.getByRole('button', { name: 'Cancel' }))
      expect(preview.queryByText('notes.txt')).not.toBeInTheDocument()
      await user.click(button)
      expect(await preview.findByRole('button', { name: 'Download notes.txt' })).toBeVisible()
      expect(get).toHaveBeenCalledWith(endpoint, { headers: { 'X-Workspace-ID': workspace.id } })
      const eye = preview.getByRole('button', { name: 'Preview notes.txt' })
      const download = preview.getByRole('button', { name: 'Download notes.txt' })
      expect(eye).toHaveTextContent(/^$/)
      expect(download).toHaveTextContent(/^$/)
      await user.click(eye)
      const filePreview = within(await screen.findByRole('dialog', { name: 'notes.txt' }))
      expect(await filePreview.findByText('Document preview content')).toBeVisible()
      await user.click(filePreview.getByRole('button', { name: 'Close preview' }))
      expect(screen.queryByRole('dialog', { name: 'notes.txt' })).not.toBeInTheDocument()
      expect(eye).toHaveFocus()

      await user.click(button)
      expect(preview.queryByText('notes.txt')).not.toBeInTheDocument()
    } finally {
      get.mockRestore()
    }
  })

  it('opens a scoped membership in read-only Spaces rather than workspace-wide Overview', async () => {
    vi.mocked(workspaceApi.list).mockResolvedValue([{ ...workspace, name: 'Scoped Product', role: 'MEMBER', access_scope: 'PORTFOLIO' }])
    const spies = [
      vi.spyOn(hierarchyApi, 'spaces').mockResolvedValue([{ id:'s1', name:'Product design', position:0, can_edit:false }]),
      vi.spyOn(hierarchyApi, 'folders').mockResolvedValue([]),
      vi.spyOn(hierarchyApi, 'lists').mockResolvedValue([]),
      vi.spyOn(hierarchyApi, 'groups').mockResolvedValue([]),
    ]
    try {
      renderHome('/workspace/')
      expect(await screen.findByRole('heading', { name: 'Scoped Product' })).toBeVisible()
      expect(await screen.findByRole('button', { name: 'Open Product design space' })).toBeVisible()
      expect(screen.queryByRole('button', { name: /New Space|Quick create task|Create workspace/ })).not.toBeInTheDocument()
      expect(homeApi.overviewAllTasks).not.toHaveBeenCalled()
    } finally {
      spies.forEach(spy => spy.mockRestore())
    }
  })

  it('opens the Teams member table from the rail and keeps the other directory views available', async () => {
    const user = userEvent.setup()
    vi.mocked(workspaceApi.agents).mockResolvedValue([])
    vi.mocked(workspaceApi.invitations).mockResolvedValue([])
    renderHome()
    const rail = await screen.findByRole('button', { name: /^Teams$/ })
    await user.click(rail)
    expect(await screen.findByRole('heading', { name: 'All Members' })).toBeVisible()
    expect(screen.queryByRole('button', { name: /^Create team$/ })).not.toBeInTheDocument()
    expect(await screen.findByRole('searchbox', { name: /^Search people$/ })).toBeVisible()
    expect(await screen.findByRole('table', { name: 'Workspace members' })).toBeVisible()
    const links = within(screen.getByRole('navigation', { name: 'Teams navigation' })).getAllByRole('link')
    expect(links[0]).toHaveAccessibleName('All Members')
    await user.click(links[1])
    expect(await screen.findByRole('heading', { name: /^All Teams$/ })).toBeVisible()
    expect(screen.getByRole('button', { name: /^Create team$/ })).toBeVisible()
    await user.click(rail)
    expect(await screen.findByRole('heading', { name: 'All Members' })).toBeVisible()
    await user.click(within(screen.getByRole('navigation', { name: 'Teams navigation' })).getByRole('link', { name: 'All Members' }))
    expect(await screen.findByRole('table', { name: 'Workspace members' })).toBeVisible()
  })

  it('opens full Chat directly from the app rail while viewing All Members', async () => {
    const user = userEvent.setup()
    vi.mocked(chatApi.rooms).mockResolvedValue([])
    vi.mocked(workspaceApi.invitations).mockResolvedValue([])
    renderHome('/workspace/members')
    expect(await screen.findByRole('heading', { name: 'All Members' })).toBeVisible()
    await user.click(screen.getByRole('button', { name: /^Chat$/ }))
    expect(await screen.findByRole('heading', { name: /^Chat$/ })).toBeVisible()
    expect(screen.getByRole('textbox', { name: 'Search chats' })).toBeVisible()
    expect(screen.queryByRole('heading', { name: 'All Members' })).not.toBeInTheDocument()
    expect(within(screen.getByRole('navigation', { name: 'Chat navigation' })).getByRole('link', { name: 'Open chat' })).toHaveAttribute('href','/workspace/chat')
    await waitFor(() => expect(chatApi.rooms).toHaveBeenCalled())
  })

  it('opens Create workspace from the selector and restores focus on cancel', async () => {
    const user = userEvent.setup()
    renderHome()
    const selector = await screen.findByRole('button', { name: /^Workspace selector:/ })
    await user.click(selector)
    await user.click(screen.getByRole('button', { name: 'Add workspace' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Create workspace' }))
    const name = dialog.getByRole('textbox', { name: 'Workspace name' })
    expect(name).toHaveFocus()
    expect(name).toHaveAccessibleDescription('Choose a name your team will recognize.')
    expect(dialog.getByRole('button', { name: 'Create workspace' })).toBeDisabled()
    await user.type(name, 'Temporary draft')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Create workspace' })).not.toBeInTheDocument()
    expect(selector).toHaveFocus()
    expect(workspaceApi.create).not.toHaveBeenCalled()
    await user.click(selector)
    await user.click(screen.getByRole('button', { name: 'Add workspace' }))
    const reopened = within(await screen.findByRole('dialog', { name: 'Create workspace' }))
    expect(reopened.getByRole('textbox', { name: 'Workspace name' })).toHaveValue('')
    await user.click(reopened.getByRole('button', { name: 'Cancel' }))
    expect(selector).toHaveFocus()
  })

  it('keeps the Create workspace draft through a pending request and retry', async () => {
    const user = userEvent.setup()
    const created = { ...workspace, id: 'workspace-retry', name: 'Product Design' }
    let rejectCreate!: (error: Error) => void
    vi.mocked(workspaceApi.create).mockImplementationOnce(() => new Promise((_, reject) => { rejectCreate = reject })).mockResolvedValueOnce(created)
    renderHome()
    await user.click(await screen.findByRole('button', { name: /^Workspace selector:/ }))
    await user.click(screen.getByRole('button', { name: 'Add workspace' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Create workspace' }))
    const name = dialog.getByRole('textbox', { name: 'Workspace name' })
    await user.type(name, '  Product Design  ')
    await user.click(dialog.getByRole('button', { name: 'Create workspace' }))
    expect(await dialog.findByRole('button', { name: /Creating workspace/ })).toBeDisabled()
    expect(dialog.getByRole('button', { name: 'Cancel' })).toBeDisabled()
    await user.keyboard('{Escape}')
    expect(screen.getByRole('dialog', { name: 'Create workspace' })).toBeVisible()
    expect(workspaceApi.create).toHaveBeenCalledExactlyOnceWith('Product Design')
    rejectCreate(new Error('Temporary failure'))
    expect(await dialog.findByRole('alert')).toHaveTextContent('Could not create the workspace')
    expect(name).toHaveValue('  Product Design  ')
    await user.click(dialog.getByRole('button', { name: 'Create workspace' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Workspace selector: Product Design' })).toBeVisible())
    expect(screen.queryByRole('dialog', { name: 'Create workspace' })).not.toBeInTheDocument()
  })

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

  it('creates from the top bar without leaving Overview and exposes header search', async () => {
    renderHome('/workspace/')
    const quickCreate = await screen.findByRole('button', { name: 'Create task from top bar' })
    await waitFor(() => expect(quickCreate).toBeEnabled())
    fireEvent.click(quickCreate)
    const dialog = await screen.findByRole('dialog', {name:'Create a task'})
    expect(within(dialog).getByPlaceholderText('Task name')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'My Tasks' })).not.toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('combobox', { name: 'Search workspace' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Run search' })).toBeEnabled()
    expect(screen.queryByText('Ctrl K')).not.toBeInTheDocument()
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


  const inboxNotice = { id:'notice-1', kind:'TASK_CREATED' as const, task_id:task.id, title:'Task created', summary:task.title, state:'PRIMARY' as const, is_read:false, created_at:'2026-12-10T08:30:00Z' }

  it('opens a task by clicking the Inbox notification and marks it read', async () => {
    const user=userEvent.setup()
    vi.mocked(homeApi.inbox).mockResolvedValue([inboxNotice])
    vi.mocked(homeApi.taskForWorkspace).mockResolvedValue(task)
    vi.mocked(homeApi.setInboxRead).mockResolvedValue(undefined as never)
    renderHome('/workspace/inbox?state=PRIMARY')
    const link=await screen.findByRole('link',{name:'Open task: Plan launch'})
    expect(link).toHaveAttribute('href','/workspace/inbox?state=PRIMARY&task=task-1&workspace=workspace-1')
    await user.click(within(link).getByText('Plan launch'))
    expect(await screen.findByRole('button',{name:'Close task details'})).toBeInTheDocument()
    expect(homeApi.taskForWorkspace).toHaveBeenCalledWith(task.id,workspace.id)
    await waitFor(()=>expect(homeApi.setInboxRead).toHaveBeenCalledWith(inboxNotice.id,true))
    await user.click(screen.getByRole('button',{name:'Close task details'}))
    expect(screen.queryByRole('button',{name:'Close task details'})).not.toBeInTheDocument()
    expect(screen.getByRole('heading',{name:'Inbox'})).toBeInTheDocument()
  })


  it('reports a blocker from More task actions and opens its thread in the task pop-up', async()=>{
    const user=userEvent.setup()
    const route='/home/tasks/'+task.id+'/blockers/'
    const reported={id:'blocker-1',description:'Waiting for test access',reporter:'Home Member',recipient:'Casey',created_at:'2026-12-11T08:30:00Z',resolved_at:null,can_act:true,can_apply:true,pending:null,entries:[]}
    const getOrig=http.get.bind(http)
    let rows:typeof reported[]=[]
    const get=vi.spyOn(http,'get').mockImplementation((url,config)=>url===route?Promise.resolve({data:(config?.params as {people?: number}|undefined)?.people?[{id:'casey',name:'Casey'},{id:'jamie',name:'Jamie'}]:{results:rows,open_count:rows.length,due_at:null,time_zone:'UTC'}}):getOrig(url,config))
    const post=vi.spyOn(http,'post').mockImplementation(async()=>{rows=[reported];return {data:reported}})
    try {
      renderHome()
      await user.click(await screen.findByRole('button',{name:task.title}))
      const popup=within(await screen.findByRole('dialog',{name:'Task preview: '+task.title}))
      await user.click(popup.getByLabelText('More task actions'))
      expect(popup.getByRole('button',{name:/^Add field$/})).toBeVisible()
      await user.click(popup.getByRole('button',{name:'Report blocker'}))
      const form=within(await screen.findByRole('dialog',{name:'Report blocker'}))
      fireEvent.change(form.getByRole('textbox',{name:/blocking this task/}),{target:{value:reported.description}})
      expect(form.getByRole('button',{name:'Report & notify'})).toBeDisabled()
      await form.findByRole('button',{name:'Jamie'})
      fireEvent.change(form.getByRole('searchbox',{name:'Find a person'}),{target:{value:'case'}})
      expect(form.queryByRole('button',{name:'Jamie'})).not.toBeInTheDocument()
      await user.click(form.getByRole('button',{name:'Casey'}))
      expect(form.getByRole('button',{name:'Casey'})).toHaveAttribute('aria-pressed','true')
      expect(post.mock.calls.some(([url])=>url===route)).toBe(false)
      await user.click(form.getByRole('button',{name:'Report & notify'}))
      expect(await popup.findByRole('region',{name:'Task blockers'})).toHaveTextContent(reported.description)
      expect(post).toHaveBeenCalledWith(route,{description:reported.description,recipient_id:'casey'},{headers:{'X-Workspace-ID':workspace.id}})
      expect(popup.getByRole('button',{name:'1 open blocker'})).toBeVisible()
    } finally {get.mockRestore();post.mockRestore()}
  })

  it('opens the exact blocker from Inbox and applies buffer days in one click', async()=>{
    const user=userEvent.setup()
    const route='/home/tasks/'+task.id+'/blockers/'
    const from='2026-12-11T09:00:00Z', to='2026-12-15T09:00:00Z'
    const item={id:'blocker-2',description:'Waiting for project access',reporter:'Reporter',recipient:'Home Member',created_at:from,resolved_at:null,can_act:true,can_apply:true,pending:null,entries:[]}
    const other={...item,id:'blocker-1',description:'A different blocker'}
    const notice={...inboxNotice,id:'blocker-notice',kind:'TASK_BLOCKER' as const,blocker_id:item.id,title:'You were tagged on a blocker',summary:item.description}
    vi.mocked(homeApi.inbox).mockResolvedValue([inboxNotice,notice])
    vi.mocked(homeApi.taskForWorkspace).mockResolvedValue({...task,due_at:from})
    vi.mocked(homeApi.setInboxRead).mockResolvedValue(undefined as never)
    const getOrig=http.get.bind(http)
    const get=vi.spyOn(http,'get').mockImplementation((url,config)=>url===route?Promise.resolve({data:{results:[other,item],open_count:2,due_at:from,time_zone:'UTC'}}):getOrig(url,config))
    const post=vi.spyOn(http,'post').mockImplementation(async (_url,data)=> (data as {operation:string}).operation==='preview'
      ? {data:{due_at:from,proposed_due_at:to,days:2,time_zone:'UTC',request_id:null}}
      : {data:{blocker:item,due_at:to,schedule_buffer_days:2,schedule_changed:true}})
    try {
      renderHome('/workspace/inbox?state=PRIMARY')
      const link=await screen.findByRole('link',{name:'Open task: You were tagged on a blocker'})
      expect(link.getAttribute('href')).toContain('blocker=blocker-2')
      await user.click(link)
      const panel=within(await screen.findByRole('region',{name:'Task blockers'}))
      expect(await panel.findByRole('article')).toHaveTextContent(item.description)
      expect(panel.getByRole('article')).not.toHaveTextContent(other.description)
      await waitFor(()=>expect(homeApi.setInboxRead).toHaveBeenCalledWith(notice.id,true))
      expect(homeApi.setInboxRead).not.toHaveBeenCalledWith(inboxNotice.id,true)
      await user.click(panel.getByRole('button',{name:'Add buffer days'}))
      fireEvent.change(panel.getByRole('spinbutton',{name:'Buffer days'}),{target:{value:'2'}})
      expect(panel.getByRole('textbox',{name:'Description (optional)'})).toHaveValue('')
      expect(panel.queryByRole('button',{name:'Preview due date'})).toBeNull()
      await user.click(panel.getByRole('button',{name:'Update'}))
      await waitFor(()=>expect(post).toHaveBeenCalledWith(route+item.id+'/',{
        operation:'apply',days:2,expected_request_id:undefined,expected_due_at:from,expected_proposed_due_at:to},
        {headers:{'X-Workspace-ID':workspace.id}}))
    } finally {get.mockRestore();post.mockRestore()}
  })

  it('updates buffer days for an undated task using the entered starting date', async()=>{
    const user=userEvent.setup()
    const route='/home/tasks/'+task.id+'/blockers/'
    const baseline='2026-12-11T17:00:00Z', proposed='2026-12-14T17:00:00Z'
    const item={id:'blocker-undated',description:'Undated blocker',reporter:'Reporter',recipient:'Member',
      created_at:baseline,resolved_at:null,can_act:true,can_apply:true,pending:null,entries:[]}
    vi.mocked(homeApi.taskForWorkspace).mockResolvedValue({...task,due_at:null})
    const getOrig=http.get.bind(http)
    const get=vi.spyOn(http,'get').mockImplementation((url,config)=>url===route
      ? Promise.resolve({data:{results:[item],open_count:1,due_at:null,time_zone:'UTC'}}):getOrig(url,config))
    const post=vi.spyOn(http,'post').mockImplementation(async (_url,data)=>(data as {operation:string}).operation==='preview'
      ? {data:{due_at:null,base_date:'2026-12-11',base_due_at:baseline,proposed_due_at:proposed,days:1,request_id:null,time_zone:'UTC'}}
      : {data:{blocker:item,due_at:proposed,schedule_buffer_days:1,schedule_changed:true}})
    try{
      renderHome('/workspace/inbox?state=PRIMARY&task=task-1&workspace=workspace-1&blocker=blocker-undated')
      const panel=within(await screen.findByRole('region',{name:'Task blockers'}))
      await user.click(await panel.findByRole('button',{name:'Add buffer days'}))
      const update=panel.getByRole('button',{name:'Update'})
      expect(update).toBeDisabled()
      fireEvent.change(panel.getByLabelText('Starting target date'),{target:{value:'2026-12-11'}})
      fireEvent.change(panel.getByRole('textbox',{name:'Description (optional)'}),{target:{value:'Waiting on access'}})
      await user.click(update)
      await waitFor(()=>expect(post).toHaveBeenCalledWith(route+item.id+'/',expect.objectContaining({
        operation:'apply',days:1,base_date:'2026-12-11',body:'Waiting on access',expected_due_at:null,expected_proposed_due_at:proposed}),
        {headers:{'X-Workspace-ID':workspace.id}}))
    }finally{get.mockRestore();post.mockRestore()}
  })

  it('uses the original workspace for a blocker shown in another workspace Inbox', async()=>{
    vi.mocked(homeApi.inbox).mockResolvedValue([{...inboxNotice,id:'cross-notice',kind:'TASK_BLOCKER',
      title:'Tagged on a blocker',blocker_id:'other-blocker',workspace_id:'task-source',workspace_name:'Project workspace'}])
    renderHome('/workspace/inbox?state=PRIMARY')
    const row=await screen.findByRole('link',{name:'Open task: Tagged on a blocker'})
    expect(row).toHaveAttribute('href','/workspace/inbox?state=PRIMARY&task=task-1&workspace=task-source&blocker=other-blocker')
    expect(row).toHaveTextContent('Project workspace')
  })

  it('shows Delete beside Edit only for eligible To do tasks and requires confirmation', async()=>{
    const user=userEvent.setup()
    const confirm=vi.spyOn(window,'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    vi.mocked(homeApi.canDeleteTodo).mockResolvedValueOnce(true)
    vi.mocked(homeApi.deleteTodo).mockResolvedValueOnce({} as Awaited<ReturnType<typeof homeApi.deleteTodo>>)
    try {
      renderHome('/workspace/my-tasks?view=all&task=task-1')
      const dialog=await screen.findByRole('dialog',{name:'Task preview: '+task.title})
      const modal=within(dialog)
      const button=await modal.findByRole('button',{name:'Delete'})
      expect(modal.getByRole('button',{name:'Edit'}).nextElementSibling).toBe(button)
      await user.click(button)
      expect(homeApi.deleteTodo).not.toHaveBeenCalled()
      await user.click(button)
      await waitFor(()=>expect(homeApi.deleteTodo).toHaveBeenCalledWith(task.id,workspace.id))
      await waitFor(()=>expect(dialog).not.toBeInTheDocument())
    } finally {confirm.mockRestore()}
  })

  it('does not offer Delete once the task is In progress', async()=>{
    vi.mocked(homeApi.tasks).mockResolvedValue([{...task,status:'IN_PROGRESS'}])
    renderHome('/workspace/my-tasks?view=all&task=task-1')
    const modal=within(await screen.findByRole('dialog',{name:'Task preview: '+task.title}))
    expect(modal.getByRole('button',{name:'Edit'})).toBeVisible()
    expect(modal.queryByRole('button',{name:'Delete'})).not.toBeInTheDocument()
    expect(homeApi.canDeleteTodo).not.toHaveBeenCalled()
  })

  it('shows a permission-checked linked project task on the workspace Overview board', async()=>{
    const user=userEvent.setup()
    const original=http.get.bind(http)
    const linked=vi.spyOn(http,'get').mockImplementation(async (url, config)=>{
      if(url==='/project-planning/overview/references/')return {data:{results:[{
        id:'linked-origin-task',title:'Linked delivery task',status:'TODO',priority:'NORMAL',workspace_id:'other-ws',
        workspace_name:'Destination workspace',project_name:'Linked project label',relationship:'PROJECT_LINK',
        can_update:false,status_options:[],due_at:null,
      }]}}
      return original(url,config)
    })
    try {
      renderHome('/workspace/')
      await user.click(within(await screen.findByRole('navigation',{name:'Task views'})).getByRole('button',{name:'Kanban'}))
      const board=within(await screen.findByRole('region',{name:'Kanban board'}))
      const card=await board.findByRole('button',{name:'Linked delivery task'})
      expect(card.closest('article')).toHaveAttribute('draggable','false')
      expect(board.getByText('Linked project label')).toHaveAttribute('title','Destination workspace')
      expect(linked).toHaveBeenCalledWith('/project-planning/overview/references/',{headers:{'X-Workspace-ID':workspace.id}})
    } finally {linked.mockRestore()}
  })
  it('links a project task opened from Overview to its exact original task', async()=>{
    const user=userEvent.setup()
    const projectTask={...task,workspace_id:workspace.id,workspace_name:workspace.name,source:{space_id:'space-1',space_name:'Delivery',list_id:'list-1',list_name:'Tasks',
      project:{id:'project-1',name:'App rollout'}}}
    const base=await homeApi.overviewAllTasks({workspace:workspace.id})
    vi.mocked(homeApi.overviewAllTasks).mockResolvedValue({...base,results:[projectTask],recent_tasks:[projectTask]})
    renderHome('/workspace/')
    const hub=within(await screen.findByRole('navigation',{name:'Browse workspace work'}))
    expect(hub.getByRole('link',{name:'Portfolios'})).toHaveAttribute('href','/workspace/spaces?workspace=workspace-1&browse=portfolios')
    expect(hub.getByRole('link',{name:'Projects'})).toHaveAttribute('href','/workspace/spaces?workspace=workspace-1&browse=projects')
    expect(hub.getByRole('link',{name:'Tasks'})).toHaveAttribute('href','/workspace/spaces?workspace=workspace-1&browse=tasks')
    await user.click(within(await screen.findByRole('navigation',{name:'Task views'})).getByRole('button',{name:'Kanban'}))
    const board=within(await screen.findByRole('region',{name:'Kanban board'}))
    expect(await board.findByText('App rollout')).toBeVisible()
    await user.click(await board.findByRole('button',{name:task.title}))
    const panel=within(await screen.findByRole('dialog',{name:'Task preview: '+task.title}))
    expect(panel.getByRole('link',{name:'Open in App rollout'})).toHaveAttribute('href','/workspace/projects?workspace=workspace-1&project=project-1&task=task-1')
  })

  it('opens an Inbox notification from its URL without relying on the feed', async () => {
    vi.mocked(homeApi.taskForWorkspace).mockResolvedValue(task)
    renderHome('/workspace/inbox?state=LATER&task=task-1&workspace=workspace-1')
    expect(await screen.findByRole('button',{name:'Close task details'})).toBeInTheDocument()
    expect(homeApi.taskForWorkspace).toHaveBeenCalledWith(task.id,workspace.id)
    expect(homeApi.setInboxRead).not.toHaveBeenCalled()
  })

  it('moves an Inbox notification to Later without opening its task', async () => {
    const user=userEvent.setup()
    vi.mocked(homeApi.inbox).mockResolvedValue([inboxNotice])
    vi.mocked(homeApi.moveInbox).mockResolvedValue(undefined as never)
    renderHome('/workspace/inbox?state=PRIMARY')
    await user.click(await screen.findByRole('button',{name:'Later'}))
    await waitFor(()=>expect(homeApi.moveInbox).toHaveBeenCalledWith(inboxNotice.id,'LATER'))
    expect(homeApi.taskForWorkspace).not.toHaveBeenCalled()
  })

  it('reports an unavailable Inbox task without marking it read', async () => {
    vi.mocked(homeApi.inbox).mockResolvedValue([inboxNotice])
    vi.mocked(homeApi.taskForWorkspace).mockRejectedValueOnce(new Error('Not found'))
    renderHome('/workspace/inbox?state=PRIMARY&task=task-1&workspace=workspace-1')
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn')
    expect(homeApi.setInboxRead).not.toHaveBeenCalled()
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

  it('saves named checkpoints from below the task description', async () => {
    const user = userEvent.setup()
    renderHome()
    await user.click(await screen.findByRole('button', { name: 'New Task' }))
    const modal = within(screen.getByRole('dialog', { name: 'Create a task' }))
    const checkpoints = modal.getByRole('region', { name: 'Checkpoints' })
    expect(modal.getByLabelText(/Description/).compareDocumentPosition(checkpoints) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await user.type(modal.getByRole('textbox', { name: 'Task name' }), 'Checkpoint plan')
    const fields = within(checkpoints)
    await user.click(fields.getByRole('button', { name: 'Add checkpoint' }))
    const first = fields.getByRole('textbox', { name: 'Checkpoint 1' })
    expect(first).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(fields.getAllByRole('textbox')).toHaveLength(1)
    await user.keyboard('Confirm scope{Enter}')
    expect(fields.getByRole('textbox', { name: 'Checkpoint 2' })).toHaveFocus()
    expect(homeApi.saveTask).not.toHaveBeenCalled()
    await user.keyboard('Test the release')
    await user.click(fields.getByRole('button', { name: 'Add checkpoint after 1' }))
    expect(fields.getByRole('textbox', { name: 'Checkpoint 2' })).toHaveFocus()
    expect(fields.getByRole('textbox', { name: 'Checkpoint 3' })).toHaveValue('Test the release')
    await user.click(fields.getByRole('button', { name: 'Remove checkpoint 2' }))
    expect(fields.getByRole('textbox', { name: 'Checkpoint 2' })).toHaveValue('Test the release')
    await user.click(modal.getByRole('button', { name: 'Create task' }))
    await waitFor(() => expect(homeApi.saveTask).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Checkpoint plan', checkpoint_titles: ['Confirm scope', 'Test the release'],
    })))
  }, 15000)

  it('shows checkpoint-only comments before and after marking the checkpoint complete', async () => {
    const user = userEvent.setup()
    const item = { id: 'step1', sequence: 1, title: 'Confirm scope', weight_percent: 100, target_at: null,
      is_completed: false, completed_at: null, completed_by_id: null, created_at: '', updated_at: '' }
    const completed = { ...item, is_completed: true }
    const history: Awaited<ReturnType<typeof homeApi.workItemComments>>['results'] = []
    vi.mocked(homeApi.workItemComments).mockImplementation(async () => ({ results: [...history], can_comment: true }))
    vi.mocked(homeApi.addWorkItemComment).mockImplementation(async (_taskId, _itemId, body) => {
      const row = { id: String(history.length + 1), body, author_name: 'Portal Admin', created_at: '2026-12-08T00:00:00Z' }
      history.push(row)
      return row
    })
    vi.mocked(homeApi.workItems).mockResolvedValue({ results: [item], planned_percent: 100, progress_percent: 0 })
    vi.mocked(homeApi.updateWorkItem).mockImplementation(async () => {
      vi.mocked(homeApi.workItems).mockResolvedValue({ results: [completed], planned_percent: 100, progress_percent: 100 })
      return { work_item: completed, planned_percent: 100, progress_percent: 100 }
    })
    renderHome()
    await user.click(await screen.findByRole('button', { name: 'Plan launch' }))
    const opener = await screen.findByRole('button', { name: 'Comments on Confirm scope' })
    await user.click(opener)
    const thread = within(screen.getByRole('region', { name: 'Comments on Confirm scope' }))
    await user.type(await thread.findByRole('textbox', { name: 'Checkpoint comment' }), 'Before completion')
    await user.click(thread.getByRole('button', { name: 'Post comment' }))
    expect(await thread.findByText('Before completion')).toBeVisible()
    expect(screen.getByRole('checkbox', { name: 'Complete Confirm scope' })).not.toBeChecked()
    await user.click(screen.getByRole('checkbox', { name: 'Complete Confirm scope' }))
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Complete Confirm scope' })).toBeChecked())
    await user.type(thread.getByRole('textbox', { name: 'Checkpoint comment' }), 'After completion')
    await user.click(thread.getByRole('button', { name: 'Post comment' }))
    expect(await thread.findByText('After completion')).toBeVisible()
    expect(homeApi.addWorkItemComment).toHaveBeenLastCalledWith(task.id, item.id, 'After completion', workspace.id)
    await user.click(opener)
    expect(screen.queryByRole('region', { name: 'Comments on Confirm scope' })).not.toBeInTheDocument()
    await user.click(opener)
    expect(await screen.findByText('Before completion')).toBeVisible()
  }, 20000)

  it('checks off a task checkpoint and updates progress without closing the task', async () => {
    const user = userEvent.setup()
    const item = { id: 'step1', sequence: 1, title: 'Confirm scope', weight_percent: 25, target_at: null,
      is_completed: false, completed_at: null, completed_by_id: null, created_at: '', updated_at: '' }
    const completed = { ...item, is_completed: true }
    vi.mocked(homeApi.workItems).mockResolvedValue({ results: [item], planned_percent: 100, progress_percent: 0 })
    vi.mocked(homeApi.updateWorkItem).mockImplementation(async () => {
      vi.mocked(homeApi.workItems).mockResolvedValue({ results: [completed], planned_percent: 100, progress_percent: 25 })
      return { work_item: completed, planned_percent: 100, progress_percent: 25 }
    })
    renderHome()
    await user.click(await screen.findByRole('button', { name: 'Plan launch' }))
    const checkpoints = within(await screen.findByRole('region', { name: 'Work checkpoints' }))
    await user.click(checkpoints.getByRole('checkbox', { name: /Confirm scope/ }))
    await waitFor(() => expect(screen.getByRole('progressbar', { name: 'Work progress' })).toHaveAttribute('aria-valuenow', '25'))
    expect(checkpoints.getByRole('checkbox', { name: /Confirm scope/ })).toBeChecked()
    expect(homeApi.updateWorkItem).toHaveBeenCalledWith(task.id, 'step1', { is_completed: true }, workspace.id)
  }, 15000)

  it('updates the open parent progress when a subtask is completed or reopened', async () => {
    const user = userEvent.setup()
    const statuses = [
      { code: 'IN_PROGRESS', name: 'In progress', category: 'ACTIVE' as const, color: '#3978e5', position: 1 },
      { code: 'DONE', name: 'Done', category: 'DONE' as const, color: '#278455', position: 2 },
    ]
    const child = { ...task, id: 'subtask-progress', title: 'Implement checklist', parent: task.id, status: 'IN_PROGRESS', available_statuses: statuses, progress_percent: 33, assignee_ids: [profile.id] }
    const parent = { ...task, subtasks: [child], progress_breakdown: { checkpoints: 0, completed_checkpoints: 0 }, progress_percent: 33 }
    let persisted = [parent]
    vi.mocked(homeApi.tasks).mockImplementation(async () => persisted)
    vi.mocked(homeApi.tasksForWorkspace).mockImplementation(async () => persisted)
    vi.mocked(homeApi.updateTaskStatus).mockImplementation(async (_id, status) => {
      const updated = { ...child, status }
      persisted = [{ ...parent, subtasks: [updated], progress_percent: status === 'DONE' ? 100 : 33 }]
      return updated
    })
    renderHome()
    await user.click(await screen.findByRole('button', { name: task.title }))
    const panel = within(await screen.findByRole('region', { name: 'Task details: Plan launch' }))
    const progress = panel.getByRole('progressbar', { name: 'Work progress' })
    expect(progress).toHaveAttribute('aria-valuenow', '33')
    await user.click(panel.getByRole('button', { name: 'Status for Implement checklist' }))
    await user.click(panel.getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(progress).toHaveAttribute('aria-valuenow', '100'))
    await user.click(panel.getByRole('button', { name: 'Status for Implement checklist' }))
    await user.click(panel.getByRole('button', { name: 'In progress' }))
    await waitFor(() => expect(progress).toHaveAttribute('aria-valuenow', '33'))
    await user.click(panel.getByRole('button', { name: 'Close task details' }))
    await user.click(await screen.findByRole('button', { name: task.title }))
    expect(await screen.findByRole('progressbar', { name: 'Work progress' })).toHaveAttribute('aria-valuenow', '33')
  }, 15000)

  it('opens the full task popup from a portfolio and shows the new task there after saving', async () => {
    const user = userEvent.setup()
    const space = { id: 'space-1', name: 'Delivery', position: 0 }
    const list = { id: 'portfolio-1', name: 'PM_Tool', space: space.id, folder: null, position: 0 }
    const created = { id: 'task-portfolio', title: 'Plan the release', description: 'Scope the release', status: 'BACKLOG', priority: 'NORMAL' as const, due_at: null, parent: null, assignee_ids: [], subtasks: [], work_list: list.id, list_ids: [list.id] }
    vi.spyOn(hierarchyApi, 'spaces').mockResolvedValue([space])
    vi.spyOn(hierarchyApi, 'folders').mockResolvedValue([])
    vi.spyOn(hierarchyApi, 'groups').mockResolvedValue([])
    vi.spyOn(hierarchyApi, 'lists').mockResolvedValue([list])
    vi.spyOn(hierarchyApi, 'statuses').mockResolvedValue({ inherited: false, statuses: [{ code: 'BACKLOG', name: 'Backlog', category: 'NOT_STARTED', color: '#555555', position: 0 }] })
    vi.mocked(homeApi.tasks).mockResolvedValue([])
    vi.mocked(homeApi.saveTask).mockImplementationOnce(async () => {
      vi.mocked(homeApi.tasks).mockResolvedValue([created])
      return created
    })
    renderHome('/workspace/spaces?workspace='+workspace.id+'&portfolio='+list.id)
    expect(await screen.findByRole('heading', { name: 'PM_Tool' })).toBeVisible()
    const trigger = screen.getByRole('button', { name: 'New task' })
    await user.click(trigger)
    let popup = screen.getByRole('dialog', { name: 'Create a task' })
    expect(popup).toHaveAttribute('open')
    expect(within(popup).getByText('PM_Tool')).toBeVisible()
    expect(within(popup).getByRole('textbox', { name: 'Task name' })).toHaveFocus()
    expect(within(popup).getByRole('combobox', { name: 'Status' })).toHaveValue('BACKLOG')
    await user.click(within(popup).getByRole('button', { name: 'Cancel' }))
    expect(trigger).toHaveFocus()
    expect(homeApi.saveTask).not.toHaveBeenCalled()
    await user.click(trigger)
    popup = screen.getByRole('dialog', { name: 'Create a task' })
    await user.type(within(popup).getByRole('textbox', { name: 'Task name' }), created.title)
    await user.type(within(popup).getByPlaceholderText('Add context or instructions'), created.description)
    await user.click(within(popup).getByRole('button', { name: 'Create task' }))
    await waitFor(() => expect(homeApi.saveTask).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: created.title, description: created.description, work_list: list.id, status: 'BACKLOG' })))
    await waitFor(() => expect(popup).not.toBeInTheDocument())
    expect(await screen.findByText(created.title)).toBeVisible()
  })

  it('keeps projects from the opening workspace when the task destination changes', async () => {
    const user=userEvent.setup()
    const target={...workspace,id:'workspace-2',name:'Delivery workspace'}
    const readonly={...workspace,id:'workspace-read-only',name:'Read only',role:'MEMBER' as const,effective_permissions:{create_tasks:false}}
    vi.mocked(workspaceApi.list).mockResolvedValue([workspace,target,readonly])
    vi.mocked(homeApi.tasksForWorkspace).mockResolvedValue([])
    vi.mocked(homeApi.statusesForWorkspace).mockResolvedValue([])
    const projects=vi.spyOn(projectApi,'taskDestinations').mockImplementation(async w=>w===workspace.id?[{
      id:'project-2',name:'Website Launch',
    } as Project]:[])
    const options=vi.spyOn(projectApi,'options').mockResolvedValue({members:[],grant_candidates:[],lists:[
      {id:'list-2',name:'Delivery backlog',can_create_task:true,statuses:[{code:'BACKLOG',name:'Backlog',category:'NOT_STARTED'}]},
    ]})
    const createLinked=vi.spyOn(projectApi,'createLinkedTask').mockResolvedValue({...task,title:'Review launch'})
    try {
      renderHome()
      await user.click(await screen.findByRole('button',{name:'New Task'}))
      const modal=within(screen.getByRole('dialog',{name:'Create a task'}))
      expect(modal.queryByRole('option',{name:'Read only'})).not.toBeInTheDocument()
      await user.type(modal.getByRole('textbox',{name:'Task name'}),'Review launch')
      await modal.findByRole('option',{name:'Website Launch'})
      await user.selectOptions(modal.getByRole('combobox',{name:'Project'}),'project-2')
      await modal.findByText('Project list: Delivery backlog')
      await user.selectOptions(modal.getByRole('combobox',{name:'Workspace'}),target.id)
      expect(modal.getByRole('combobox',{name:'Project'})).toHaveValue('project-2')
      expect(modal.queryByText('Project list: Delivery backlog')).not.toBeInTheDocument()
      expect(modal.getByText(/does not give anyone extra access/)).toBeVisible()
      expect(modal.getByRole('textbox',{name:'Task name'})).toHaveValue('Review launch')
      await user.click(modal.getByRole('button',{name:'Create task'}))
      await waitFor(()=>expect(createLinked).toHaveBeenCalledWith(workspace.id,'project-2',target.id,
        expect.objectContaining({title:'Review launch',assignee_ids:[],team_id:null}),[]))
      expect(createLinked.mock.calls[0][3]).not.toHaveProperty('work_list')
      expect(projects).not.toHaveBeenCalledWith(target.id)
      expect(localStorage.getItem('active-workspace-id')).toBe(workspace.id)
      expect(homeApi.saveTask).not.toHaveBeenCalled()
    } finally {projects.mockRestore();options.mockRestore();createLinked.mockRestore()}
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
    const lane = screen.getByRole('button', { name: 'New task in Blocked' })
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

  it('shows active workspace members if no team is selected, then only active team members', async () => {
    const user=userEvent.setup()
    const active={id:'ws-active',workspace_id:workspace.id,user_id:'roster-active',email:'active@example.test',full_name:'Active workspace person',role:'MEMBER' as const,state:'ACTIVE' as const,joined_at:''}
    vi.mocked(workspaceApi.members).mockResolvedValue([active,{...active,id:'ws-suspended',user_id:'roster-suspended',full_name:'Suspended person',state:'SUSPENDED'}])
    vi.mocked(workspaceApi.teams).mockResolvedValue([{id:'team-directory',workspace:workspace.id,parent_id:null,parent_name:null,child_team_count:0,name:'Delivery team',description:'',member_count:2,is_member:true,created_by:null,created_at:'',updated_at:''}])
    vi.mocked(workspaceApi.teamMembers).mockResolvedValue([
      {id:'tm-active',user_id:'team-active',email:'team@example.test',full_name:'Active team person',role:'MEMBER',state:'ACTIVE',added_at:''},
      {id:'tm-suspended',user_id:'team-suspended',email:'inactive@example.test',full_name:'Suspended team person',role:'MEMBER',state:'SUSPENDED',added_at:''},
    ])
    renderHome()
    await user.click(await screen.findByRole('button',{name:'New Task'}))
    const modal=within(await screen.findByRole('dialog',{name:'Create a task'}))
    await user.click(modal.getByText(/^Assignees.*None$/))
    const picker=within(modal.getByRole('group',{name:'Task assignees'}))
    expect(await picker.findByRole('checkbox',{name:'Active workspace person'})).toBeVisible()
    expect(picker.queryByRole('checkbox',{name:'Suspended person'})).not.toBeInTheDocument()
    await user.selectOptions(modal.getByLabelText(/^Team/),'team-directory')
    const summary=modal.getByText(/^Assignees.*None$/)
    if(!summary.closest('details')?.open)await user.click(summary)
    expect(await within(modal.getByRole('group',{name:'Task assignees'})).findByRole('checkbox',{name:'Active team person'})).toBeVisible()
    expect(modal.queryByRole('checkbox',{name:'Active workspace person'})).not.toBeInTheDocument()
    expect(modal.queryByRole('checkbox',{name:'Suspended team person'})).not.toBeInTheDocument()
  })

  it('shows task type first and closes the assignee picker with the selected names and manager', async () => {
    const user = userEvent.setup()
    const base = { workspace_id: workspace.id, state: 'ACTIVE' as const, role: 'MEMBER' as const, joined_at: '' }
    vi.mocked(workspaceApi.members).mockResolvedValue([
      { ...base, id: 'member-2', user_id: 'user-2', full_name: 'Teammate', email: 'teammate@example.test', manager_id: 'lead' },
      { ...base, id: 'lead-membership', user_id: 'lead', full_name: 'Direct Reporting Manager', email: 'lead@example.test' },
    ])
    renderHome()
    await user.click(await screen.findByRole('button', { name: 'New Task' }))
    const modal = within(screen.getByRole('dialog', { name: 'Create a task' }))
    const type = modal.getByRole('combobox', { name: 'Task type' })
    const name = modal.getByRole('textbox', { name: 'Task name' })
    expect(type.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(type.closest('.task-create-identity')).toContainElement(name)
    await user.selectOptions(type, 'MILESTONE')
    await user.type(name, 'Release milestone')
    const summary = modal.getByText(/^Assignees.*None$/)
    const picker = summary.closest('details')!
    await user.click(summary)
    await user.click(await within(picker).findByRole('checkbox', { name: 'Teammate' }))
    expect(picker).not.toHaveAttribute('open')
    expect(summary).toHaveTextContent('Teammate')
    expect(modal.getByRole('combobox', { name: 'Accountable person' })).toHaveDisplayValue('Direct Reporting Manager (automatic)')
    await user.click(summary)
    await user.click(name)
    expect(picker).not.toHaveAttribute('open')
    await user.click(modal.getByRole('button', { name: 'Create task' }))
    await waitFor(() => expect(homeApi.saveTask).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Release milestone', task_type: 'MILESTONE', assignee_ids: ['user-2'],
    })))
    expect(vi.mocked(homeApi.saveTask).mock.calls.at(-1)?.[0]).not.toHaveProperty('accountability_source')
  }, 15000)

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
    vi.mocked(homeApi.overviewTaskViewPreference).mockResolvedValue({scope:'WORKSPACE',configuration:{view:'TABLE',calendar_date:'2026-12-10'},configured:true})
    renderHome('/workspace/')
    await waitFor(() => expect(homeApi.overviewAllTasks).toHaveBeenCalled())
    await screen.findByRole('textbox', { name: 'Search all tasks' })
    const panel = await screen.findByRole('region', { name: 'All workspace tasks' })
    expect(await within(panel).findByRole('button', { name: 'Plan launch' })).toBeVisible()
    expect(within(panel).getByRole('button', { name: 'Prepare release' })).toBeVisible()
    await user.click(within(panel).getByRole('button', { name: 'Hide subtasks for Plan launch' }))
    expect(within(panel).queryByRole('button', { name: 'Prepare release' })).not.toBeInTheDocument()
    await user.click(within(panel).getByRole('button', { name: 'Calendar' }))
    expect(await within(panel).findByRole('button', { name: /^Plan launch/ })).toBeVisible()
    await user.click(within(panel).getByRole('button', { name: 'Gantt' }))
    await user.click(within(panel).getByRole('button', { name: 'Fit schedule' }))
    expect(await within(panel).findByRole('button', { name: /^Plan launch/ })).toBeVisible()
    expect(homeApi.overviewAllTasks).toHaveBeenCalledWith(expect.objectContaining({ date_from: expect.any(String), date_to: expect.any(String), limit: 200 }))
  })

  it('uses an Add task footer for each allowed Kanban lane, including empty ones', async () => {
    const user = userEvent.setup()
    const page = await homeApi.overviewAllTasks()
    vi.mocked(homeApi.overviewAllTasks).mockResolvedValue({...page,results:page.results.map(row=>({...row, available_statuses:[
      {code:'TODO',name:'To do',color:'#64748b',category:'NOT_STARTED',position:0},
      {code:'DONE',name:'Done',color:'#15805d',category:'DONE',position:1},
    ]}))})
    renderHome('/workspace/')
    await user.click(await screen.findByRole('button',{name:'Kanban'}))
    const board = within(await screen.findByRole('region',{name:'Kanban board'}))
    expect(board.getByText('1 subtask')).toBeVisible()
    const density = screen.getByRole('button',{name:'Compact cards'})
    expect(density).toHaveAttribute('aria-pressed','true')
    await user.click(density)
    expect(density).toHaveAttribute('aria-pressed','false')
    await user.click(density)
    expect(density).toHaveAttribute('aria-pressed','true')
    const done = within(board.getByRole('region',{name:'Done column'}))
    expect(done.queryByText('Drop tasks here')).not.toBeInTheDocument()
    await user.click(done.getByRole('button',{name:'Add task in Done'}))
    expect(await screen.findByRole('textbox',{name:'Task name'})).toBeVisible()
  })

  it('keeps dependency warnings separate from Kanban status and moves cards by keyboard-accessible controls', async () => {
    const user = userEvent.setup()
    const statuses = [
      {code:'TODO',name:'Assigned',category:'NOT_STARTED' as const,color:'#777777',position:0},
      {code:'IN_PROGRESS',name:'In progress',category:'ACTIVE' as const,color:'#6655dd',position:1},
      {code:'BLOCKED',name:'Blocked',category:'ACTIVE' as const,color:'#b12848',position:2},
    ]
    const waiting = {...task,id:'waiting',title:'Waiting card',assignee_ids:[profile.id],is_blocked:true,due_at:'2010-01-01',workspace_id:workspace.id,workspace_name:workspace.name,available_statuses:statuses}
    const clear = {...task,id:'ready',title:'Ready card',assignee_ids:[profile.id],workspace_id:workspace.id,workspace_name:workspace.name,available_statuses:statuses}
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
    expect(within(within(board).getByRole('region',{name:'Blocked column'})).getByRole('button',{name:'Add task in Blocked'})).toBeVisible()
    await user.click(within(panel).getByRole('checkbox',{name:'Hide empty columns'}))
    expect(within(board).queryByRole('region',{name:'Blocked column'})).not.toBeInTheDocument()
    await user.selectOptions(within(assigned).getByRole('combobox',{name:'Move Ready card'}),'IN_PROGRESS')
    await waitFor(()=>expect(homeApi.updateTaskStatus).toHaveBeenCalledWith('ready','IN_PROGRESS',workspace.id))
    const card=within(assigned).getByRole('button',{name:'Waiting card'}).closest('article')!
    // The metadata area is clickable too, not just the title button.
    await user.click(within(card).getByText('Waiting on dependency'))
    const preview=await screen.findByRole('dialog',{name:'Task preview: Waiting card'})
    expect(homeApi.checkpoints).not.toHaveBeenCalled()
    expect(homeApi.deployments).not.toHaveBeenCalled()
    await user.click(within(preview).getByRole('button',{name:'Close task details'}))
    const dataTransfer={setData:vi.fn(),effectAllowed:'',dropEffect:''}
    fireEvent.dragStart(card,{dataTransfer})
    const blocked=within(board).getByRole('region',{name:'Blocked column'})
    fireEvent.dragOver(blocked,{dataTransfer})
    expect(blocked).toHaveClass('is-drop-target')
    fireEvent.drop(blocked,{dataTransfer})
    fireEvent.dragEnd(card,{dataTransfer})
    fireEvent.click(card,{detail:1})
    await waitFor(()=>expect(homeApi.updateTaskStatus).toHaveBeenCalledWith('waiting','BLOCKED',workspace.id))
    expect(screen.queryByRole('dialog',{name:'Task preview: Waiting card'})).not.toBeInTheDocument()

    expect(screen.getAllByRole('button',{name:/^Workspace selector:/})).toHaveLength(1)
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
    await user.click(within(board).getByRole('button',{name:'Add task in In progress'}))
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

  it('isolates Overview results when switching workspaces and creates only in the selected workspace', async () => {
    const user = userEvent.setup()
    const other = { ...workspace, id:'workspace-2', name:'Second workspace', slug:'second' }
    vi.mocked(workspaceApi.list).mockResolvedValue([workspace,other])
    vi.mocked(homeApi.overviewAllTasks).mockImplementation(async params=>{
      const active=params?.workspace===other.id?other:workspace
      const task={id:active.id+'-task',workspace_id:active.id,title:active===other?'Task in second workspace':'Task in first workspace',description:'',status:'TODO',priority:'NORMAL' as const,due_at:null,parent:null,assignee_ids:[],subtasks:[]}
      return {counts:{open_tasks:1,overdue_tasks:0,completed_tasks:0,unread_inbox:0},recent_tasks:[task],upcoming_meetings:[],task_statuses:[],workspaces:[{id:active.id,name:active.name,role:active.role,time_zone:'UTC'}],count:1,task_count:1,limit:200,offset:0,next_offset:null,results:[task]}
    })
    renderHome('/workspace/')
    expect(await screen.findByRole('button',{name:'Task in first workspace'})).toBeVisible()
    expect(screen.queryByRole('combobox',{name:'Filter by workspace'})).not.toBeInTheDocument()
    await user.click(document.querySelector<HTMLButtonElement>('.workspace-switcher-trigger')!)
    await user.click(within(screen.getByRole('region',{name:'Available workspaces'})).getByRole('button',{name:other.name}))
    expect(await screen.findByRole('button',{name:'Task in second workspace'})).toBeVisible()
    expect(screen.queryByRole('button',{name:'Task in first workspace'})).not.toBeInTheDocument()
    expect(homeApi.overviewAllTasks).toHaveBeenCalledWith(expect.objectContaining({workspace:other.id}))
    const panel = screen.getByRole('region', { name: 'All workspace tasks' })
    await user.click(within(panel).getByRole('button',{name:'New task'}))
    const popup=screen.getByRole('dialog',{name:'Create a task'})
    expect(within(popup).getByText(other.name)).toBeVisible()
    await user.type(within(popup).getByRole('textbox',{name:'Task name'}),'Prepare second workspace launch')
    await user.click(within(popup).getByRole('button',{name:'Create task'}))
    await waitFor(()=>expect(homeApi.saveTask).toHaveBeenCalledWith(expect.objectContaining({title:'Prepare second workspace launch'})))
    expect(localStorage.getItem('active-workspace-id')).toBe(other.id)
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
    await user.click(await screen.findByRole('button', { name: 'Create task' }))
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

  it('previews work hours and sends only business-day schedule inputs', async () => {
    const user=userEvent.setup()
    renderHome()
    await user.click(await screen.findByRole('button', { name:'New Task' }))
    const modal=within(screen.getByRole('dialog', { name:'Create a task' }))
    await user.selectOptions(modal.getByRole('combobox', { name:'Schedule' }), 'business')
    fireEvent.change(modal.getByLabelText('Planned start date'), {target:{value:'2026-12-02'}})
    fireEvent.change(modal.getByRole('spinbutton', {name:'Business days'}), {target:{value:'4'}})
    expect(modal.getByText('Planned work: 32 hours')).toBeVisible()
    expect(modal.getByText(/Days off: Sat, Sun/)).toBeVisible()
    await user.type(modal.getByRole('textbox', {name:'Task name'}), 'Business schedule task')
    await user.click(modal.getByRole('button', {name:'Create task'}))
    await waitFor(() => expect(homeApi.saveTask).toHaveBeenCalledWith(expect.objectContaining({
      title:'Business schedule task', scheduled_work_days:4, planned_start_date:'2026-12-02',
    })))
    expect(vi.mocked(homeApi.saveTask).mock.calls.at(-1)?.[0]).not.toHaveProperty('due_at')
  }, 15000)

  it('sets an 8-hour-per-day estimate from the due date and saves it in minutes', async () => {
    const user = userEvent.setup()
    renderHome()
    await user.click(await screen.findByRole('button', { name: 'New Task' }))
    const modal=within(screen.getByRole('dialog', { name: 'Create a task' }))
    const today=new Date()
    const dateKey=(day:Date)=>`${day.getFullYear()}-${String(day.getMonth()+1).padStart(2,'0')}-${String(day.getDate()).padStart(2,'0')}`
    const next=new Date(today)
    next.setDate(today.getDate()+1)
    const due=modal.getByLabelText('Due date')
    const estimate=modal.getByRole('spinbutton', { name: 'Estimate (hours)' })
    fireEvent.input(due, { target: { value: dateKey(today) } })
    expect(estimate).toHaveValue(8)
    fireEvent.input(due, { target: { value: dateKey(next) } })
    expect(estimate).toHaveValue(16)
    fireEvent.change(estimate, { target: { value: '2.5' } })
    fireEvent.input(due, { target: { value: dateKey(today) } })
    expect(estimate).toHaveValue(2.5)
    fireEvent.change(estimate, { target: { value: '' } })
    fireEvent.blur(estimate)
    expect(estimate).toHaveValue(8)
    await user.type(modal.getByRole('textbox', { name: 'Task name' }), 'Estimate test')
    await user.click(modal.getByRole('button', { name: 'Create task' }))
    await waitFor(()=>expect(homeApi.saveTask).toHaveBeenCalledWith(expect.objectContaining({ time_estimate_minutes:480 })))
  }, 15000)

  it('saves task type, estimate, tags, checklist, and dependency selections', async () => {
    const user = userEvent.setup()
    renderHome()
    await user.click(await screen.findByRole('button', { name: 'New Task' }))
    fireEvent.change(await screen.findByRole('textbox', { name: 'Task name' }), { target: { value: 'Release checkpoint' } })
    const more = screen.getByText('More options')
    const dependencies = screen.getByText(/^Dependencies.*None$/)
    expect(dependencies.compareDocumentPosition(more) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(more.closest('details')).not.toHaveAttribute('open')
    await user.click(dependencies)
    await user.click(within(screen.getByRole('group', { name: 'Tasks this depends on' })).getByRole('checkbox', { name: 'Plan launch' }))
    expect(dependencies).toHaveTextContent('1')
    await user.click(more)
    await user.selectOptions(screen.getAllByRole('combobox', { name: 'Task type' }).at(-1)!, 'MILESTONE')
    await user.type(screen.getByRole('spinbutton', { name: 'Estimate (hours)' }), '1.5')
    await user.type(screen.getByRole('textbox', { name: 'Tags' }), 'launch, review')
    fireEvent.change(screen.getByRole('textbox', { name: 'Checklist items' }), { target: { value: 'Review build\nNotify team' } })
    await user.click(screen.getByRole('button', { name: /^Create task$/i }))
    await waitFor(() => expect(homeApi.saveTask).toHaveBeenCalledWith(expect.objectContaining({
      task_type: 'MILESTONE', time_estimate_minutes: 90, tags: ['launch', 'review'],
      checklist: [{ text: 'Review build', done: false }, { text: 'Notify team', done: false }], dependency_ids: ['task-1'],
    })))
  })

  it('switches from the grouped table to Gantt without loading Overview data', async () => {
    const user = userEvent.setup()
    vi.mocked(homeApi.tasks).mockResolvedValue([{ ...task, status:'ASSIGNED', due_at:'2026-12-18T00:00:00.000Z', assignee_ids:['user-2'] }])
    renderHome('/workspace/my-tasks?view=all')
    await user.click(await screen.findByRole('button',{name:/^Table$/}))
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


  it('defaults Gantt Days to seven and loads the selected inclusive custom range', async () => {
    const user = userEvent.setup()
    vi.mocked(homeApi.overviewTaskViewPreference).mockResolvedValue({scope:'WORKSPACE',configuration:{view:'GANTT',gantt_scale:'DAY',calendar_date:'2026-12-09'},configured:true})
    renderHome('/workspace/')
    const timeline = within(await screen.findByRole('region',{name:'Scrollable Gantt timeline'}))
    const dates=()=>timeline.getAllByRole('time').map(tick=>tick.getAttribute('datetime'))
    await waitFor(()=>expect(dates()).toEqual(['2026-12-09','2026-12-10','2026-12-11','2026-12-12','2026-12-13','2026-12-14','2026-12-15']))
    await user.click(screen.getByRole('button',{name:'Next Gantt period'}))
    expect(dates()[0]).toBe('2026-12-16')
    const pick=screen.getByRole('button',{name:'Custom range'})
    await user.click(pick)
    let form=within(screen.getByRole('form',{name:'Custom Gantt date range'}))
    fireEvent.change(form.getByLabelText('From'),{target:{value:'2026-12-04'}})
    fireEvent.change(form.getByLabelText('To'),{target:{value:'2026-12-03'}})
    await user.click(form.getByRole('button',{name:'Apply range'}))
    expect(form.getByRole('alert')).toHaveTextContent('End date must be on or after the start date.')
    fireEvent.change(form.getByLabelText('To'),{target:{value:'2026-12-06'}})
    await user.click(form.getByRole('button',{name:'Apply range'}))
    expect(dates()).toEqual(['2026-12-04','2026-12-05','2026-12-06'])
    await waitFor(()=>expect(homeApi.overviewAllTasks).toHaveBeenCalledWith(expect.objectContaining({date_from:'2026-12-04',date_to:'2026-12-06'})))
    await user.click(pick)
    form=within(screen.getByRole('form',{name:'Custom Gantt date range'}))
    await user.click(form.getByRole('button',{name:'Reset to 7 days'}))
    expect(dates()).toHaveLength(7)
  })

  it('fits Gantt dates, distinguishes milestones and blocked work, and preserves task access', async () => {
    const first = { ...task, title:'Prepare release', status:'IN_PROGRESS', workspace_time_zone:'UTC', planned_start_date:'2026-12-09', due_at:'2026-12-12', assignee_ids:[profile.id], progress_percent:45 }
    const milestone = { ...task, id:'milestone', title:'Release day', task_type:'MILESTONE' as const, workspace_time_zone:'UTC', planned_start_date:'2026-12-10', due_at:'2026-12-13', is_blocked:true, assignee_ids:[profile.id],
      dependency_edges:[{ id:'edge', predecessor_id:first.id, relation_type:'FS' as const, release_condition:'COMPLETE' as const, position:0, buffer_override_minutes:null }] }
    vi.mocked(homeApi.tasks).mockResolvedValue([first,milestone,{...task,id:'unscheduled',title:'Undated work',assignee_ids:[profile.id]}])
    const user = userEvent.setup()
    renderHome('/workspace/my-tasks?view=all')
    await user.click(await screen.findByRole('button',{name:'Gantt'}))
    await user.click(screen.getByRole('button',{name:'Fit schedule'}))
    const chart = within(screen.getByRole('region',{name:'Scrollable Gantt timeline'}))
    expect(screen.getByLabelText('Gantt scale')).toHaveValue('DAY')
    expect(chart.getAllByRole('time').map(tick=>tick.getAttribute('datetime'))).toEqual(['2026-12-09','2026-12-10','2026-12-11','2026-12-12','2026-12-13','2026-12-14'])
    expect(chart.getByRole('button',{name:'Open timeline for Prepare release'})).toHaveAttribute('data-kind','active')
    expect(chart.getByRole('button',{name:'Open timeline for Prepare release'})).toHaveStyle('--task-progress:45%')
    expect(chart.getByRole('button',{name:'Open timeline for Release day'})).toHaveClass('work-gantt-mark')
    expect(chart.getByRole('button',{name:'Open timeline for Release day'})).toHaveAttribute('data-kind','blocked')
    const links=screen.getByRole('button',{name:'Dependencies'})
    expect(links).toHaveAttribute('aria-pressed','true')
    await user.click(links)
    expect(links).toHaveAttribute('aria-pressed','false')
    await user.click(screen.getByText('Unscheduled',{selector:'summary span'}))
    expect(screen.getByRole('button',{name:'Undated work'})).toBeVisible()
    await user.click(chart.getByRole('button',{name:'Prepare release'}))
    expect(await screen.findByRole('dialog')).toBeVisible()
    expect(homeApi.overviewAllTasks).not.toHaveBeenCalled()
  })

  it('groups secondary task controls and opens My Tasks details in a centered dialog', async () => {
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
    const popup = screen.getByRole('dialog', { name: 'Task preview: Plan launch' })
    expect(popup).toHaveClass('task-workspace-popup')
    expect(popup).toHaveAttribute('open')
    expect(popup).toContainElement(detail)
    expect(within(popup).queryByRole('button', { name: 'Expand task details' })).not.toBeInTheDocument()
    await user.click(close)
    expect(taskButton).toHaveFocus()
  })


  it('opens the full subtask form with the parent due date and priority and keeps the parent open', async () => {
    const user=userEvent.setup()
    const parent={...task, priority:'HIGH' as const, due_at:'2026-12-18T10:00:00Z'}
    vi.mocked(homeApi.tasks).mockResolvedValue([parent])
    vi.mocked(homeApi.addSubtask).mockResolvedValue({...task,id:'child-id',title:'Draft the API contract',parent:task.id})
    renderHome()
    await user.click(await screen.findByRole('button',{name:'Plan launch'}))
    const actions = await screen.findByLabelText('Subtask actions for Plan launch')
    expect(actions.closest('details')).not.toHaveAttribute('open')
    await user.click(actions)
    await user.keyboard('{Escape}')
    expect(actions.closest('details')).not.toHaveAttribute('open')
    await user.click(actions)
    await user.click(within(actions.closest('details')!).getByRole('button',{name:'Add subtask'}))
    expect(actions.closest('details')).not.toHaveAttribute('open')
    const modal=within(screen.getByRole('dialog',{name:'Create a subtask'}))
    expect(modal.getByText('Plan launch')).toBeVisible()
    expect(modal.getByRole('combobox',{name:'Priority'})).toHaveValue('HIGH')
    expect(modal.getByLabelText('Due date')).toHaveValue('2026-12-18')
    expect(modal.getByRole('spinbutton',{name:'Estimate (hours)'})).toHaveValue(null)
    await user.type(modal.getByRole('textbox',{name:'Task name'}),'Draft the API contract')
    await user.click(modal.getByRole('button',{name:'Create subtask'}))
    await waitFor(()=>expect(homeApi.addSubtask).toHaveBeenCalledWith(task.id,expect.objectContaining({
      title:'Draft the API contract',parent:task.id,priority:'HIGH',due_at:parent.due_at,time_estimate_minutes:null,
    }),workspace.id))
    expect(await screen.findByRole('button',{name:'Draft the API contract'})).toBeVisible()
    const nestedActions = await screen.findByLabelText('Subtask actions for Draft the API contract')
    await user.click(nestedActions)
    const nestedMenu = within(nestedActions.closest('details')!)
    expect(nestedMenu.getByRole('button',{name:'Open subtask'})).toBeVisible()
    await user.click(nestedMenu.getByRole('button',{name:'Add subtask'}))
    expect(within(screen.getByRole('dialog',{name:'Create a subtask'})).getByText('Draft the API contract')).toBeVisible()
    await user.click(screen.getByRole('button',{name:'Close new task'}))
    expect(screen.queryByRole('dialog',{name:'Create a subtask'})).not.toBeInTheDocument()
  }, 15000)

  it('opens the selected task, subtask, or nested subtask conversation from Comment', async () => {
    const user = userEvent.setup()
    const nested = { ...task, id: 'nested', title: 'Nested review', parent: 'child' }
    const child = { ...task, id: 'child', title: 'Review setup', parent: task.id, subtasks: [nested] }
    vi.mocked(homeApi.tasks).mockResolvedValue([{ ...task, subtasks: [child] }])
    const message: ChatMessage = {
      id: 'nested-message', author: profile.id, author_name: profile.full_name, body: 'Nested review notes',
      parent: null, created_at: new Date().toISOString(), reply_count: 0, mentioned_user_ids: [],
      edited_at: null, deleted_at: null, attachments: [], reactions: [],
    }
    vi.mocked(chatApi.sendTaskMessage).mockResolvedValue(message)
    renderHome()
    await user.click(await screen.findByRole('button', { name: task.title }))

    async function commentOn(title: string) {
      const actions = await screen.findByLabelText('Subtask actions for ' + title)
      const details = actions.closest('details')!
      await user.click(actions)
      await user.click(within(details).getByRole('button', { name: 'Comment' }))
      expect(details).not.toHaveAttribute('open')
      const conversation = await screen.findByRole('region', { name: title + ' conversation' })
      const composer = within(conversation).getByRole('textbox', { name: 'Write a message' })
      expect(composer).toHaveFocus()
      return { conversation, composer }
    }

    const parent = await commentOn(task.title)
    await user.type(parent.composer, 'Unsent parent draft')
    expect((await commentOn(task.title)).composer).toHaveValue('Unsent parent draft')

    const grandchild = await commentOn(nested.title)
    expect(grandchild.composer).toHaveValue('')
    await waitFor(() => expect(chatApi.taskMessages).toHaveBeenCalledWith(nested.id))
    expect(chatApi.sendTaskMessage).not.toHaveBeenCalled()
    await user.type(grandchild.composer, message.body)
    await user.click(within(grandchild.conversation).getByRole('button', { name: 'Send' }))
    expect(await within(grandchild.conversation).findByText(message.body)).toBeVisible()
    expect(chatApi.sendTaskMessage).toHaveBeenCalledWith(nested.id, expect.objectContaining({ body: message.body }))

    await user.click(screen.getByRole('button', { name: 'Close task details' }))
    await user.click(await screen.findByRole('button', { name: task.title }))
    await commentOn(child.title)
    await waitFor(() => expect(chatApi.taskMessages).toHaveBeenCalledWith(child.id))
  }, 15000)

  it('fills the accountable person from the assignee’s reporting manager before saving', async () => {
    const user = userEvent.setup()
    const base = { workspace_id: workspace.id, state: 'ACTIVE' as const, role: 'MEMBER' as const, joined_at: '' }
    vi.mocked(workspaceApi.members).mockResolvedValue([
      { ...base, id: 'member-2', user_id: 'user-2', full_name: 'Teammate', email: 'teammate@example.test', manager_id: 'lead' },
      { ...base, id: 'lead-membership', user_id: 'lead', full_name: 'Direct Reporting Manager', email: 'lead@example.test' },
    ])
    renderHome()
    await user.click(await screen.findByRole('button', { name: 'Plan launch' }))
    await user.click(await screen.findByRole('button', { name: /^edit$/i }))
    await user.click(screen.getByText('Select a team and members'))
    await user.click(await screen.findByRole('checkbox', { name: 'Teammate' }))
    const account = screen.getByRole('combobox', { name: 'Accountable person' })
    expect(account).toHaveDisplayValue('Direct Reporting Manager (automatic)')
    expect(account).toHaveAccessibleDescription(/reporting hierarchy: Direct Reporting Manager/)
    expect(homeApi.updateTask).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(homeApi.updateTask).toHaveBeenCalledWith(expect.objectContaining({
      assignee_ids: ['user-2'], accountable_person_id: 'lead', accountability_source: 'MANAGER',
    })))
  })

  it('opens the task workspace and saves its fields', async () => {
    const user = userEvent.setup()
    renderHome()
    await user.click(await screen.findByRole('button', { name: 'Plan launch' }))
    const subtasks = screen.getByRole('heading', { name: /^Subtasks$/ })
    const brd = screen.getByRole('region', { name: 'Business Requirements Document (BRD)' })
    expect(subtasks.compareDocumentPosition(brd) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(document.querySelector('.task-read-comments')!.compareDocumentPosition(brd) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(document.querySelector('.task-read-comments')).toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: /^edit$/i }))
    expect(document.querySelector('.task-comments-panel, .task-read-comments')).not.toBeInTheDocument()
    const deployment = screen.getByRole('heading', { name: 'Deployment history' })
    const assignment = screen.getByRole('heading', { name: 'Assignment history' })
    const schedule = screen.getByRole('heading', { name: 'Schedule history' })
    const saveButton = screen.getByRole('button', { name: 'Save changes' })
    expect(deployment.compareDocumentPosition(assignment) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(assignment.compareDocumentPosition(schedule) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(schedule.compareDocumentPosition(saveButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const title = await screen.findByRole('textbox', { name: 'Task title' })
    await user.clear(title)
    await user.type(title, 'Launch plan')
    const basics = screen.getByRole('group', { name: 'Task basics' })
    expect(within(basics).getByRole('spinbutton', { name: 'Task estimate in hours' })).toBeVisible()
    expect(within(basics).getByRole('button', { name: 'Status for Launch plan' })).toBeDisabled()
    expect(within(basics).queryByLabelText('Timer note')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Task description')).toBeVisible()
    const planning = screen.getByText('Planning & review').closest('details')
    expect(planning).not.toHaveAttribute('open')
    await user.selectOptions(screen.getAllByRole('combobox', { name: 'Task type' }).at(-1)!, 'MILESTONE')
    fireEvent.change(screen.getAllByRole('combobox', { name: 'Task priority' }).at(-1)!, { target: { value: 'HIGH' } })
    fireEvent.change(screen.getByRole('textbox', { name: 'Task tags' }), { target: { value: 'launch, review' } })
    const assigneeTrigger = screen.getByText('Select a team and members')
    const picker = assigneeTrigger.closest('details')!
    await user.click(assigneeTrigger)
    await user.click(within(picker).getByRole('checkbox', { name: 'Teammate' }))
    expect(picker).not.toHaveAttribute('open')
    expect(assigneeTrigger).toHaveFocus()
    expect(assigneeTrigger).toHaveTextContent('Teammate')
    expect(homeApi.updateTask).not.toHaveBeenCalled()
    await user.click(assigneeTrigger)
    expect(within(picker).getByRole('checkbox', { name: 'Teammate' })).toBeChecked()
    await user.click(title)
    expect(picker).not.toHaveAttribute('open')
    expect(title).toHaveFocus()
    await user.click(assigneeTrigger)
    await user.keyboard('{Escape}')
    expect(picker).not.toHaveAttribute('open')
    expect(title).toBeInTheDocument()
    await user.click(within(basics).getByRole('button', { name: 'Status for Launch plan' }))
    await user.click(within(basics).getByRole('button', { name: /^In progress$/i }))
    expect(homeApi.updateTaskStatus).not.toHaveBeenCalled()
    await user.selectOptions(screen.getByRole('combobox', { name: 'Accountable person' }), 'user-2')
    await user.click(screen.getByText('Planning & review'))
    await user.click(screen.getByText('Add reviewers'))
    await user.click(await screen.findByLabelText('Reviewer Teammate'))
    await user.selectOptions(screen.getAllByRole('combobox', { name: 'Review policy' }).at(-1)!, 'ALL')
    fireEvent.change(screen.getByLabelText('Dependency buffer in minutes'), { target: { value: '120' } })
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(homeApi.updateTask).toHaveBeenCalledWith(expect.objectContaining({ id: task.id, title: 'Launch plan', task_type: 'MILESTONE', status: 'IN_PROGRESS', priority: 'HIGH', tags: ['launch', 'review'], assignee_ids: ['user-2'], accountable_person_id: 'user-2', reviewer_ids: ['user-2'], review_policy: 'ALL', dependency_buffer_minutes: 120 })))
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
    vi.mocked(homeApi.tasks).mockResolvedValue([{ ...task, status: 'ASSIGNED', assignee_ids: [profile.id] }, { ...task, id: 'task-blocked', title: 'Waiting on handoff', status: 'BLOCKED' }])
    renderHome()
    await user.click(await screen.findByRole('button', { name: 'Kanban' }))
    const lane = await screen.findByRole('region', { name: 'Assigned column' })
    expect(within(lane).getByRole('button', { name: 'Plan launch' })).toBeVisible()
    const blockedLane = screen.getByRole('region', { name: 'Blocked column' })
    expect(within(blockedLane).getByRole('button', { name: 'Waiting on handoff' })).toBeVisible()
    expect(within(lane).queryByRole('button', { name: 'Waiting on handoff' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Calendar' }))
    expect(await screen.findByText(/^Unscheduled$/i)).toBeInTheDocument()
  })

  it('moves a task to another Board status column by drag and drop', async () => {
    const user = userEvent.setup()
    vi.mocked(homeApi.tasks).mockResolvedValue([
      { ...task, assignee_ids: [profile.id] },
      { ...task, id: 'task-2', title: 'In progress task', status: 'IN_PROGRESS' },
    ])
    const rendered = renderHome()
    await waitFor(() => expect(rendered.client.getQueryState(['home-tasks', workspace.id])?.status).toBe('success'))
    await user.click(screen.getByRole('button', { name: 'Kanban' }))
    const card = screen.getByRole('button', { name: 'Plan launch' }).closest('article')
    const target = screen.getByRole('region', { name: 'In Progress column' })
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
    await waitFor(() => expect(homeApi.updateTaskStatus).toHaveBeenCalledWith(task.id, 'IN_PROGRESS', workspace.id))
  }, 15000)

  it('uses the active drag ref when the drop event omits DataTransfer', async () => {
    const user = userEvent.setup()
    vi.mocked(homeApi.tasks).mockResolvedValue([{ ...task, assignee_ids: [profile.id] }])
    renderHome()
    await user.click(await screen.findByRole('button', { name: 'Kanban' }))
    const card = (await screen.findByRole('button', { name: 'Plan launch' })).closest('article')
    const target = screen.getByRole('region', { name: 'In Progress column' })
    fireEvent.dragStart(card!, { dataTransfer: { setData: vi.fn(), effectAllowed: '' } })
    fireEvent.dragOver(target!, { preventDefault: vi.fn() })
    fireEvent.drop(target!, { preventDefault: vi.fn() })
    await waitFor(() => expect(homeApi.updateTaskStatus).toHaveBeenCalledWith(task.id, 'IN_PROGRESS', workspace.id))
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
    expect(rendered.container.querySelectorAll('.overview-calendar-grid .overview-calendar-event').length).toBe(1)
    await user.click(screen.getByRole('button', { name: 'Next month' }))
    const next = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
    expect(screen.getByRole('heading', { name: next })).toBeInTheDocument()
    expect(rendered.container.querySelectorAll('.overview-calendar-grid .overview-calendar-event').length).toBe(0)
  })

  it('shows scheduled nested tasks and opens task details with its completion date', async () => {
    const user = userEvent.setup()
    const due = new Date(new Date().getFullYear(), new Date().getMonth(), 12, 12).toISOString()
    const completedAt = new Date(new Date().getFullYear(), new Date().getMonth(), 11, 12).toISOString()
    vi.mocked(homeApi.tasks).mockResolvedValue([{ ...task, due_at: due, completed_at: completedAt, subtasks: [{ ...task, id: 'child-1', title: 'Prepare checklist', parent: task.id, due_at: due, subtasks: [] }] }])
    const rendered = renderHome()
    await waitFor(() => expect(rendered.client.getQueryState(['home-tasks', workspace.id])?.status).toBe('success'))
    await user.click(screen.getByRole('button', { name: 'Calendar' }))
    const parentCard = await screen.findByRole('button', { name: /Plan launch, completed/i })
    expect(screen.getByRole('button', { name: /Subtask: Prepare checklist/ })).toBeInTheDocument()
    await user.click(parentCard)
    expect(await screen.findByText('Completed', { selector: 'span' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Subtasks' })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /Prepare checklist/ }).length).toBeGreaterThan(0)
  })

  it('uses the home List status choices when updating a task', async () => {
    const user = userEvent.setup()
    vi.mocked(homeApi.tasks).mockResolvedValue([{ ...task, assignee_ids: [profile.id], work_list: 'list-1', status: 'READY', available_statuses: [
      { code: 'READY', name: 'Ready', category: 'NOT_STARTED', color: '#777777', position: 0 },
      { code: 'SHIPPED', name: 'Shipped', category: 'DONE', color: '#22AA66', position: 1 },
    ] }])
    renderHome()
    await user.click(await screen.findByRole('button', { name: /^Table$/ }))
    const status = await screen.findByRole('button', { name: 'Status for Plan launch' })
    await user.click(status)
    expect(screen.getByRole('button', { name: 'Shipped' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'In progress' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Shipped' }))
    await waitFor(() => expect(homeApi.updateTaskStatus).toHaveBeenCalledWith(task.id, 'SHIPPED', workspace.id))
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

  it.each([{name:'All spaces', rail:false, edit:false, destination:'Open Delivery space'}, {name:'All tasks', rail:false, edit:true, destination:'My Tasks'}, {name:'Home', rail:true, edit:true, destination:'All workspace tasks'}])(
    'closes portfolio task details when navigating to $name from the sidebar', async ({name,rail,edit,destination})=>{
      const user=userEvent.setup()
      const space={id:'nav-space',name:'Delivery',position:0}
      const list={id:'nav-list',name:'PM_Tool',space:space.id,folder:null,position:0}
      vi.spyOn(hierarchyApi,'spaces').mockResolvedValue([space])
      vi.spyOn(hierarchyApi,'folders').mockResolvedValue([])
      vi.spyOn(hierarchyApi,'groups').mockResolvedValue([])
      vi.spyOn(hierarchyApi,'lists').mockResolvedValue([list])
      vi.spyOn(hierarchyApi,'statuses').mockResolvedValue({inherited:true,statuses:[]})
      vi.mocked(homeApi.tasks).mockResolvedValue([{...task,work_list:list.id,list_ids:[list.id]}])
      renderHome('/workspace/spaces?workspace='+workspace.id+'&portfolio='+list.id)
      await user.click(await screen.findByRole('button',{name:task.title}))
      expect(await screen.findByRole('button',{name:'Close task details'})).toBeVisible()
      if(edit){
        await user.click(screen.getByRole('button',{name:/^Edit$/}))
        fireEvent.change(screen.getByRole('textbox',{name:'Task title'}),{target:{value:'Unsaved draft'}})
      }
      const sidebar=rail?document.querySelector<HTMLElement>('.app-rail')!:screen.getByRole('navigation',{name:'Spaces navigation'})
      await user.click(within(sidebar).getByRole(rail?'button':'link',{name}))
      if(name==='All spaces')expect(await screen.findByRole('button',{name:destination})).toBeVisible()
      else if(name==='Home')expect(await screen.findByRole('region',{name:destination})).toBeVisible()
      else expect(await screen.findByRole('heading',{name:destination})).toBeVisible()
      expect(screen.queryByRole('button',{name:'Close task details'})).not.toBeInTheDocument()
      expect(homeApi.updateTask).not.toHaveBeenCalled()
  },15000)

  it('keeps the Spaces task editor aligned when the sidebar is toggled', async () => {
    const user = userEvent.setup()
    const space={id:'layout-space',name:'Delivery',position:0}
    const list={id:'layout-list',name:'PM_Tool',space:space.id,folder:null,position:0}
    vi.spyOn(hierarchyApi,'spaces').mockResolvedValue([space])
    vi.spyOn(hierarchyApi,'folders').mockResolvedValue([])
    vi.spyOn(hierarchyApi,'groups').mockResolvedValue([])
    vi.spyOn(hierarchyApi,'lists').mockResolvedValue([list])
    vi.spyOn(hierarchyApi,'statuses').mockResolvedValue({inherited:true,statuses:[]})
    vi.mocked(homeApi.tasks).mockResolvedValue([{...task,work_list:list.id,list_ids:[list.id]}])
    renderHome('/workspace/spaces?workspace='+workspace.id+'&portfolio='+list.id)
    await user.click(await screen.findByRole('button', { name: 'Plan launch' }))
    await user.click(screen.getByRole('button', { name: /^Edit$/i }))
    const title = screen.getByRole('textbox', { name: 'Task title' })
    await user.clear(title)
    await user.type(title, 'Unsaved draft')
    const panel = title.closest('.task-workspace-backdrop')
    expect(panel).toHaveClass('task-shell-nav-open')
    await user.click(screen.getByRole('button', { name: 'Collapse Home sidebar' }))
    expect(panel).toHaveClass('task-shell-nav-collapsed')
    await user.click(screen.getByRole('button', { name: 'Expand Home sidebar' }))
    expect(panel).toHaveClass('task-shell-nav-open')
    expect(title).toHaveValue('Unsaved draft')
  }, 15000)

  it('opens the compact workspace drawer from the keyboard and closes with Escape or the backdrop', async () => {
    const user = userEvent.setup()
    renderHome('/workspace/')
    const rail = document.querySelector<HTMLElement>('.app-rail')!
    const menu = within(rail).getByRole('button', { name: 'Open workspace navigation' })
    const sidebar = document.getElementById('workspace-side-navigation')!
    expect(menu).toHaveAttribute('aria-controls', sidebar.id)
    menu.focus()
    await user.keyboard('{Enter}')
    expect(menu).toHaveAttribute('aria-expanded', 'true')
    within(sidebar).getByRole('button', { name: 'Collapse Home sidebar' }).focus()
    await user.keyboard('{Escape}')
    expect(menu).toHaveAttribute('aria-expanded', 'false')
    expect(menu).toHaveFocus()
    await user.click(menu)
    await user.click(document.querySelector<HTMLButtonElement>('.mobile-nav-backdrop')!)
    expect(menu).toHaveAttribute('aria-expanded', 'false')
  })

  it('reopens the collapsed sidebar from the left navigation rail', async () => {
    const user = userEvent.setup()
    renderHome('/workspace/')
    const app = document.querySelector('.workboard-app')
    await user.click(screen.getByRole('button', { name: 'Collapse Home sidebar' }))
    expect(app).toHaveClass('rail-collapsed')
    const rail = document.querySelector<HTMLElement>('.app-rail')!
    const reopen = within(rail).getByRole('button', { name: 'Expand Home sidebar' })
    expect(reopen).toHaveAttribute('aria-expanded', 'false')
    await user.click(reopen)
    expect(app).not.toHaveClass('rail-collapsed')
    await user.click(screen.getByRole('button', { name: 'Collapse Home sidebar' }))
    await user.click(within(rail).getByRole('button', { name: 'Home' }))
    expect(app).not.toHaveClass('rail-collapsed')
  })

  it('creates a workspace and switches the active workspace', async () => {
    const user = userEvent.setup()
    renderHome('/workspace/')
    const sidebar = document.querySelector<HTMLElement>('.home-nav')!
    expect(within(sidebar).queryByRole('button', { name: 'Add workspace' })).not.toBeInTheDocument()
    expect(within(sidebar).queryByRole('button', { name: 'Quick create task' })).not.toBeInTheDocument()
    expect(within(sidebar).getByRole('button', { name: 'Collapse Home sidebar' })).toBeVisible()
    await user.click(await screen.findByRole('button', { name: 'Account menu' }))
    await user.click(within(screen.getByRole('region', { name: 'Account options' })).getByRole('button', { name: 'Create workspace' }))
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
