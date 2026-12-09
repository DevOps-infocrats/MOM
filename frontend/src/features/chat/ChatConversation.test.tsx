import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import ChatConversation from './ChatConversation'
import { homeApi, type Task } from '../home/homeService'
import { chatApi, type ChatMessage } from './chatService'

vi.mock('./chatService', () => ({ chatApi: {
  taskMessages: vi.fn(), markTaskRead: vi.fn(), sendTaskMessage: vi.fn(), updateTaskMessage: vi.fn(),
  deleteTaskMessage: vi.fn(), reactTaskMessage: vi.fn(), roomMessages: vi.fn(), markRoomRead: vi.fn(),
  sendRoomMessage: vi.fn(), updateRoomMessage: vi.fn(), deleteRoomMessage: vi.fn(), reactRoomMessage: vi.fn(),
  taskMentionCandidates: vi.fn(), roomMentionCandidates: vi.fn(),
  socketTicket: vi.fn(), download: vi.fn(),
} }))
vi.mock('../home/homeService', () => ({ homeApi: { tasksForWorkspace: vi.fn() } }))
vi.mock('./useChatSocket', () => ({ useChatSocket: () => ({ connected: false, send: vi.fn() }) }))

const created: ChatMessage = {
  id: 'comment-1', task: 'task-1', author: 'user-1', author_name: 'Portal Member', body: 'I finished the review.',
  parent: null, reply_count: 0, edited_at: null, deleted_at: null, mentioned_user_ids: [], attachments: [], reactions: [], created_at: '2026-12-04T10:00:00Z',
}

