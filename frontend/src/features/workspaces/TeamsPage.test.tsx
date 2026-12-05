import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import TeamsPage from './TeamsPage'
import { homeApi } from '../home/homeService'
import { workspaceApi } from './workspaceService'
import type { Workspace } from './workspaceService'

vi.mock('../home/homeService', () => ({
  homeApi: { tasks: vi.fn(), comments: vi.fn(), addTimeEntry: vi.fn() },
}))
vi.mock('./workspaceService', () => ({
  workspaceApi: {
    members: vi.fn(), agents: vi.fn(), roles: vi.fn(), updateRole: vi.fn(), updateMember: vi.fn(), teams: vi.fn(), teamMembers: vi.fn(), teamAgents: vi.fn(), updateTeamMember: vi.fn(), updateTeamAgent: vi.fn(), heartbeat: vi.fn(),
    teamBookmarks: vi.fn(), teamActivity: vi.fn(),
    presence: vi.fn(), memberTaskPriorities: vi.fn(), memberActivity: vi.fn(), timeOff: vi.fn(),
  },
}))

const workspace: Workspace = {
  id: 'workspace-1', name: 'Workspace', slug: 'workspace', role: 'OWNER',
  created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-01T00:00:00Z',
}
const member = {
  id: 'membership-1', workspace_id: workspace.id, user_id: 'user-1', email: 'member@example.test',
  full_name: 'Team Member', role: 'MEMBER' as const, state: 'ACTIVE' as const,
  manager_id: null, manager_name: null, joined_at: '2026-11-01T00:00:00Z',
}
const team = {
  id: 'team-1', workspace: workspace.id, parent_id: null, parent_name: null, child_team_count: 0, name: 'Design Team', description: '', member_count: 1,
  is_member: true, created_by: 'user-1', created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-01T00:00:00Z',
}
const teamPerson = { ...member, added_at: '2026-11-01T00:00:00Z' }
const agent = { id:'agent-1',workspace_id:workspace.id,name:'Scout',description:'Research helper',kind:'RESEARCHER' as const,state:'ACTIVE' as const,capabilities:['research'],created_by_id:null,created_at:'2026-11-01T00:00:00Z',updated_at:'2026-11-01T00:00:00Z' }
const task = (id: string, title: string, teamId: string) => ({
  id, title, description: '', status: 'TODO', priority: 'NORMAL' as const, due_at: null,
  parent: null, assignee_ids: ['user-1'], reviewer_ids: [], team_id: teamId, subtasks: [],
})

function renderTeams({ actingWorkspace = workspace, ...props }: { onCreateTask?: (teamId: string) => void; actingWorkspace?: Workspace } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><TeamsPage workspace={actingWorkspace} currentUserId="user-1" {...props} /></QueryClientProvider>)
}

