import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import ChatWorkspacePage from './ChatWorkspacePage'
import { chatApi, type ChatRoom } from './chatService'
import { workspaceApi } from '../workspaces/workspaceService'

vi.mock('./chatService', () => ({ chatApi: {
  rooms: vi.fn(), createRoom: vi.fn(), addParticipants: vi.fn(), roomMessages: vi.fn(), taskMessages: vi.fn(),
  sendRoomMessage: vi.fn(), sendTaskMessage: vi.fn(), updateRoomMessage: vi.fn(), updateTaskMessage: vi.fn(),
  deleteRoomMessage: vi.fn(), deleteTaskMessage: vi.fn(), reactRoomMessage: vi.fn(), reactTaskMessage: vi.fn(),
  markRoomRead: vi.fn(), markTaskRead: vi.fn(), roomMentionCandidates: vi.fn(), taskMentionCandidates: vi.fn(),
  search: vi.fn(), socketTicket: vi.fn(), download: vi.fn(),
} }))
vi.mock('./useChatSocket', () => ({ useChatSocket: vi.fn(() => ({ connected: false, send: vi.fn() })) }))
vi.mock('../workspaces/workspaceService', () => ({ workspaceApi: { members: vi.fn(), roles: vi.fn() } }))

const room: ChatRoom = {
  id: 'room-general', workspace: 'workspace-1', kind: 'CHANNEL', name: 'General', team_id: null,
  participant_ids: [], participant_count: 0, unread_count: 0, last_message: null, created_at: '2026-12-04T09:00:00Z',
}
const secondRoom: ChatRoom = { ...room, id: 'room-planning', name: 'Planning' }
const members = [
  { id: 'membership-1', workspace_id: 'workspace-1', user_id: 'user-1', email: 'member@example.test', full_name: 'Portal Member', role: 'MEMBER' as const, custom_role_id: 'role-chat-manager', state: 'ACTIVE' as const, joined_at: '2026-12-04T09:00:00Z' },
  { id: 'membership-2', workspace_id: 'workspace-1', user_id: 'user-2', email: 'asha@example.test', full_name: 'Asha Nair', role: 'MEMBER' as const, state: 'ACTIVE' as const, joined_at: '2026-12-04T09:00:00Z' },
]

function renderChat() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/workspace/chat']}><ChatWorkspacePage workspaceId="workspace-1" currentUserId="user-1"/></MemoryRouter></QueryClientProvider>)
}

describe('Workspace chat', () => {
  beforeEach(() => {
    vi.mocked(workspaceApi.members).mockResolvedValue(members)
    vi.mocked(workspaceApi.roles).mockResolvedValue([{ id: 'role-chat-manager', workspace: 'workspace-1', name: 'Chat manager', description: '', parent: null, parent_name: null, permissions: { manage_chat: true }, created_at: '', updated_at: '' }])
    vi.mocked(chatApi.rooms).mockResolvedValue([room])
    vi.mocked(chatApi.roomMessages).mockResolvedValue({ results: [], has_more: false })
    vi.mocked(chatApi.roomMentionCandidates).mockResolvedValue([])
    vi.mocked(chatApi.taskMentionCandidates).mockResolvedValue([])
    vi.mocked(chatApi.markRoomRead).mockResolvedValue({} as never)
    vi.mocked(chatApi.createRoom).mockResolvedValue({ ...room, id: 'room-created', kind: 'CHANNEL', name: 'Release updates' })
  })

  it('lets a custom role with manage_chat create a workspace channel', async () => {
    const user = userEvent.setup()
    renderChat()
    await user.click(await screen.findByRole('button', { name: 'Create channel' }))
    await user.type(screen.getByLabelText('Channel name'), 'Release updates')
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Create channel' }))
    await waitFor(() => expect(chatApi.createRoom).toHaveBeenCalledWith({ kind: 'CHANNEL', name: 'Release updates' }))
  })

  it('creates a direct conversation from active workspace members', async () => {
    const user = userEvent.setup()
    renderChat()
    await user.click(await screen.findByRole('button', { name: 'New conversation' }))
    await user.click(screen.getByRole('checkbox', { name: /Asha Nair/ }))
    await user.click(screen.getByRole('button', { name: 'Start conversation' }))
    await waitFor(() => expect(chatApi.createRoom).toHaveBeenCalledWith({ kind: 'DIRECT', participant_ids: ['user-2'] }))
  })

  it('switches rooms from the URL without repeating room or history requests', async () => {
    const user = userEvent.setup()
    vi.mocked(chatApi.rooms).mockResolvedValue([room, secondRoom])
    renderChat()

    await screen.findByRole('heading', { name: 'General' })
    await user.click(screen.getByRole('button', { name: /Planning/ }))
    await screen.findByRole('heading', { name: 'Planning' })
    await user.click(screen.getByRole('button', { name: /General/ }))

    await waitFor(() => expect(chatApi.roomMessages).toHaveBeenCalledTimes(2))
    expect(chatApi.rooms).toHaveBeenCalledTimes(1)
    expect(chatApi.roomMessages).toHaveBeenCalledWith('room-general')
    expect(chatApi.roomMessages).toHaveBeenCalledWith('room-planning')
  })

  it('uses the shared bubble layout, unread filter, and chat search on the full page', async () => {
    const user = userEvent.setup()
    vi.mocked(chatApi.rooms).mockResolvedValue([room, { ...secondRoom, unread_count: 2 }])
    const sent = {
      id: 'msg-owner', author: 'user-1', author_name: 'Portal Member', body: 'Sent text', parent: null,
      reply_count: 0, edited_at: null, deleted_at: null, mentioned_user_ids: [], attachments: [], reactions: [],
      created_at: '2026-12-04T09:00:00Z',
    }
    vi.mocked(chatApi.roomMessages).mockResolvedValue({
      results: [sent, { ...sent, id: 'msg-other', author: 'user-2', author_name: 'Asha Nair', body: 'Received text' }],
      has_more: false,
    })
    renderChat()
    const sentRow = (await screen.findByText('Sent text')).closest('article')
    const receivedRow = screen.getByText('Received text').closest('article')
    expect(sentRow).toHaveClass('mine')
    expect(receivedRow).not.toHaveClass('mine')
    expect(sentRow?.closest('.chat-messaging-layout')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add emoji' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Unread' }))
    expect(screen.getByRole('button', { name: /Planning/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /General/ })).not.toBeInTheDocument()
    await user.type(screen.getByRole('textbox', { name: 'Search chats' }), 'Unknown')
    expect(screen.getByText('No matching chats.')).toBeInTheDocument()
  })
})