describe('Task conversation', () => {
  beforeEach(() => {
    vi.mocked(chatApi.taskMessages).mockResolvedValue({ results: [], has_more: false })
    vi.mocked(chatApi.taskMentionCandidates).mockResolvedValue([{ user_id: 'user-2', full_name: 'Asha Nair', email: 'asha@example.test' }])
    vi.mocked(chatApi.markTaskRead).mockResolvedValue({} as never)
    vi.mocked(chatApi.sendTaskMessage).mockResolvedValue(created)
  })

  it('expires delete and edit controls from the original send time without refreshing', async () => {
    const sentAt = Date.now()
    vi.mocked(chatApi.taskMessages).mockResolvedValue({ results: [
      { ...created, created_at: new Date(sentAt).toISOString() },
      { ...created, id: 'other', author: 'user-2', body: 'Another author', created_at: new Date(sentAt).toISOString() },
    ], has_more: false })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    try {
      render(<QueryClientProvider client={client}><ChatConversation workspaceId="workspace-1" target={{ kind: 'task', id: 'task-1' }} title="DMS Enhancement" currentUserId="user-1" members={[]}/></QueryClientProvider>)
      await act(async () => { await vi.advanceTimersByTimeAsync(10) })
      expect(screen.getAllByRole('button', { name: 'Delete message' })).toHaveLength(1)
      expect(screen.getAllByRole('button', { name: 'Edit message' })).toHaveLength(1)
      await act(async () => { await vi.advanceTimersByTimeAsync(29990) })
      expect(screen.queryByRole('button', { name: 'Delete message' })).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Edit message' })).toBeVisible()
      await act(async () => { await vi.advanceTimersByTimeAsync(3570001) })
      expect(screen.queryByRole('button', { name: 'Edit message' })).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('loads and posts messages to the selected task conversation', async () => {
    const user = userEvent.setup()
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><ChatConversation workspaceId="workspace-1" target={{ kind: 'task', id: 'task-1' }} title="DMS Enhancement" currentUserId="user-1" members={[]}/></QueryClientProvider>)

    await user.type(await screen.findByRole('textbox', { name: 'Write a message' }), 'I finished the review.')
    await user.click(screen.getByRole('button', { name: 'Send' }))

    await waitFor(() => expect(chatApi.sendTaskMessage).toHaveBeenCalledWith('task-1', expect.objectContaining({ body: 'I finished the review.' })))
    expect(await screen.findByText('I finished the review.')).toBeInTheDocument()
  })

  it('loads older task messages without replacing the current history', async () => {
    const user = userEvent.setup()
    const older: ChatMessage = { ...created, id: 'comment-old', body: 'Earlier update', created_at: '2026-12-04T09:00:00Z' }
    vi.mocked(chatApi.taskMessages).mockReset()
    vi.mocked(chatApi.taskMessages).mockResolvedValueOnce({ results: [created], has_more: true }).mockResolvedValueOnce({ results: [older], has_more: false })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><ChatConversation workspaceId="workspace-1" target={{ kind: 'task', id: 'task-1' }} title="DMS Enhancement" currentUserId="user-1" members={[]}/></QueryClientProvider>)

    expect(await screen.findByText('I finished the review.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Load older messages' }))

    expect(await screen.findByText('Earlier update')).toBeInTheDocument()
    expect(screen.getByText('I finished the review.')).toBeInTheDocument()
    expect(chatApi.taskMessages).toHaveBeenLastCalledWith('task-1', created.created_at)
  })

  it('opens @ suggestions while typing, inserts at the caret, and sends the selected id', async () => {
    const user = userEvent.setup()
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><ChatConversation workspaceId="workspace-1" target={{ kind: 'task', id: 'task-1' }} title="DMS Enhancement" currentUserId="user-1" members={[]}/></QueryClientProvider>)

    const input = await screen.findByRole('textbox', { name: 'Write a message' })
    await user.type(input, 'Please ask @Ash')
    await user.click(await screen.findByRole('option', { name: /Asha Nair/ }))
    expect(input).toHaveValue('Please ask @Asha Nair ')
    await user.click(screen.getByRole('button', { name: 'Send' }))

    await waitFor(() => expect(chatApi.sendTaskMessage).toHaveBeenCalledWith('task-1', expect.objectContaining({
      body: 'Please ask @Asha Nair', mentioned_user_ids: ['user-2'],
    })))
  })

  it('tags a task by name with #, keeps plain composer text and posts a clickable internal link', async () => {
    const user = userEvent.setup()
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const shared = { workspace_id:'workspace-1', status:'IN_PROGRESS', priority:'NORMAL', description:'', parent:null, subtasks:[], assignee_ids:[], due_at:null } as const
    const id = '462017ba-8c31-4376-8df4-48645f4dc816'
    const makeTask = (fields:Partial<Task>):Task => ({ ...shared, subtasks:[], assignee_ids:[], id, title:'Deploy [API] 😄', ...fields })
    vi.mocked(homeApi.tasksForWorkspace).mockResolvedValue([
      makeTask({}), makeTask({id:'ebcf9aaf-758a-453c-80ce-f14279d50e0e',title:'Deploy docs'}),
      makeTask({id:'08a41175-24e4-44e2-9441-7655cf8b1a49',title:'Deploy private cross-workspace',workspace_id:'workspace-2'}),
    ])
    vi.mocked(chatApi.sendTaskMessage).mockImplementationOnce(async (_task, input) => ({ ...created, body:input.body, created_at:new Date().toISOString() }))
    render(<QueryClientProvider client={client}><ChatConversation workspaceId="workspace-1" target={{kind:'task',id:'task-1'}} title="DMS Enhancement" currentUserId="user-1" members={[]}/></QueryClientProvider>)
    const composer = screen.getByRole('textbox', {name:'Write a message'})
    await user.type(composer, 'Review #Dep')
    const suggestions = await screen.findByRole('listbox', {name:'Choose a task to tag'})
    expect(await within(suggestions).findAllByRole('option')).toHaveLength(2)
    await user.keyboard('{ArrowDown}{ArrowUp}{Enter}')
    expect(composer).toHaveValue('Review #Deploy [API] 😄 ')
    expect(chatApi.sendTaskMessage).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button',{name:'Send'}))
    const link = await screen.findByRole('link',{name:'#Deploy [API] 😄'})
    expect(link).toHaveAttribute('href','/workspace/my-tasks?view=all&task='+id+'&workspace=workspace-1')
    expect(homeApi.tasksForWorkspace).toHaveBeenCalledExactlyOnceWith('workspace-1')
    await user.click(screen.getByRole('button',{name:'Edit message'}))
    expect(screen.getByRole('textbox',{name:'Edit message'})).toHaveValue('Review #Deploy [API] 😄')
  })

  it('dismisses task suggestions without sending and still supports @ mentions', async () => {
    const user = userEvent.setup()
    vi.mocked(homeApi.tasksForWorkspace).mockResolvedValue([])
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><ChatConversation workspaceId="workspace-1" target={{kind:'task',id:'task-1'}} title="DMS Enhancement" currentUserId="user-1" members={[]}/></QueryClientProvider>)
    const composer = screen.getByRole('textbox', {name:'Write a message'})
    await user.type(composer,'#missing')
    expect(await screen.findByText('No matching tasks.')).toBeVisible()
    await user.keyboard('{Enter}{Escape}')
    expect(chatApi.sendTaskMessage).not.toHaveBeenCalled()
    expect(screen.queryByRole('listbox',{name:'Choose a task to tag'})).not.toBeInTheDocument()
    await user.type(composer,' @Ash')
    expect(await screen.findByRole('option',{ name:/Asha Nair/ })).toBeVisible()
  })

  it('drops a mention recipient when its mention text is removed', async () => {
    const user = userEvent.setup()
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><ChatConversation workspaceId="workspace-1" target={{ kind: 'task', id: 'task-1' }} title="DMS Enhancement" currentUserId="user-1" members={[]}/></QueryClientProvider>)

    const input = await screen.findByRole('textbox', { name: 'Write a message' })
    await user.type(input, '@Ash')
    await user.click(await screen.findByRole('option', { name: /Asha Nair/ }))
    await user.clear(input)
    await user.type(input, 'Regular update')
    await user.click(screen.getByRole('button', { name: 'Send' }))

    await waitFor(() => expect(chatApi.sendTaskMessage).toHaveBeenCalledWith('task-1', expect.objectContaining({
      body: 'Regular update', mentioned_user_ids: [],
    })))
  })
})
