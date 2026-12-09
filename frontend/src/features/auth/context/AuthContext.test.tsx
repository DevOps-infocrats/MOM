import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import AppRouter from '../../../app/AppRouter'
import type { UserProfile } from '../types/auth'
import { AuthProvider } from './AuthContext'
import { confirmPasswordReset, requestPasswordReset, restoreUser, signIn, signOut, signUp } from '../services/authService'
import { homeApi } from '../../home/homeService'
import { workspaceApi } from '../../workspaces/workspaceService'

vi.mock('../services/authService', () => ({
  confirmPasswordReset: vi.fn(),
  requestPasswordReset: vi.fn(),
  restoreUser: vi.fn(),
  signIn: vi.fn(),
  signOut: vi.fn(),
  signUp: vi.fn(),
}))
vi.mock('../../home/homeService', () => ({
  homeApi: {
    overview: vi.fn(), overviewAllTasks: vi.fn(), overviewPreferences: vi.fn(), overviewTaskViewPreference: vi.fn(), tasks: vi.fn(), statuses: vi.fn(), addStatus: vi.fn(), saveTask: vi.fn(), updateTask: vi.fn(),
    deleteTask: vi.fn(), addSubtask: vi.fn(), inbox: vi.fn(), moveInbox: vi.fn(), setInboxRead: vi.fn(), clearInbox: vi.fn(), posts: vi.fn(),
    savePost: vi.fn(), updatePost: vi.fn(), deletePost: vi.fn(), meetings: vi.fn(), saveMeeting: vi.fn(), updateMeeting: vi.fn(),
    deleteMeeting: vi.fn(), comments: vi.fn(), saveComment: vi.fn(), setCommentRead: vi.fn(), resolveComment: vi.fn(),
  },
}))
vi.mock('../../workspaces/workspaceService', () => ({
  workspaceApi: { list: vi.fn(), create: vi.fn(), update: vi.fn(), members: vi.fn() },
}))

const profile: UserProfile = {
  id: 'a0bbd55f-8559-4f87-a1b6-86ae313425a4',
  email: 'avery@example.test',
  full_name: 'Avery Member',
  role: 'MEMBER',
  avatar_url: '',
  permissions: ['profile:read', 'auth:logout'],
  created_at: '2026-11-25T00:00:00Z',
}
const workspace = { id: 'workspace-auth-test', name: 'Test workspace', slug: 'test-workspace', role: 'OWNER' as const, created_at: '2026-11-25T00:00:00Z', updated_at: '2026-11-25T00:00:00Z' }

function renderApp(path = '/login') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}><MemoryRouter initialEntries={[path]}>
      <AuthProvider><AppRouter /></AuthProvider>
    </MemoryRouter></QueryClientProvider>,
  )
}

