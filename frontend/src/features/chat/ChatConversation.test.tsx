import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import ChatConversation from './ChatConversation'
import { chatApi, type ChatMessage } from './chatService'

vi.mock('./chatService', () => ({ chatApi: {
  taskMessages: vi.fn(), markTaskRead: vi.fn(), sendTaskMessage: vi.fn(), updateTaskMessage: vi.fn(),
  deleteTaskMessage: vi.fn(), reactTaskMessage: vi.fn(), roomMessages: vi.fn(), markRoomRead: vi.fn(),
  sendRoomMessage: vi.fn(), updateRoomMessage: vi.fn(), deleteRoomMessage: vi.fn(), reactRoomMessage: vi.fn(),
  taskMentionCandidates: vi.fn(), roomMentionCandidates: vi.fn(),
  socketTicket: vi.fn(), download: vi.fn(),
} }))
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
