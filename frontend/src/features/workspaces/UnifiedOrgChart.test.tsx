import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import UnifiedOrgChart from './UnifiedOrgChart'
import { workspaceApi, type WorkspaceAgent, type WorkspaceMember } from './workspaceService'

vi.mock('./workspaceService',()=>({workspaceApi:{updateMember:vi.fn(),updateAgent:vi.fn()}}))

const person:WorkspaceMember={id:'membership-1',workspace_id:'workspace-1',user_id:'user-1',email:'person@example.test',full_name:'Person One',role:'MEMBER',state:'ACTIVE',manager_id:null,manager_agent_id:'agent-1',manager_agent_name:'Planner',joined_at:'2026-11-29T00:00:00Z'}
const agent:WorkspaceAgent={id:'agent-1',workspace_id:'workspace-1',name:'Planner',description:'',kind:'PROJECT_MANAGER',state:'ACTIVE',capabilities:[],manager_agent_id:null,manager_member_id:null,created_by_id:null,created_at:'2026-11-29T00:00:00Z',updated_at:'2026-11-29T00:00:00Z'}

function renderChart(showAgents=true){const client=new QueryClient({defaultOptions:{queries:{retry:false}}});return render(<QueryClientProvider client={client}><UnifiedOrgChart workspaceId="workspace-1" workspaceName="Workspace" people={[person]} agents={[agent]} canManage showPeople showAgents={showAgents} onSelectMember={()=>undefined} onOpenAgents={()=>undefined}/></QueryClientProvider>)}

describe('unified workspace org chart',()=>{
 beforeEach(()=>{vi.mocked(workspaceApi.updateMember).mockResolvedValue(person);vi.mocked(workspaceApi.updateAgent).mockResolvedValue(agent)})

 it('renders people and agents in one mixed reporting hierarchy',()=>{
  renderChart()
  expect(screen.getByText('Planner')).toBeInTheDocument()
  expect(screen.getByText('Person One')).toBeInTheDocument()
  expect(screen.getByRole('combobox',{name:'Manager for Person One'})).toHaveValue('agent:agent-1')
  expect(screen.getByText(/1 people · 1 agents/)).toBeInTheDocument()
 })

 it('updates a person manager to an AI agent through the workspace API',async()=>{
  const user=userEvent.setup()
  renderChart()
  await user.selectOptions(screen.getByRole('combobox',{name:'Manager for Person One'}),'')
  await waitFor(()=>expect(workspaceApi.updateMember).toHaveBeenCalledWith('workspace-1','membership-1',{manager_id:null,manager_agent_id:null}))
 })

 it('shows mixed actors in the by-level layout',async()=>{
  const user=userEvent.setup()
  renderChart()
  await user.click(screen.getByRole('button',{name:'By levels'}))
  expect(screen.getByText('Level 1')).toBeInTheDocument()
  expect(screen.getByText('Level 2')).toBeInTheDocument()
 })

 it('preserves a person to agent reporting reference when agent cards are hidden',()=>{
  renderChart(false)
  expect(screen.queryByText('Planner')).not.toBeInTheDocument()
  expect(screen.getByText(/Reports to Planner · AI agent \(hidden by filter\)/)).toBeInTheDocument()
  expect(screen.getByRole('combobox',{name:'Manager for Person One'})).toHaveValue('agent:agent-1')
 })
})
