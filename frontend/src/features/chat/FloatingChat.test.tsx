import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { beforeEach, expect, it, vi } from 'vitest'
import FloatingChat from './FloatingChat'
import { chatApi, type ChatRoom } from './chatService'
import { workspaceApi, type WorkspaceMember } from '../workspaces/workspaceService'

vi.mock('./chatService', () => ({ chatApi: { rooms: vi.fn(), createRoom: vi.fn(), roomMessages: vi.fn(), roomMentionCandidates: vi.fn(), markRoomRead: vi.fn() } }))
vi.mock('../workspaces/workspaceService', () => ({ workspaceApi: { members: vi.fn() } }))
vi.mock('./useChatSocket', () => ({ useChatSocket: () => ({ connected: false, send: vi.fn() }) }))
const room: ChatRoom = {
  id: 'general', workspace: 'workspace-1', kind: 'CHANNEL', name: 'General',
  participant_ids: [], participant_count: 0, team_id: null, unread_count: 2,
  last_message: null, created_at: '',
}
function Page() {
  return <><p>{useLocation().pathname}</p><FloatingChat workspaceId="workspace-1" currentUserId="alice"/></>
}
function setup() {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={['/workspace/my-tasks']}><Page/></MemoryRouter>
  </QueryClientProvider>)
}
beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(chatApi.rooms).mockResolvedValue([room])
  vi.mocked(chatApi.roomMessages).mockResolvedValue({ results: [], has_more: false })
  vi.mocked(chatApi.roomMentionCandidates).mockResolvedValue([])
  vi.mocked(chatApi.markRoomRead).mockResolvedValue({} as never)
})

it('toggles without leaving the page and restores keyboard focus and the draft', async () => {
  const user = userEvent.setup()
  setup()
  const launcher = screen.getByRole('button', { name: 'Open chat' })
  expect(launcher).toHaveAttribute('aria-expanded', 'false')
  expect(chatApi.rooms).not.toHaveBeenCalled()
  await user.click(launcher)
  const dialog = screen.getByRole('dialog', { name: 'Workspace chat' })
  const conversation = await within(dialog).findByRole('button', { name: /General/ })
  expect(chatApi.roomMessages).not.toHaveBeenCalled()
  await user.click(conversation)
  const composer = await within(dialog).findByRole('textbox', { name: 'Write a message' })
  await user.type(composer, 'An unfinished message')
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(launcher).toHaveFocus()
  await user.click(launcher)
  expect(screen.getByRole('textbox', { name: 'Write a message' })).toHaveValue('An unfinished message')
  expect(screen.getByText('/workspace/my-tasks')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Open full chat' })).toHaveAttribute('href', '/workspace/chat?room=general')
  await user.click(screen.getByRole('button', { name: 'Close chat' }))
  expect(launcher).toHaveAttribute('aria-expanded', 'false')
})

it('offers a retry if rooms fail to load', async () => {
  const user = userEvent.setup()
  vi.mocked(chatApi.rooms).mockRejectedValueOnce(new Error('Unavailable'))
  setup()
  await user.click(screen.getByRole('button', { name: 'Open chat' }))
  const alert = await screen.findByRole('alert')
  await user.click(within(alert).getByRole('button', { name: 'Retry' }))
  expect(await screen.findByRole('button', { name: /General/ })).toBeInTheDocument()
})

it('expands in place and restores the previous size', async () => {
  const user = userEvent.setup()
  setup()
  await user.click(screen.getByRole('button', { name: 'Open chat' }))
  const panel = screen.getByRole('dialog')
  const width = panel.style.getPropertyValue('--chat-width')
  await user.click(within(panel).getByRole('button', { name: 'Expand chat window' }))
  expect(parseInt(panel.style.getPropertyValue('--chat-width'))).toBeGreaterThan(parseInt(width))
  expect(screen.getByText('/workspace/my-tasks')).toBeInTheDocument()
  await user.click(within(panel).getByRole('button', { name: 'Restore chat size' }))
  expect(panel.style.getPropertyValue('--chat-width')).toBe(width)
})

it('filters unread chats, previews messages, and starts a DM without navigation', async () => {
  const user = userEvent.setup()
  vi.mocked(chatApi.rooms).mockResolvedValue([room, { ...room, id: 'design', name: 'Design', unread_count: 0 }])
  vi.mocked(workspaceApi.members).mockResolvedValue([
    { user_id: 'bob', full_name: 'Bob Sharma', email: 'bob@example.test', state: 'ACTIVE' } as WorkspaceMember,
  ])
  vi.mocked(chatApi.createRoom).mockResolvedValue({ ...room, id: 'bob-dm', name: 'Bob Sharma', kind: 'DIRECT' })
  setup()
  await user.click(screen.getByRole('button', { name: 'Open chat' }))
  await screen.findByRole('button', { name: /Design/ })
  await user.click(screen.getByRole('button', { name: 'Unread' }))
  expect(screen.queryByRole('button', { name: /Design/ })).not.toBeInTheDocument()
  await user.type(screen.getByRole('textbox', { name: 'Search chats' }), 'other')
  expect(screen.getByText('No matching chats.')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'New chat' }))
  await user.type(screen.getByRole('textbox', { name: 'Search people' }), 'bob@example')
  vi.mocked(chatApi.rooms).mockResolvedValue([room, { ...room, id: 'bob-dm', name: 'Bob Sharma', kind: 'DIRECT' }])
  await user.click(await screen.findByRole('button', { name: /Bob Sharma/ }))
  expect(chatApi.createRoom).toHaveBeenCalledWith({ kind: 'DIRECT', participant_ids: ['bob'] })
  expect(await screen.findByRole('textbox', { name: 'Write a message' })).toBeInTheDocument()
  expect(screen.getByText('/workspace/my-tasks')).toBeInTheDocument()
})
