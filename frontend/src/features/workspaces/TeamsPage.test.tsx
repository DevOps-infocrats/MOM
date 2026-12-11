import { render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import TeamsPage from './TeamsPage'
import { homeApi } from '../home/homeService'
import { workspaceApi } from './workspaceService'
import { hierarchyApi } from '../hierarchy/hierarchyService'
import type { Workspace } from './workspaceService'

vi.mock('../home/homeService', () => ({
  homeApi: { tasks: vi.fn(), comments: vi.fn(), addTimeEntry: vi.fn() },
}))
vi.mock('./workspaceService', () => ({
  workspaceApi: {
    designations: vi.fn(), emailInvitation: vi.fn(), addMemberManually: vi.fn(), members: vi.fn(), agents: vi.fn(), roles: vi.fn(), updateRole: vi.fn(), updateMember: vi.fn(), teams: vi.fn(), teamMembers: vi.fn(), teamAgents: vi.fn(), updateTeam: vi.fn(), removeTeamMember: vi.fn(), updateTeamMember: vi.fn(), updateTeamAgent: vi.fn(), heartbeat: vi.fn(),
    teamBookmarks: vi.fn(), teamActivity: vi.fn(), invitations: vi.fn(),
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
  return render(<QueryClientProvider client={client}><MemoryRouter><TeamsPage workspace={actingWorkspace} currentUserId="user-1" {...props} /></MemoryRouter></QueryClientProvider>)
}

describe('Teams page scope', () => {
  it('deactivates and reactivates a team and offers confirmed roster removal', async () => {
    let active = true
    vi.mocked(workspaceApi.teams).mockImplementation(async () => [{ ...team, is_active: active }])
    vi.mocked(workspaceApi.members).mockResolvedValue([member])
    vi.mocked(workspaceApi.teamMembers).mockResolvedValue([teamPerson])
    vi.mocked(workspaceApi.updateTeam).mockImplementation(async (_workspace, _team, change) => {
      active = change.is_active ?? active
      return { ...team, is_active: active }
    })
    vi.mocked(workspaceApi.removeTeamMember).mockImplementation(async () => undefined as never)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    try {
      const user = userEvent.setup()
      renderTeams()
      await user.click(await screen.findByRole('button', { name: 'Open Design Team' }))
      await user.click(await screen.findByRole('button', { name: 'Deactivate team' }))
      expect(workspaceApi.updateTeam).toHaveBeenCalledWith(workspace.id, team.id, { is_active: false })
      expect(await screen.findByText('Inactive team.')).toBeVisible()
      await user.click(screen.getByRole('button', { name: 'Manage team members' }))
      const roster = within(await screen.findByRole('region', { name: 'Team roster' }))
      expect(roster.queryByRole('button', { name: 'Add member' })).toBeNull()
      await user.click(await roster.findByRole('button', { name: 'Remove Team Member from team' }))
      expect(workspaceApi.removeTeamMember).not.toHaveBeenCalled()
      await user.click(roster.getByRole('button', { name: 'Confirm removal' }))
      expect(workspaceApi.removeTeamMember).toHaveBeenCalledWith(workspace.id, team.id, member.user_id)
      await user.click(screen.getByRole('button', { name: 'Activate team' }))
      expect(workspaceApi.updateTeam).toHaveBeenCalledWith(workspace.id, team.id, { is_active: true })
      expect(await roster.findByRole('button', { name: 'Add member' })).toBeVisible()
    } finally {
      confirm.mockRestore()
    }
  }, 15000)

  it('searches the same accounts in the default member table and Cards, keeping filters collapsed', async () => {
    vi.mocked(workspaceApi.members).mockResolvedValue([
      { ...member, employee_id: 'EMP-27', job_title: 'Designer', phone_number: '5550123' },
      { ...member, id: 'membership-2', user_id: 'user-2', email: 'second@example.test', full_name: 'Other Member' },
    ])
    vi.mocked(workspaceApi.agents).mockResolvedValue([agent])
    const user = userEvent.setup()
    renderTeams()
    await user.click(screen.getByRole('button', { name: /All Members/ }))
    const directory = within(await screen.findByRole('region', { name: 'All Members directory' }))
    const search = directory.getByRole('searchbox', { name: 'Search people' })
    expect(search).toHaveAttribute('spellcheck', 'false')
    expect(await directory.findByRole('table', { name: 'Workspace members' })).toBeVisible()
    await user.click(directory.getByText('View', { selector: 'summary' }))
    await user.click(directory.getByRole('button', { name: 'Cards' }))
    expect(directory.queryByRole('table', { name: 'Workspace members' })).not.toBeInTheDocument()
    expect(await directory.findByRole('button', { name: /Team Member/ })).toBeVisible()
    expect(directory.queryByRole('combobox', { name: 'Filter by account type' })).not.toBeInTheDocument()
    await user.type(search, 'emp-27')
    expect(directory.getByRole('button', { name: /Team Member/ })).toBeVisible()
    expect(directory.queryByRole('button', { name: /Other Member|Scout/ })).not.toBeInTheDocument()
    await user.click(directory.getByText('View', { selector: 'summary' }))
    await user.click(directory.getByRole('button', { name: 'List' }))
    const table = within(directory.getByRole('table', { name: 'Workspace members' }))
    for (const name of [/Emp ID/i, /Phone/i, /Designation/i, /Reports to/i, /Status/i, /Actions/i])
      expect(table.getByRole('columnheader', { name })).toBeVisible()
    expect(table.getByText('EMP-27')).toBeVisible()
    expect(table.queryByText('Other Member')).not.toBeInTheDocument()
    await user.clear(search)
    expect(table.getByRole('button', { name: 'Scout' })).toBeVisible()
    const filters = directory.getByRole('button', { name: 'Filters' })
    await user.click(filters)
    await user.selectOptions(directory.getByRole('combobox', { name: 'Filter by account type' }), 'AGENT')
    await user.click(filters)
    expect(directory.queryByRole('combobox', { name: 'Filter by account type' })).not.toBeInTheDocument()
    expect(table.getByRole('button', { name: 'Scout' })).toBeVisible()
    expect(table.queryByText('Team Member')).not.toBeInTheDocument()
  })

  it('offers Create team and Add member even in an empty workspace', async () => {
    vi.mocked(workspaceApi.teams).mockResolvedValue([])
    renderTeams()
    expect(screen.getByRole('button',{name:'Create team'})).toBeVisible()
    await userEvent.setup().click(screen.getByRole('button',{name:'Add member'}))
    expect(await screen.findByRole('dialog',{name:'Add member manually'})).toBeVisible()
    expect(screen.queryByRole('button',{name:/Add in team/})).not.toBeInTheDocument()
    expect(await screen.findByLabelText(/full name/i)).toBeVisible()
    const wizard=within(screen.getByRole('dialog',{name:'Add member manually'}))
    await userEvent.setup().click(wizard.getByRole('button',{name:'Role & designation'}))
    expect(wizard.getByRole('combobox',{name:'Designation'})).toBeVisible()
    const user=userEvent.setup()
    await user.click(wizard.getByRole('button',{name:'Reporting'}))
    await user.click(wizard.getByRole('button',{name:'Add member'}))
    expect(wizard.getByRole('alert')).toHaveTextContent('Enter a name, email and mobile number.')
    expect(wizard.getByLabelText('Full name')).toBeVisible()
    expect(workspaceApi.addMemberManually).not.toHaveBeenCalled()
  })

  it('keeps management actions hidden for a workspace member without access', () => {
    renderTeams({actingWorkspace:{ ...workspace, role:'MEMBER' }})
    expect(screen.queryByRole('button',{name:'Create team'})).not.toBeInTheDocument()
    expect(screen.queryByRole('button',{name:'Add member'})).not.toBeInTheDocument()
  })

  beforeEach(() => {
    if (!HTMLDialogElement.prototype.showModal) HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
    if (!HTMLDialogElement.prototype.close) HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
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
    vi.mocked(workspaceApi.invitations).mockResolvedValue([])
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

  it('counts direct and team assignments in the member roster but excludes unrelated team work', async () => {
    const inProgress = { ...task('direct', 'Direct assignment', ''), team_id: null, status: 'IN_PROGRESS' }
    const completed = { ...task('owned', 'Done team task', team.id), completed_at: '2026-12-08T00:00:00Z' }
    const review = { ...task('review', 'Direct review', ''), team_id: null, assignee_ids: [], reviewer_ids: [member.user_id] }
    const other = { ...task('other', 'Another team task', 'team-2'), reviewer_ids: [member.user_id], status: 'IN_PROGRESS' }
    vi.mocked(homeApi.tasks).mockResolvedValue([inProgress, completed, review, other])
    const user = userEvent.setup()
    renderTeams()
    await user.click(await screen.findByRole('button', { name: 'Open Design Team' }))
    const row = await screen.findByRole('button', { name: /Team Member.*MEMBER/ })
    expect(Array.from(row.querySelectorAll(':scope > span')).slice(2,6).map(cell=>cell.textContent)).toEqual(['2','1','1','1'])
  })

  it('shows scoped invitation delivery and acceptance on the team overview', async () => {
    const base = { id: 'i1', email: 'pending@example.test', role: 'MEMBER' as const, created_at: '',
      expires_at: '2099-01-01T00:00:00Z', accepted_at: null, revoked_at: null, delivery_state: 'URL_REQUIRED' as const }
    vi.mocked(workspaceApi.invitations).mockResolvedValue([
      base,
      { ...base, id: 'i2', email: 'joined@example.test', accepted_at: '2026-12-07T00:00:00Z', delivery_state: 'SENT' },
    ])
    const user = userEvent.setup()
    renderTeams()
    await user.click(await screen.findByRole('button', { name: 'Open Design Team' }))
    const panel = within(await screen.findByRole('region', { name: 'Team invitations' }))
    expect(await panel.findByText('Pending acceptance')).toBeInTheDocument()
    expect(panel.getByText('Accepted')).toBeInTheDocument()
    expect(panel.getByText('Not sent: invite URL blocked')).toBeInTheDocument()
    expect(panel.getByText('Sent to mail server')).toBeInTheDocument()
    expect(workspaceApi.invitations).toHaveBeenCalledWith(workspace.id, team.id)
  })

  it('uses workspace-wide task counts in All Members after visiting a team', async () => {
    const user = userEvent.setup()
    renderTeams()
    const nav = within(await screen.findByRole('complementary'))
    expect(nav.getAllByRole('button')[1]).toHaveAccessibleName(/^All Members/)
    const teamCard = await waitFor(() => screen.getAllByRole('button', { name: /Design Team/ }).find(button => button.classList.contains('teams-team-card'))!)
    await user.click(teamCard)
    await user.click(screen.getByRole('button', { name: /All Members/ }))
    const directory = within(await screen.findByRole('region', { name: 'All Members directory' }))
    await user.click(directory.getByText('View', { selector: 'summary' }))
    await user.click(directory.getByRole('button', { name: 'Cards' }))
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
    expect(within(screen.getByRole('list', { name: 'Subteams of Design Team' })).getByRole('button', { name: 'Open Platform' })).toBe(platformCard)
    await user.click(screen.getByRole('button', { name: 'Add subteam to Design Team' }))
    expect(screen.getByRole('dialog', { name: 'Create a team' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Parent team' })).toHaveValue(team.id)
  }, 15000)

  it('stages required onboarding details with an existing privilege role and previews the reporting chain', async () => {
    const lead={...member,id:'lead-member',user_id:'lead-user',email:'lead@example.test',full_name:'Direct Lead',manager_id:member.user_id}
    const custom={id:'role-qa',workspace:workspace.id,name:'Engineer',description:'Assigned tasks',parent:null,parent_name:null,permissions:{comment_tasks:true},created_at:'',updated_at:''}
    vi.mocked(workspaceApi.members).mockResolvedValue([member,lead])
    vi.mocked(workspaceApi.roles).mockResolvedValue([custom])
    vi.mocked(workspaceApi.designations).mockResolvedValue([{id:'designation-qa',name:'Engineer',is_active:true,created_at:'',updated_at:''}])
    vi.mocked(workspaceApi.emailInvitation).mockResolvedValue({id:'invite',email:'new@example.test',role:'MEMBER',created_at:'',expires_at:'',revoked_at:null,accepted_at:null,delivery_state:'PREVIEW'})
    const user=userEvent.setup()
    renderTeams()
    await user.click(await screen.findByRole('button',{name:'Open Design Team'}))
    await user.click(await screen.findByRole('button',{name:'Manage team members'}))
    await user.click(within(await screen.findByRole('region', { name: 'Team roster' })).getByRole('button', { name: 'Add member' }))
    await user.selectOptions(screen.getByRole('combobox',{name:'Team to add member to'}),team.id)
    await user.click(screen.getByRole('button',{name:'Invite by email'}))
    const invite=within(screen.getByRole('dialog',{name:'Invite by email'}))
    expect(invite.getByRole('button',{name:'Send invitation'})).toBeDisabled()
    await user.type(invite.getByLabelText('Full name'),'Aditi New Hire')
    await user.type(invite.getByLabelText('Email address'),'new@example.test')
    await user.type(invite.getByLabelText('Mobile number'),'+91 98765 00004')
    await within(invite.getByRole('combobox',{name:'Designation'})).findByRole('option',{name:'Engineer'})
    await user.selectOptions(invite.getByRole('combobox',{name:'Designation'}),'designation-qa')
    await user.selectOptions(invite.getByRole('combobox',{name:/Role and privileges/}),'role-qa')
    await user.selectOptions(invite.getByRole('combobox',{name:/Direct reporting manager/}),'lead-user')
    expect(invite.getByText(/Reporting chain: Direct Lead.*Team Member/)).toBeInTheDocument()
    await user.click(invite.getByRole('button',{name:'Send invitation'}))
    await waitFor(()=>expect(workspaceApi.emailInvitation).toHaveBeenCalledWith(workspace.id,'new@example.test','MEMBER',team.id,
      {full_name:'Aditi New Hire',mobile:'+91 98765 00004',designation:'Engineer',designation_id:'designation-qa',custom_role_id:'role-qa',manager_user_id:'lead-user'}))
  }, 15000)

  it('manually links the selected team, catalog designation, privilege role and direct manager', async () => {
    const director = {...member, job_title:'Director', employee_id:'DIRECTOR-1'}
    const lead = {...member,id:'lead-member',user_id:'lead-user',email:'lead@example.test',full_name:'Direct Lead',manager_id:director.user_id,employee_id:'MANAGER-2',job_title:'Lead'}
    vi.mocked(workspaceApi.members).mockResolvedValue([director,lead])
    vi.mocked(workspaceApi.roles).mockResolvedValue([{id:'role-qa',workspace:workspace.id,name:'QA access',description:'',parent:null,parent_name:null,permissions:{comment_tasks:true},created_at:'',updated_at:''}])
    vi.mocked(workspaceApi.designations).mockResolvedValue([{id:'designation-qa',name:'Engineer',is_active:true,created_at:'',updated_at:''}])
    vi.mocked(workspaceApi.addMemberManually).mockResolvedValue({member,team_member:null,account_created:true,password_setup_email_sent:false})
    const user=userEvent.setup()
    renderTeams()
    await user.click(screen.getByRole('button',{name:'Add member'}))
    const wizard=within(await screen.findByRole('dialog',{name:'Add member manually'}))
    await user.type(wizard.getByLabelText('Full name'),'New Engineer')
    await user.type(wizard.getByLabelText('Email address'),'new@example.test')
    await user.type(wizard.getByLabelText('Mobile number'),'+91 98765 00004')
    const employeeId = wizard.getByRole('textbox', { name: 'Employee ID' })
    expect(employeeId).toBeRequired()
    await user.type(employeeId, '   ')
    await user.click(wizard.getByRole('button',{name:'Next'}))
    expect(wizard.getByRole('alert')).toHaveTextContent('Enter an employee ID.')
    await user.clear(employeeId)
    await user.type(employeeId, '  EMP-123  ')
    expect(wizard.getByRole('combobox',{name:/^Team/})).toHaveValue('')
    await user.selectOptions(wizard.getByRole('combobox',{name:/^Team/}),team.id)
    await user.click(wizard.getByRole('button',{name:'Next'}))
    const designation=wizard.getByRole('combobox',{name:'Designation'})
    await within(designation).findByRole('option',{name:'Engineer'})
    await user.selectOptions(designation,'designation-qa')
    await user.selectOptions(wizard.getByRole('combobox',{name:/Privilege role/}),'role-qa')
    await user.click(wizard.getByRole('button',{name:'Next'}))
    const managerSearch = wizard.getByRole('searchbox',{name:'Find a reporting manager'})
    await user.type(managerSearch,'no-such-manager')
    expect(wizard.getByText('No active members match this search.')).toBeVisible()
    await user.clear(managerSearch)
    await user.type(managerSearch,'MANAGER-2')
    const matches = within(wizard.getByRole('list',{name:'Matching reporting managers'}))
    await user.click(matches.getByRole('button',{name:/MANAGER-2/i}))
    expect(wizard.getByRole('combobox',{name:'Reporting manager'})).toHaveValue('lead-user')
    expect(wizard.getByLabelText('Manager designation')).toHaveValue('Lead')
    expect(wizard.getByText('R1')).toBeVisible()
    expect(wizard.getByText('R2')).toBeVisible()
    expect(workspaceApi.addMemberManually).not.toHaveBeenCalled()
    await user.click(wizard.getByRole('button',{name:'Add member'}))
    await waitFor(()=>expect(workspaceApi.addMemberManually).toHaveBeenCalledWith(workspace.id,expect.objectContaining({
      full_name:'New Engineer',email:'new@example.test',employee_id:'EMP-123',team_id:team.id,job_title:'Engineer',
      designation_id:'designation-qa',manager_user_id:'lead-user',custom_role_id:'role-qa',
    })))
  }, 20000)

  it('requires a selected Portfolio and submits a scoped viewer instead of a team membership', async () => {
    const lists = vi.spyOn(hierarchyApi, 'lists').mockResolvedValue([
      { id: 'web', space: 'product', folder: null, name: 'Web', position: 0 },
    ])
    const spaces = vi.spyOn(hierarchyApi, 'spaces').mockResolvedValue([{ id: 'product', name: 'Product', position: 0 }])
    const folders = vi.spyOn(hierarchyApi, 'folders').mockResolvedValue([])
    vi.mocked(workspaceApi.designations).mockResolvedValue([{id:'designation-qa',name:'Engineer',is_active:true,created_at:'',updated_at:''}])
    vi.mocked(workspaceApi.addMemberManually).mockResolvedValue({member,team_member:null,account_created:false,password_setup_email_sent:false})
    const user = userEvent.setup()
    try {
      renderTeams()
      await user.click(screen.getByRole('button', { name: 'Add member' }))
      const wizard = within(await screen.findByRole('dialog', { name: 'Add member manually' }))
      const scope = wizard.getByRole('combobox', { name: 'Access scope' })
      expect(scope).toHaveValue('WORKSPACE')
      expect(within(scope).getAllByRole('option').map(option => option.textContent)).toEqual(['Workspace', 'Portfolio', 'Project'])
      await user.selectOptions(scope, within(scope).getByRole('option', { name: 'Project' }))
      expect(wizard.getByRole('combobox', { name: 'Project' })).toBeVisible()
      await user.selectOptions(scope, 'PORTFOLIO')
      await user.click(wizard.getByRole('button', { name: 'Next' }))
      expect(wizard.getByRole('alert')).toHaveTextContent('Select an active portfolio')
      const portfolio = wizard.getByRole('combobox', { name: 'Portfolio' })
      await within(portfolio).findByRole('option', { name: 'Product / Web' })
      await user.selectOptions(portfolio, 'web')
      await user.type(wizard.getByRole('textbox', { name: 'Employee ID' }), 'SCOPED-1')
      await user.type(wizard.getByLabelText('Full name'), 'Scoped Viewer')
      await user.type(wizard.getByLabelText('Email address'), 'viewer@example.test')
      await user.type(wizard.getByLabelText('Mobile number'), '+91 98765 00004')
      await user.click(wizard.getByRole('button', { name: 'Next' }))
      expect(wizard.getByRole('combobox', { name: 'Workspace role' })).toBeDisabled()
      const designation = wizard.getByRole('combobox', { name: 'Designation' })
      await within(designation).findByRole('option', { name: 'Engineer' })
      await user.selectOptions(designation, 'designation-qa')
      await user.click(wizard.getByRole('button', { name: 'Next' }))
      await user.click(wizard.getByRole('button', { name: 'Add member' }))
      await waitFor(() => expect(workspaceApi.addMemberManually).toHaveBeenCalledWith(workspace.id,
        expect.objectContaining({ access_scope: 'PORTFOLIO', access_scope_id: 'web', role: 'MEMBER', team_id: null })))
    } finally {
      lists.mockRestore()
      spaces.mockRestore()
      folders.mockRestore()
    }
  }, 20000)

  it('locks Add member to the open team and submits its team ID', async () => {
    vi.mocked(workspaceApi.designations).mockResolvedValue([{id:'designation-qa',name:'Engineer',is_active:true,created_at:'',updated_at:''}])
    vi.mocked(workspaceApi.addMemberManually).mockResolvedValue({member,team_member:null,account_created:false,password_setup_email_sent:false})
    const user = userEvent.setup()
    renderTeams()
    await user.click(await screen.findByRole('button', { name: 'Open Design Team' }))
    await user.click(screen.getByRole('button', { name: 'Add member' }))
    const wizard = within(await screen.findByRole('dialog', { name: 'Add member manually' }))
    expect(wizard.getByRole('textbox', { name: 'Team' })).toHaveValue(team.name)
    expect(wizard.getByRole('textbox', { name: 'Team' })).toHaveAttribute('readonly')
    expect(wizard.queryByRole('combobox', { name: /^Team/ })).not.toBeInTheDocument()
    await user.type(wizard.getByRole('textbox', { name: 'Employee ID' }), 'TEAM-1')
    await user.type(wizard.getByLabelText('Full name'), 'New Engineer')
    await user.type(wizard.getByLabelText('Email address'), 'new@example.test')
    await user.type(wizard.getByLabelText('Mobile number'), '+91 98765 00004')
    await user.click(wizard.getByRole('button', { name: 'Next' }))
    const designation = wizard.getByRole('combobox', { name: 'Designation' })
    await within(designation).findByRole('option', { name: 'Engineer' })
    await user.selectOptions(designation, 'designation-qa')
    await user.click(wizard.getByRole('button', { name: 'Next' }))
    await user.click(wizard.getByRole('button', { name: 'Add member' }))
    await waitFor(() => expect(workspaceApi.addMemberManually).toHaveBeenCalledWith(workspace.id,
      expect.objectContaining({ email: 'new@example.test', team_id: team.id })))
  }, 15000)

  it('finds a child even when its parent was collapsed and keeps context only in hierarchy view', async () => {
    vi.mocked(workspaceApi.teams).mockResolvedValue([
      { ...team, child_team_count: 1 },
      { ...team, id: 'child-search', name: 'Platform', parent_id: team.id, parent_name: team.name, is_member: false },
    ])
    const user = userEvent.setup()
    renderTeams()
    await user.click(await screen.findByRole('button', { name: 'Collapse Design Team' }))
    expect(screen.queryByRole('button', { name: 'Open Platform' })).not.toBeInTheDocument()
    await user.type(screen.getByRole('searchbox', { name: 'Search teams' }), 'Platform')
    expect(screen.getByRole('button', { name: 'Open Design Team' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open Platform' })).toBeInTheDocument()
    const directory = within(screen.getByRole('region', { name: 'Team directory' }))
    await user.click(directory.getByText('View', { selector: 'summary' }))
    await user.click(directory.getByRole('button', { name: 'Cards' }))
    const cards = within(directory.getByRole('list', { name: 'Team cards' }))
    expect(cards.getByRole('button', { name: 'Open Platform' })).toBeVisible()
    expect(cards.queryByRole('button', { name: 'Open Design Team' })).not.toBeInTheDocument()
    await user.click(directory.getByText('View', { selector: 'summary' }))
    await user.click(directory.getByRole('button', { name: 'Tree' }))
    expect(directory.getByRole('list', { name: 'Team hierarchy' })).toBeVisible()
    await user.click(directory.getByText('View', { selector: 'summary' }))
    await user.click(directory.getByRole('button', { name: 'List' }))
    expect(screen.queryByRole('button', { name: 'Open Design Team' })).not.toBeInTheDocument()
    const list = within(screen.getByRole('table', { name: 'Teams list' }))
    for (const name of ['Team', 'Parent team', 'Members', 'Tasks', 'Subteams', 'Actions'])
      expect(list.getByRole('columnheader', { name })).toBeVisible()
    expect(list.getByRole('cell', { name: 'Design Team' })).toBeVisible()
    expect(list.getByRole('button', { name: 'Open Platform' })).toBeVisible()
  }, 15000)

  it('loads a member preview only when requested and opens a team roster from there', async () => {
    const user = userEvent.setup()
    renderTeams()
    const preview = await screen.findByRole('button', { name: 'Show members of Design Team' })
    expect(workspaceApi.teamMembers).not.toHaveBeenCalled()
    await user.click(preview)
    expect(await screen.findByText('Team Member')).toBeInTheDocument()
    expect(workspaceApi.teamMembers).toHaveBeenCalledWith(workspace.id, team.id)
    await user.click(screen.getByRole('button', { name: 'Open roster' }))
    expect(await screen.findByRole('region', { name: 'Team roster' })).toBeInTheDocument()
  }, 15000)

  it('closes the member inspector with Escape or its backdrop', async () => {
    const user = userEvent.setup()
    renderTeams()
    await user.click(screen.getByRole('button', { name: /All Members/ }))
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
    await user.click(screen.getByRole('button', { name: /All Members/ }))
    await user.click(await screen.findByRole('button', { name: /Team Member/ }))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Workspace reporting manager' }), manager.user_id)
    expect(workspaceApi.updateMember).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Save reporting line' }))
    expect(workspaceApi.updateMember).toHaveBeenCalledWith(workspace.id, member.id, { manager_id: manager.user_id, manager_agent_id: null })
    expect(workspaceApi.updateTeamMember).not.toHaveBeenCalled()
  })

  it('does not offer workspace manager edits to a member with team permissions only', async () => {
    vi.mocked(workspaceApi.members).mockResolvedValue([{ ...member, permission_overrides: { manage_teams: true } }])
    const user = userEvent.setup()
    renderTeams({ actingWorkspace: { ...workspace, role: 'MEMBER' } })
    await user.click(screen.getByRole('button', { name: /All Members/ }))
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
    await user.click(screen.getByRole('button', { name: /All Members/ }))
    expect(await screen.findByRole('button', { name: /Scout/ })).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: 'Filter by account type' })).not.toBeInTheDocument()
    await user.click(within(screen.getByRole('region', { name: 'All Members directory' })).getByRole('button', { name: 'Filters' }))
    const accountFilter = screen.getByRole('combobox', { name: 'Filter by account type' })
    await user.selectOptions(accountFilter, 'HUMAN')
    expect(screen.queryByRole('button', { name: /Scout/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Team Member' })).toBeInTheDocument()
    await user.selectOptions(accountFilter, 'AGENT')
    expect(screen.getByRole('button', { name: /Scout/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Team Member' })).not.toBeInTheDocument()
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