describe('authentication routes and screens', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.mocked(restoreUser).mockRejectedValue(new Error('No active session'))
    vi.mocked(signIn).mockResolvedValue(profile)
    vi.mocked(signUp).mockResolvedValue(profile)
    vi.mocked(signOut).mockResolvedValue(undefined)
    vi.mocked(requestPasswordReset).mockResolvedValue('If an active account matches that email, password reset instructions have been sent.')
    vi.mocked(confirmPasswordReset).mockResolvedValue('Your password has been reset. You can now sign in.')
    vi.mocked(workspaceApi.list).mockResolvedValue([workspace])
    const emptyOverview = { counts: { open_tasks: 0, overdue_tasks: 0, completed_tasks: 0, unread_inbox: 0 }, recent_tasks: [], upcoming_meetings: [], task_statuses: [] }
    vi.mocked(homeApi.overview).mockResolvedValue(emptyOverview)
    vi.mocked(homeApi.overviewAllTasks).mockResolvedValue({ ...emptyOverview, workspaces: [], count: 0, task_count: 0, limit: 200, offset: 0, next_offset: null, results: [] })
    vi.mocked(homeApi.overviewPreferences).mockResolvedValue({ widgets: [], configured: false })
    vi.mocked(homeApi.overviewTaskViewPreference).mockImplementation(async scope => ({ scope, configuration: {}, configured: false }))
    vi.mocked(workspaceApi.members).mockResolvedValue([])
    vi.mocked(homeApi.tasks).mockResolvedValue([])
    vi.mocked(homeApi.statuses).mockResolvedValue([])
  })

  it('redirects an unauthenticated protected route to sign in', async () => {
    renderApp('/workspace')
    expect(await screen.findByRole('heading', { level: 1, name: /sign in to workday/i })).toHaveTextContent(/sign in to workday/i)
  })

  it('validates required login fields before calling the API', async () => {
    const user = userEvent.setup()
    renderApp()
    await user.click(await screen.findByRole('button', { name: /^sign in/i }))
    expect(await screen.findByText('Enter a valid email address or mobile number.')).toBeInTheDocument()
    expect(screen.getByText('Enter your password.')).toBeInTheDocument()
    expect(signIn).not.toHaveBeenCalled()
  })

  it('logs in and lands in the protected workspace shell', async () => {
    const user = userEvent.setup()
    renderApp()
    await user.type(await screen.findByLabelText('Work email or verified mobile number'), profile.email)
    await user.type(screen.getByLabelText('Password'), 'Violet-Maple-Cloud-924!')
    await user.click(screen.getByRole('button', { name: /^sign in/i }))
    expect(await screen.findByRole('heading', { name: 'Workspace overview' })).toBeInTheDocument()
    expect(signIn).toHaveBeenCalledWith(profile.email, 'Violet-Maple-Cloud-924!', true)
  })

  it('returns to a one-time invitation after signing in', async () => {
    const user = userEvent.setup()
    renderApp('/workspace/accept-invitation?token=sample-token')
    await user.type(await screen.findByLabelText('Work email or verified mobile number'), profile.email)
    await user.type(screen.getByLabelText('Password'), 'Violet-Maple-Cloud-924!')
    await user.click(screen.getByRole('button', { name: /^sign in/i }))
    expect(await screen.findByRole('heading', { name: 'Join workspace' })).toBeInTheDocument()
  })

  it('restores a refreshable session after a page reload', async () => {
    vi.mocked(restoreUser).mockResolvedValue(profile)
    renderApp('/workspace')
    expect(await screen.findByRole('heading', { name: 'Workspace overview' })).toBeInTheDocument()
  })

  it('returns to sign in when the API reports that refresh has expired', async () => {
    vi.mocked(restoreUser).mockResolvedValue(profile)
    renderApp('/workspace')
    expect(await screen.findByRole('heading', { name: 'Workspace overview' })).toBeInTheDocument()
    window.dispatchEvent(new Event('auth:expired'))
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: /sign in to workday/i })).toHaveTextContent(/sign in to workday/i))
  })

  it('logs out and returns the user to the guest route', async () => {
    const user = userEvent.setup()
    vi.mocked(restoreUser).mockResolvedValue(profile)
    renderApp('/workspace')
    await user.click(await screen.findByRole('button', { name: 'Sign out' }))
    expect(await screen.findByRole('heading', { level: 1, name: /sign in to workday/i })).toHaveTextContent(/sign in to workday/i)
    expect(signOut).toHaveBeenCalledOnce()
  })

  it('registers a new member and starts an authenticated session', async () => {
    const user = userEvent.setup()
    renderApp('/register')
    await user.type(await screen.findByLabelText('Full name'), profile.full_name)
    await user.type(screen.getByLabelText('Work email'), profile.email)
    await user.type(screen.getByLabelText('Create password'), 'Violet-Maple-Cloud-924!')
    await user.type(screen.getByLabelText('Confirm password'), 'Violet-Maple-Cloud-924!')
    await user.click(screen.getByRole('button', { name: /^create account/i }))
    expect(await screen.findByRole('heading', { name: 'Workspace overview' })).toBeInTheDocument()
    expect(signUp).toHaveBeenCalledOnce()
  })

  it('shows an inline password mismatch before registration', async () => {
    const user = userEvent.setup()
    renderApp('/register')
    await user.type(await screen.findByLabelText('Full name'), profile.full_name)
    await user.type(screen.getByLabelText('Work email'), profile.email)
    await user.type(screen.getByLabelText('Create password'), 'Violet-Maple-Cloud-924!')
    await user.type(screen.getByLabelText('Confirm password'), 'Violet-Maple-Cloud-925!')
    await user.click(screen.getByRole('button', { name: /^create account/i }))
    expect(await screen.findByText('The passwords do not match.')).toBeInTheDocument()
    expect(signUp).not.toHaveBeenCalled()
  })

  it('requests a password reset and confirms with a valid link', async () => {
    const user = userEvent.setup()
    const { unmount } = renderApp('/forgot-password')
    expect(await screen.findByRole('link', { name: 'Back to sign in' })).toBeVisible()
    expect(screen.queryByRole('link', { name: 'Create an account' })).not.toBeInTheDocument()
    await user.type(await screen.findByLabelText('Work email'), profile.email)
    await user.click(screen.getByRole('button', { name: /send reset link/i }))
    expect(await screen.findByText('Check your inbox')).toBeInTheDocument()
    expect(requestPasswordReset).toHaveBeenCalledWith(profile.email)
    unmount()

    renderApp('/reset-password/confirm?uid=encoded-user&token=valid-token')
    await user.type(await screen.findByLabelText('New password'), 'Indigo-River-Window-831!')
    await user.type(screen.getByLabelText('Confirm new password'), 'Indigo-River-Window-831!')
    await user.click(screen.getByRole('button', { name: /update password/i }))
    await waitFor(() => expect(confirmPasswordReset).toHaveBeenCalledWith('encoded-user', 'valid-token', 'Indigo-River-Window-831!', 'Indigo-River-Window-831!'))
    expect(await screen.findByText('Password updated')).toBeInTheDocument()
  })
})
