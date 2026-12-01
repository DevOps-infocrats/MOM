import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import AgentOrgChart from './AgentOrgChart'
import { workspaceApi, type TeamAgent, type WorkspaceAgent } from './workspaceService'

vi.mock('./workspaceService',()=>({workspaceApi:{updateTeamAgent:vi.fn()}}))

const agent=(id:string,name:string):WorkspaceAgent=>({id,workspace_id:'workspace-1',name,description:'',kind:'GENERAL',state:'ACTIVE',capabilities:[],created_by_id:null,created_at:'2026-11-29T00:00:00Z',updated_at:'2026-11-29T00:00:00Z'})
const manager:TeamAgent={id:'membership-1',agent_id:'agent-1',agent_name:'Planner',agent_kind:'PROJECT_MANAGER',agent_state:'ACTIVE',manager_agent_id:null,manager_name:null,added_at:'2026-11-29T00:00:00Z'}
const report:TeamAgent={id:'membership-2',agent_id:'agent-2',agent_name:'Scout',agent_kind:'RESEARCHER',agent_state:'ACTIVE',manager_agent_id:'agent-1',manager_name:'Planner',added_at:'2026-11-29T00:00:00Z'}

function renderChart(){const client=new QueryClient({defaultOptions:{queries:{retry:false}}});return render(<QueryClientProvider client={client}><AgentOrgChart workspaceId="workspace-1" teamId="team-1" agents={[agent('agent-1','Planner'),agent('agent-2','Scout')]} memberships={[manager,report]} canManage onOpen={()=>undefined}/></QueryClientProvider>)}

describe('Team agent chart',()=>{
 beforeEach(()=>vi.mocked(workspaceApi.updateTeamAgent).mockResolvedValue({...report,manager_agent_id:null}))
 it('renders the team agent hierarchy and updates its reporting link',async()=>{const user=userEvent.setup();renderChart();expect(screen.getByRole('button',{name:/Planner/})).toBeInTheDocument();expect(screen.getByRole('button',{name:/Scout/})).toBeInTheDocument();await user.selectOptions(screen.getByRole('combobox',{name:'Agent manager for Scout'}),'');await waitFor(()=>expect(workspaceApi.updateTeamAgent).toHaveBeenCalledWith('workspace-1','team-1','membership-2',{manager_agent_id:null,manager_member_id:null}))})
})
