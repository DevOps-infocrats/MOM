import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { http } from '../../../core/api/http'
import type { Workspace } from '../../workspaces/workspaceService'
import WorkspaceSearch, { parseWorkspaceSearch } from './WorkspaceSearch'

vi.mock('../../../core/api/http',()=>({http:{get:vi.fn()}}))
const workspaces = ['Acme','Delivery'].map((name,index)=>({id:String(index),name,slug:name,role:'MEMBER',created_at:'',updated_at:''} as Workspace))
const hit={kind:'task' as const,id:'work',name:'Prepare the rollout',context:'Launch'}
function show(){
  const open=vi.fn()
  render(<QueryClientProvider client={new QueryClient()}>
    <WorkspaceSearch workspaces={workspaces} workspaceId="0" userId="person" navigationKey="one" onOpen={open}/>
  </QueryClientProvider>)
  return open
}
describe('Workday header search',()=>{
  beforeEach(()=>vi.clearAllMocks())
  it('waits for Enter for plain text, then opens a result',async()=>{
    vi.mocked(http.get).mockResolvedValue({data:{results:[hit]}})
    const open=show()
    const user=userEvent.setup()
    const input=screen.getByRole('combobox',{name:'Search workspace'})
    await user.type(input,'rollout')
    expect(http.get).not.toHaveBeenCalled()
    expect(screen.queryByText('Ctrl K')).not.toBeInTheDocument()
    await user.keyboard('{Enter}')
    const result=await screen.findByRole('option',{name:/Prepare the rollout/})
    expect(http.get).toHaveBeenCalledWith('/home/search/',expect.objectContaining({params:{kind:'all',q:'rollout'}}))
    await user.click(result)
    expect(open).toHaveBeenCalledWith(hit,'0')
  })
  it('offers workspace suggestions, narrows to a space, and submits with the icon',async()=>{
    vi.mocked(http.get).mockImplementation(async (_url,config)=>({data:{results:(config?.params as {kind?:string}|undefined)?.kind==='space'?
      [{kind:'space',id:'launch',name:'Launch',context:'Delivery'}]:[hit]}}))
    const open=show()
    const user=userEvent.setup()
    const input=screen.getByRole('combobox',{name:'Search workspace'})
    await user.type(input,'workspace: deli')
    await user.click(screen.getByRole('option',{name:/Delivery/}))
    expect(input).toHaveValue('space:')
    await user.click(await screen.findByRole('option',{name:/Launch/}))
    expect(input).toHaveValue('task:')
    await user.type(input,'rollout')
    await user.click(screen.getByRole('button',{name:'Run search'}))
    await user.click(await screen.findByRole('option',{name:/Prepare the rollout/}))
    expect(http.get).toHaveBeenCalledWith('/home/search/',expect.objectContaining({
      headers:{'X-Workspace-ID':'1'},params:{kind:'task',q:'rollout',space:'launch'},
    }))
    expect(open).toHaveBeenCalledWith(hit,'1')
    expect(parseWorkspaceSearch('taks: release')).toEqual({kind:'task',term:'release'})
  })
})
