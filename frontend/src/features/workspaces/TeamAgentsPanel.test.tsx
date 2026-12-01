import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import TeamAgentsPanel from './TeamAgentsPanel'
import { workspaceApi, type WorkspaceAgent } from './workspaceService'

vi.mock('./workspaceService', () => ({
  workspaceApi: {
    agents: vi.fn(), createAgent: vi.fn(), updateAgent: vi.fn(), retireAgent: vi.fn(),
  },
}))

const agent:WorkspaceAgent={
  id:'agent-1',workspace_id:'workspace-1',name:'Scout',description:'Finds project context.',
  kind:'RESEARCHER',state:'ACTIVE',capabilities:['research','summarize'],created_by_id:'user-1',
  created_at:'2026-11-29T00:00:00Z',updated_at:'2026-11-29T00:00:00Z',
}

function renderPanel(){
  const client=new QueryClient({defaultOptions:{queries:{retry:false}}})
  return render(<QueryClientProvider client={client}><TeamAgentsPanel workspaceId="workspace-1" canManage/></QueryClientProvider>)
}

describe('Team agent management',()=>{
  beforeEach(()=>{
    vi.mocked(workspaceApi.agents).mockResolvedValue([])
    vi.mocked(workspaceApi.createAgent).mockResolvedValue(agent)
    vi.mocked(workspaceApi.updateAgent).mockResolvedValue(agent)
    vi.mocked(workspaceApi.retireAgent).mockResolvedValue({} as never)
  })

  it('creates an agent identity without implying task execution',async()=>{
    const user=userEvent.setup()
    renderPanel()
    await user.click(screen.getAllByRole('button',{name:'Create agent'})[0])
    await user.type(screen.getByLabelText('Agent name'),'Scout')
    await user.type(screen.getByLabelText('Description'),'Finds project context.')
    await user.type(screen.getByLabelText('Agent capabilities'),'research, summarize')
    expect(screen.getByText(/automated task execution still requires a configured runtime/i)).toBeInTheDocument()
    await user.click(within(screen.getByRole('dialog')).getByRole('button',{name:'Create agent'}))
    await waitFor(()=>expect(workspaceApi.createAgent).toHaveBeenCalledWith('workspace-1',{
      name:'Scout',description:'Finds project context.',kind:'GENERAL',capabilities:['research','summarize'],
    }))
  })

  it('pauses an active agent through the workspace API',async()=>{
    vi.mocked(workspaceApi.agents).mockResolvedValue([agent])
    const user=userEvent.setup()
    renderPanel()
    await user.click(await screen.findByRole('button',{name:'Pause'}))
    await waitFor(()=>expect(workspaceApi.updateAgent).toHaveBeenCalledWith('workspace-1','agent-1',{state:'PAUSED'}))
  })
})
