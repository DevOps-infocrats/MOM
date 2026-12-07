import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { workspaceApi } from './workspaceService'
import { AcceptWorkspaceInvitationPage, WorkspaceMembersPage } from './WorkspaceMembersPage'

vi.mock('./workspaceService', () => ({ workspaceApi: {
  list: vi.fn(), members: vi.fn(), invitations: vi.fn(), invite: vi.fn(), emailInvitation: vi.fn(), resendInvitation: vi.fn(), acceptInvitation: vi.fn(), revokeInvitation: vi.fn(),
  updateMember: vi.fn(), removeMember: vi.fn(),
} }))

const workspace = { id: 'workspace-1', name: 'Design', slug: 'design', role: 'OWNER' as const, created_at: '', updated_at: '' }
const member = { id: 'member-1', workspace_id: workspace.id, user_id: 'user-1', email: 'person@example.test', full_name: 'A Person', role: 'MEMBER' as const, state: 'ACTIVE' as const, joined_at: '' }
const invite = { id: 'invite-1', email: 'new@example.test', role: 'MEMBER' as const, created_at: '', expires_at: '2026-12-01T00:00:00Z', accepted_at: null, revoked_at: null }

function renderWithClient(ui: ReactNode, route = '/workspace/members') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[route]}>{ui}</MemoryRouter></QueryClientProvider>)
}

describe('workspace membership UI', () => {
  beforeEach(() => {
    vi.mocked(workspaceApi.members).mockResolvedValue([member])
    vi.mocked(workspaceApi.invitations).mockResolvedValue([invite])
    vi.mocked(workspaceApi.emailInvitation).mockResolvedValue({ ...invite, onboarding: true, delivery_state: 'SENT' })
    vi.mocked(workspaceApi.acceptInvitation).mockResolvedValue(member)
    vi.mocked(workspaceApi.list).mockResolvedValue([workspace])
    vi.mocked(workspaceApi.updateMember).mockResolvedValue(member)
    vi.mocked(workspaceApi.removeMember).mockResolvedValue({} as never)
    vi.mocked(workspaceApi.revokeInvitation).mockResolvedValue(invite)
  })

  it('emails an invitation without exposing the setup token and shows invitation history', async () => {
    const user = userEvent.setup()
    renderWithClient(<WorkspaceMembersPage workspace={workspace}/>)
    await user.type(await screen.findByLabelText('Invite email'), 'join@example.test')
    await user.click(screen.getByRole('button', { name: 'Send invitation' }))
    await waitFor(() => expect(workspaceApi.emailInvitation).toHaveBeenCalledWith(workspace.id, 'join@example.test', 'MEMBER'))
    expect(await screen.findByText('Invitation submitted to the mail server.')).toBeInTheDocument()
    expect(screen.queryByLabelText('Invitation link')).not.toBeInTheDocument()
    expect(await screen.findByText('new@example.test')).toBeInTheDocument()
  })

  it('accepts the invitation token from the link and selects the joined workspace', async () => {
    const user = userEvent.setup()
    renderWithClient(<AcceptWorkspaceInvitationPage/>, '/workspace/accept-invitation?token=one-time-token')
    await user.click(screen.getByRole('button', { name: 'Accept invitation' }))
    await waitFor(() => expect(workspaceApi.acceptInvitation).toHaveBeenCalledWith('one-time-token'))
    expect(localStorage.getItem('active-workspace-id')).toBe(workspace.id)
  })

  it('lets a workspace owner suspend, remove, and revoke access', async () => {
    const user = userEvent.setup()
    renderWithClient(<WorkspaceMembersPage workspace={workspace}/>)
    await user.click(await screen.findByRole('button', { name: 'Suspend' }))
    await waitFor(() => expect(workspaceApi.updateMember).toHaveBeenCalledWith(workspace.id, member.id, { state: 'SUSPENDED' }))
    await user.click(screen.getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(workspaceApi.removeMember).toHaveBeenCalledWith(workspace.id, member.id))
    await user.click(screen.getByRole('button', { name: 'Revoke' }))
    await waitFor(() => expect(workspaceApi.revokeInvitation).toHaveBeenCalledWith(workspace.id, invite.id))
  })
})
