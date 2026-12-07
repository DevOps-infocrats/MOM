import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import { homeApi, type Task } from '../home/homeService'
import { workspaceApi, type WorkspaceTeam } from './workspaceService'
import DeveloperTeams from './DeveloperTeams'

vi.mock('../home/homeService', () => ({homeApi: {tasksForWorkspace: vi.fn()}}))
vi.mock('./workspaceService', () => ({workspaceApi: {teams: vi.fn(), teamMembers: vi.fn()}}))

it('shows own-team and explicitly shared tasks, without requesting unrelated operations', async () => {
  const user = userEvent.setup()
  const task=(id:string,title:string,team_id:string,visible_collaboration_team_ids:string[]=[])=>({
    id,title,team_id,visible_collaboration_team_ids:visible_collaboration_team_ids,status:'TODO'
  }) as Task
  vi.mocked(workspaceApi.teams).mockResolvedValue([{id:'own',name:'Own team',description:''}] as WorkspaceTeam[])
  vi.mocked(workspaceApi.teamMembers).mockResolvedValue([])
  vi.mocked(homeApi.tasksForWorkspace).mockResolvedValue([
    task('mine','Own work','own'),task('shared','Shared work','other',['own']),
    task('direct','Unteamed direct task',''),task('unrelated','Other team task','other'),
  ])
  const open = vi.fn()
  const client = new QueryClient({defaultOptions:{queries:{retry:false}}})
  render(<QueryClientProvider client={client}><DeveloperTeams onOpenTask={open} workspace={{
    id:'assigned', name:'Assigned workspace', slug:'assigned', role:'MEMBER', work_role:'DEVELOPER',created_at:'',updated_at:''
  }}/></QueryClientProvider>)
  const buttons=within(await screen.findByRole('navigation',{name:'My teams'}))
  expect(await buttons.findByRole('button',{name:'Own team'})).toBeInTheDocument()
  expect(await screen.findByText('Own work')).toBeInTheDocument()
  expect(screen.queryByText('Other team task')).not.toBeInTheDocument()
  expect(screen.queryByText('Unteamed direct task')).not.toBeInTheDocument()
  await user.click(screen.getByRole('button',{name:'Shared work'}))
  expect(open).toHaveBeenCalledWith(expect.objectContaining({id:'shared'}))
  expect(workspaceApi.teamMembers).toHaveBeenCalledWith('assigned','own')
  expect(homeApi.tasksForWorkspace).toHaveBeenCalledWith('assigned')
})
