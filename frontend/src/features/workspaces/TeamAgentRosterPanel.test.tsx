import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import TeamAgentRosterPanel from './TeamAgentRosterPanel'
import { workspaceApi, type TeamAgent, type WorkspaceAgent } from './workspaceService'

vi.mock('./workspaceService',()=>({workspaceApi:{agents:vi.fn(),teamAgents:vi.fn(),teamMembers:vi.fn(),addTeamAgent:vi.fn(),updateTeamAgent:vi.fn(),removeTeamAgent:vi.fn()}}))

const agent:WorkspaceAgent={id:'agent-1',workspace_id:'workspace-1',name:'Scout',description:'',kind:'RESEARCHER',state:'ACTIVE',capabilities:[],created_by_id:null,created_at:'2026-11-29T00:00:00Z',updated_at:'2026-11-29T00:00:00Z'}
const teammate:TeamAgent={id:'membership-agent-1',agent_id:'agent-1',agent_name:'Scout',agent_kind:'RESEARCHER',agent_state:'ACTIVE',manager_agent_id:null,manager_name:null,added_at:'2026-11-29T00:00:00Z'}
const manager:TeamAgent={...teammate,id:'membership-agent-2',agent_id:'agent-2',agent_name:'Planner',manager_agent_id:null}
function renderPanel({teamId='team-1',canManage=true,canView=true}:{teamId?:string|null;canManage?:boolean;canView?:boolean}={}){const client=new QueryClient({defaultOptions:{queries:{retry:false}}});return render(<QueryClientProvider client={client}><TeamAgentRosterPanel workspaceId="workspace-1" teamId={teamId} canManage={canManage} canView={canView}/></QueryClientProvider>)}

describe('Team agent roster',()=>{
 beforeEach(()=>{vi.mocked(workspaceApi.agents).mockResolvedValue([agent,{...agent,id:'agent-2',name:'Planner',kind:'PROJECT_MANAGER'}]);vi.mocked(workspaceApi.teamAgents).mockResolvedValue([teammate,manager]);vi.mocked(workspaceApi.teamMembers).mockResolvedValue([]);vi.mocked(workspaceApi.addTeamAgent).mockResolvedValue(teammate);vi.mocked(workspaceApi.updateTeamAgent).mockResolvedValue({...teammate,manager_agent_id:'agent-2'});vi.mocked(workspaceApi.removeTeamAgent).mockResolvedValue({} as never)})
 it('adds a selected active workspace agent to the team',async()=>{vi.mocked(workspaceApi.teamAgents).mockResolvedValueOnce([]);const user=userEvent.setup();renderPanel();await screen.findByRole('option',{name:/Scout/});await user.selectOptions(screen.getByRole('combobox',{name:'Choose active agent to add'}),'agent-1');await user.click(screen.getByRole('button',{name:'Add agent'}));await waitFor(()=>expect(workspaceApi.addTeamAgent).toHaveBeenCalledWith('workspace-1','team-1','agent-1'))})
 it('sets an agent reporting manager through its team membership',async()=>{const user=userEvent.setup();renderPanel();await user.selectOptions(await screen.findByRole('combobox',{name:'Manager for Scout'}),'agent-2');await waitFor(()=>expect(workspaceApi.updateTeamAgent).toHaveBeenCalledWith('workspace-1','team-1','membership-agent-1',{manager_agent_id:'agent-2',manager_member_id:null}))})
 it('allows an agent to report to an active human team member',async()=>{vi.mocked(workspaceApi.teamMembers).mockResolvedValue([{id:'membership-1',user_id:'user-1',email:'member@example.test',full_name:'Team Member',role:'MEMBER',state:'ACTIVE',manager_id:null,manager_name:null,added_at:'2026-11-29T00:00:00Z'}]);const user=userEvent.setup();renderPanel();await user.selectOptions(await screen.findByRole('combobox',{name:'Manager for Scout'}),'human:user-1');await waitFor(()=>expect(workspaceApi.updateTeamAgent).toHaveBeenCalledWith('workspace-1','team-1','membership-agent-1',{manager_agent_id:null,manager_member_id:'user-1'}))})
 it('removes an agent only from the selected team roster',async()=>{const user=userEvent.setup();renderPanel();await user.click(await screen.findByRole('button',{name:'Remove Scout from team'}));await waitFor(()=>expect(workspaceApi.removeTeamAgent).toHaveBeenCalledWith('workspace-1','team-1','agent-1'))})
 it('does not request a roster the current member cannot read',()=>{renderPanel({canManage:false,canView:false});expect(screen.getByText(/Join this team or ask a workspace admin/i)).toBeInTheDocument();expect(workspaceApi.teamAgents).not.toHaveBeenCalled()})
})
