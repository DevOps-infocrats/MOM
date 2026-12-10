import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import WorkspaceTopbar from './WorkspaceTopbar'
import type { UserProfile } from '../../auth/types/auth'
import type { Workspace } from '../../workspaces/workspaceService'

const workspace: Workspace = {
  id: 'a', name: 'Example', slug: 'example', role: 'OWNER', created_at: '', updated_at: '',
}

function show(active: Workspace) {
  const noop = vi.fn()
  render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><WorkspaceTopbar workspaces={[active]} workspaceId={active.id}
    onWorkspaceChange={noop} user={{ full_name: 'Example account', email: 'example@example.test' } as UserProfile}
    initials="EA" onOpenSearchResult={noop} onCreateTask={noop} hasUnread={false}
    darkMode={false} onToggleTheme={noop} onSignOut={noop}/></MemoryRouter></QueryClientProvider>)
}

describe('workspace profile Settings link', () => {
  it.each([
    ['workspace owner', { role: 'OWNER' }, 'roles'],
    ['member manager', { role: 'MEMBER', effective_permissions: { manage_members: true } }, 'designations'],
    ['regular workspace member', { role: 'MEMBER' }, 'personal'],
    ['admin with role editing denied', { role: 'ADMIN', effective_permissions: { manage_roles: false, manage_members: false } }, 'personal'],
  ] as const)('routes a %s to the allowed Settings section', async (_name, patch, section) => {
    show({ ...workspace, ...patch })
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Account menu' }))
    const menu = screen.getByRole('region', { name: 'Account options' })
    expect(within(menu).getByRole('link', { name: 'Settings' })).toHaveAttribute('href', '/workspace/settings?section=' + section)
  })
})
