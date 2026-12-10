import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { workspaceApi } from './workspaceService'
import { AcceptWorkspaceInvitationPage, WorkspaceMembersPage } from './WorkspaceMembersPage'

vi.mock('./workspaceService', () => ({ workspaceApi: {
  list: vi.fn(), designations: vi.fn(), members: vi.fn(), invitations: vi.fn(), invite: vi.fn(), emailInvitation: vi.fn(), resendInvitation: vi.fn(), acceptInvitation: vi.fn(), revokeInvitation: vi.fn(),
  updateMember: vi.fn(), removeMember: vi.fn(), addMemberManually: vi.fn(),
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
    await user.click(screen.getByText('Actions', { selector: 'summary' }))
    await user.click(screen.getByRole('button', { name: 'Invite people' }))
    await user.type(await screen.findByLabelText('Invite email'), 'join@example.test')
    await user.click(screen.getByRole('button', { name: 'Send invitation' }))
    await waitFor(() => expect(workspaceApi.emailInvitation).toHaveBeenCalledWith(workspace.id, 'join@example.test', 'MEMBER'))
    expect(await screen.findByText('Invitation submitted to the mail server.')).toBeInTheDocument()
    expect(screen.queryByLabelText('Invitation link')).not.toBeInTheDocument()
    expect(await screen.findByText('new@example.test')).toBeInTheDocument()
  })

  it('searches, sorts, filters, and pages through real member rows', async () => {
    const user = userEvent.setup()
    vi.mocked(workspaceApi.members).mockResolvedValue(Array.from({ length: 12 }, (_, index) => ({
      ...member, id: 'member-' + index, employee_id: 'EMP-' + (index + 1),
      full_name: 'Member ' + String(index + 1).padStart(2,'0'), phone_number: '555000' + index,
      job_title: index < 11 ? 'Developer' : 'QA', manager_name: 'Team Lead',
    })))
    renderWithClient(<WorkspaceMembersPage workspace={workspace}/>)
    const table = await screen.findByRole('table', { name: 'Workspace members' })
    expect(await within(table).findByText('Member 01')).toBeVisible()
    expect(within(table).queryByText('Member 12')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Next members page' }))
    expect(within(table).getByText('Member 12')).toBeVisible()
    await user.click(within(table).getByRole('button', { name: 'Name' }))
    expect(within(table).getAllByRole('row')[1]).toHaveTextContent('Member 12')
    await user.selectOptions(screen.getByLabelText('Filter by designation'), 'QA')
    expect(within(table).getAllByRole('row')).toHaveLength(2)
    expect(within(table).getByText('Team Lead')).toBeVisible()
    await user.type(screen.getByRole('textbox', { name: 'Search members' }), 'no match')
    expect(within(table).getByText('No members match these filters.')).toBeVisible()
    await user.click(within(table).getByRole('button', { name: 'Clear filters' }))
    await user.selectOptions(screen.getByLabelText('Members per page'), '25')
    expect(within(table).getAllByRole('row')).toHaveLength(13)
  })

  it('opens the clicked member in a prefilled dialog and saves only changed settings', async () => {
    const user = userEvent.setup()
    const manager = { ...member, id: 'member-2', user_id: 'user-2', full_name: 'Team Lead' }
    const alternate = { ...manager, id: 'member-3', user_id: 'user-3', full_name: 'New Lead' }
    vi.mocked(workspaceApi.members).mockResolvedValue([{ ...member, employee_id: 'EMP-100', phone_number: '5550100', job_title: 'Developer', manager_id: manager.user_id }, manager, alternate])
    vi.mocked(workspaceApi.designations).mockResolvedValue([
      { id: 'dev', name: 'Developer', is_active: true, created_at: '', updated_at: '' },
      { id: 'qa', name: 'QA', is_active: true, created_at: '', updated_at: '' },
    ])
    renderWithClient(<WorkspaceMembersPage workspace={workspace}/>)
    const edit = await screen.findByRole('button', { name: 'Edit member A Person' })
    await user.click(edit)
    const modal = within(await screen.findByRole('dialog', { name: 'Edit member' }))
    expect(modal.getByRole('list', { name: 'Edit member steps' })).toBeVisible()
    expect(modal.getByLabelText('Full name')).toHaveValue('A Person')
    expect(modal.getByLabelText('Full name')).not.toHaveAttribute('readonly')
    expect(modal.getByLabelText('Contact email address')).toHaveValue('person@example.test')
    expect(modal.getByLabelText(/Employee ID/)).toHaveValue('EMP-100')
    expect(modal.getByLabelText('Mobile number')).toHaveValue('5550100')
    await user.click(modal.getByRole('button', { name: 'Next' }))
    await waitFor(() => expect(modal.getByRole('combobox', { name: 'Designation' })).toHaveValue('dev'))
    await user.click(modal.getByRole('button', { name: 'Next' }))
    expect(modal.getByLabelText('Reporting manager')).toHaveValue(manager.user_id)
    expect(modal.getByRole('button', { name: 'Save changes' })).toBeDisabled()
    await user.click(modal.getByRole('button', { name: 'Role & designation' }))
    await user.selectOptions(modal.getByRole('combobox', { name: 'Designation' }), 'qa')
    await user.click(modal.getByRole('button', { name: 'Cancel' }))
    expect(workspaceApi.updateMember).not.toHaveBeenCalled()
    expect(edit).toHaveFocus()

    await user.click(edit)
    const reopened = within(await screen.findByRole('dialog', { name: 'Edit member' }))
    await user.clear(reopened.getByLabelText('Full name'))
    await user.type(reopened.getByLabelText('Full name'), 'Updated Name')
    await user.clear(reopened.getByLabelText('Contact email address'))
    await user.type(reopened.getByLabelText('Contact email address'), 'updated@example.test')
    await user.type(reopened.getByLabelText('Location'), 'Indore')
    await user.type(reopened.getByLabelText(/Department/), 'Quality')
    await user.click(reopened.getByRole('button', { name: 'Next' }))
    expect(reopened.getByRole('combobox', { name: 'Designation' })).toHaveValue('dev')
    await user.selectOptions(reopened.getByRole('combobox', { name: 'Designation' }), 'qa')
    await user.click(reopened.getByRole('button', { name: 'Next' }))
    await user.selectOptions(reopened.getByLabelText('Reporting manager'), alternate.user_id)
    await user.click(reopened.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(workspaceApi.updateMember).toHaveBeenCalledExactlyOnceWith(workspace.id, member.id, { directory_name: 'Updated Name', contact_email: 'updated@example.test', location: 'Indore', department: 'Quality', designation_id: 'qa', manager_id: alternate.user_id }))
    expect(workspaceApi.addMemberManually).not.toHaveBeenCalled()
    expect(workspaceApi.emailInvitation).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit member' })).not.toBeInTheDocument())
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
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    try { await user.click(screen.getByRole('button', { name: 'Remove' })) } finally { confirm.mockRestore() }
    await waitFor(() => expect(workspaceApi.removeMember).toHaveBeenCalledWith(workspace.id, member.id))
    await user.click(screen.getByRole('button', { name: 'Revoke' }))
    await waitFor(() => expect(workspaceApi.revokeInvitation).toHaveBeenCalledWith(workspace.id, invite.id))
  })
})