describe('Teams page scope', () => {
  beforeEach(() => {
    vi.mocked(workspaceApi.members).mockResolvedValue([member])
    vi.clearAllMocks()
    vi.mocked(workspaceApi.roles).mockResolvedValue([])
    vi.mocked(workspaceApi.agents).mockResolvedValue([])
    vi.mocked(workspaceApi.teams).mockResolvedValue([team])
    vi.mocked(workspaceApi.teamMembers).mockResolvedValue([teamPerson])
    vi.mocked(workspaceApi.teamAgents).mockResolvedValue([])
    vi.mocked(workspaceApi.heartbeat).mockResolvedValue({ last_seen_at: '2026-11-29T00:00:00Z' })
    vi.mocked(workspaceApi.teamBookmarks).mockResolvedValue([])
    vi.mocked(workspaceApi.teamActivity).mockResolvedValue([])
    vi.mocked(workspaceApi.presence).mockResolvedValue({ observed_at: '2026-11-29T00:00:00Z', online_window_seconds: 300, members: [] })
    vi.mocked(workspaceApi.memberTaskPriorities).mockResolvedValue([])
    vi.mocked(workspaceApi.memberActivity).mockResolvedValue([])
    vi.mocked(workspaceApi.timeOff).mockResolvedValue([])
    vi.mocked(homeApi.tasks).mockResolvedValue([
      task('task-1', 'Design task', team.id),
      task('task-2', 'Workspace task', 'team-2'),
    ])
    vi.mocked(homeApi.comments).mockResolvedValue([])
  })

  it('uses workspace-wide task counts in All People after visiting a team', async () => {
    const user = userEvent.setup()
    renderTeams()
    const teamCard = await waitFor(() => screen.getAllByRole('button', { name: /Design Team/ }).find(button => button.classList.contains('teams-team-card'))!)
    await user.click(teamCard)
    await user.click(screen.getByRole('button', { name: /All People/ }))
    await waitFor(() => expect(screen.getByRole('button', { name: /2 tasks/ })).toBeInTheDocument())
    expect(screen.getByRole('button', { name: /2 open/ })).toBeInTheDocument()
  }, 15000)

  it('hands off task creation with the selected team id from its Overview', async () => {
    const user = userEvent.setup()
    const onCreateTask = vi.fn()
    renderTeams({ onCreateTask })
    const teamCard = await waitFor(() => screen.getAllByRole('button', { name: /Design Team/ }).find(button => button.classList.contains('teams-team-card'))!)
    await user.click(teamCard)
    await user.click(await screen.findByRole('button', { name: /Create task/ }))
    expect(onCreateTask).toHaveBeenCalledOnce()
    expect(onCreateTask).toHaveBeenCalledWith(team.id)
  }, 15000)

  it('shows nested teams and starts a child team under the selected parent', async () => {
    const childTeam = {
      ...team, id: 'team-child', name: 'Platform', parent_id: team.id, parent_name: team.name,
      child_team_count: 0, member_count: 0, is_member: false,
    }
    vi.mocked(workspaceApi.teams).mockResolvedValue([{ ...team, child_team_count: 1 }, childTeam])
    const user = userEvent.setup()
    renderTeams()
    const platformCard = await waitFor(() => screen.getAllByRole('button', { name: /Platform/ }).find(button => button.classList.contains('teams-team-card'))!)
    expect(platformCard.closest('.teams-hierarchy-children')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Add subteam to Design Team' }))
    expect(screen.getByRole('dialog', { name: 'Create a team' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Parent team' })).toHaveValue(team.id)
  }, 15000)

  it('closes the member inspector with Escape or its backdrop', async () => {
    const user = userEvent.setup()
    renderTeams()
    await user.click(screen.getByRole('button', { name: /All People/ }))
    await user.click(await screen.findByRole('button', { name: /Team Member/ }))
    expect(await screen.findByRole('heading', { name: 'Team Member' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Team Member' })).not.toBeInTheDocument())

    await user.click(screen.getByRole('button', { name: /Team Member/ }))
    expect(await screen.findByRole('heading', { name: 'Team Member' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Close member profile' }))
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Team Member' })).not.toBeInTheDocument())
  }, 15000)

  it('updates workspace reporting from a profile with the membership ID even after viewing a team', async () => {
    const manager = { ...member, id: 'manager-membership', user_id: 'manager-user', full_name: 'Reporting Lead' }
    vi.mocked(workspaceApi.members).mockResolvedValue([member, manager])
    vi.mocked(workspaceApi.updateMember).mockResolvedValue({ ...member, manager_id: manager.user_id })
    const user = userEvent.setup()
    renderTeams()
    const card = await waitFor(() => screen.getAllByRole('button', { name: /Design Team/ }).find(button => button.classList.contains('teams-team-card'))!)
    await user.click(card)
    await user.click(screen.getByRole('button', { name: /All People/ }))
    await user.click(await screen.findByRole('button', { name: /Team Member/ }))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Workspace reporting manager' }), manager.user_id)
    expect(workspaceApi.updateMember).toHaveBeenCalledWith(workspace.id, member.id, { manager_id: manager.user_id, manager_agent_id: null })
    expect(workspaceApi.updateTeamMember).not.toHaveBeenCalled()
  })

  it('does not offer workspace manager edits to a member with team permissions only', async () => {
    vi.mocked(workspaceApi.members).mockResolvedValue([{ ...member, permission_overrides: { manage_teams: true } }])
    const user = userEvent.setup()
    renderTeams({ actingWorkspace: { ...workspace, role: 'MEMBER' } })
    await user.click(screen.getByRole('button', { name: /All People/ }))
    await user.click(await screen.findByRole('button', { name: /Team Member/ }))
    expect(screen.getByRole('combobox', { name: 'Workspace reporting manager' })).toBeDisabled()
  })

  it('resets a role permission to inheritance instead of saving an explicit deny', async () => {
    const base = { id: 'base-role', workspace: workspace.id, name: 'Base role', description: '', parent: null, parent_name: null, permissions: { manage_teams: true }, created_at: '', updated_at: '' }
    const child = { ...base, id: 'child-role', name: 'Child role', parent: base.id, parent_name: base.name, permissions: { manage_teams: false } }
    vi.mocked(workspaceApi.roles).mockResolvedValue([base, child])
    vi.mocked(workspaceApi.updateRole).mockResolvedValue({ ...child, permissions: {} })
    const user = userEvent.setup()
    renderTeams()
    await user.click(screen.getByRole('button', { name: /Org Chart/ }))
    await user.click(await screen.findByRole('button', { name: 'Roles & permissions' }))
    const card = (await screen.findAllByText(child.name)).find(node => node.closest('.ws-role-card'))!.closest('article')!
    await user.click(within(card).getByRole('button', { name: 'Edit' }))
    const permission = screen.getByRole('combobox', { name: 'Create and manage teams' })
    expect(permission).toHaveValue('deny')
    expect(within(permission).getByRole('option', { name: 'Inherit (allowed)' })).toBeInTheDocument()
    await user.selectOptions(permission, 'inherit')
    await user.click(screen.getByRole('button', { name: 'Save role' }))
    expect(workspaceApi.updateRole).toHaveBeenCalledWith(workspace.id, child.id, expect.objectContaining({ permissions: {} }))
  }, 15000)

  it('zooms the organization chart in bounded ten percent steps', async () => {
    const user = userEvent.setup()
    renderTeams()
    await user.click(screen.getByRole('button', { name: /Org Chart/ }))
    expect(await screen.findByText('80%')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Zoom in' }))
    expect(screen.getByText('90%')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Zoom out' }))
    expect(screen.getByText('80%')).toBeInTheDocument()
  }, 15000)
})

  it('filters a shared people directory by human or agent account type', async () => {
    vi.mocked(workspaceApi.agents).mockResolvedValue([agent])
    const user = userEvent.setup()
    renderTeams()
    await user.click(screen.getByRole('button', { name: /All People/ }))
    expect(await screen.findByRole('button', { name: /Scout/ })).toBeInTheDocument()
    const accountFilter = screen.getByRole('combobox', { name: 'Filter by account type' })
    await user.selectOptions(accountFilter, 'HUMAN')
    expect(screen.queryByRole('button', { name: /Scout/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Team Member/ })).toBeInTheDocument()
    await user.selectOptions(accountFilter, 'AGENT')
    expect(screen.getByRole('button', { name: /Scout/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Team Member/ })).not.toBeInTheDocument()
  })

  it('shows separate People and AI agents controls on the workspace chart', async () => {
    vi.mocked(workspaceApi.agents).mockResolvedValue([agent])
    const user = userEvent.setup()
    renderTeams()
    await user.click(screen.getByRole('button', { name: /Org Chart/ }))
    expect(await screen.findByRole('checkbox', { name: /People/ })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: /AI agents/ })).toBeChecked()
    expect(await screen.findByRole('button', { name: /Scout/ })).toBeInTheDocument()
    const organizationChart = document.querySelector('.org-chart-detail .org-panel') as HTMLElement
    await user.click(screen.getByRole('checkbox', { name: /People/ }))
    expect(within(organizationChart).queryByRole('button', { name: /Team Member/ })).not.toBeInTheDocument()
    expect(within(organizationChart).getByRole('button', { name: /Scout/ })).toBeInTheDocument()
  })


it('shows mixed human and agent reporting links on the team chart', async () => {
  vi.mocked(workspaceApi.agents).mockResolvedValue([agent])
  vi.mocked(workspaceApi.teamMembers).mockResolvedValue([{ ...teamPerson, manager_agent_id: agent.id, manager_agent_name: agent.name }])
  vi.mocked(workspaceApi.teamAgents).mockResolvedValue([{
    id: 'agent-membership-1', agent_id: agent.id, agent_name: agent.name, agent_kind: agent.kind,
    agent_state: agent.state, manager_agent_id: null, manager_name: null, manager_member_id: null,
    manager_member_name: null, added_at: '2026-11-01T00:00:00Z',
  }])
  const user = userEvent.setup()
  renderTeams()
  const teamCard = await waitFor(() => screen.getAllByRole('button', { name: /Design Team/ }).find(button => button.classList.contains('teams-team-card'))!)
  await user.click(teamCard)
  await user.click(screen.getByRole('button', { name: /Team Chart/ }))
  expect(await screen.findByRole('heading', { name: 'Design Team mixed hierarchy' })).toBeInTheDocument()
  expect(screen.getByText('1 top-level actors')).toBeInTheDocument()
  expect(screen.getByRole('combobox', { name: 'Manager for Team Member' })).toHaveValue(`agent:${agent.id}`)
  expect(screen.getByRole('combobox', { name: 'Manager for Scout' })).toHaveValue('')
  await user.click(screen.getByRole('checkbox', { name: /AI agents/ }))
  expect(screen.queryByText('Scout')).not.toBeInTheDocument()
  expect(screen.getByText(/Reports to Scout · AI agent \(not in this team chart\)/)).toBeInTheDocument()
  expect(screen.getByRole('combobox', { name: 'Manager for Team Member' })).toHaveValue(`agent:${agent.id}`)
}, 15000)

