import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import DesignationMaster, { DesignationField } from './DesignationMaster'
import { workspaceApi, type Workspace } from './workspaceService'

vi.mock('./workspaceService',()=>({workspaceApi:{designations:vi.fn(),createDesignation:vi.fn(),updateDesignation:vi.fn()}}))
const workspace:Workspace={id:'designations',slug:'test',name:'Product',role:'OWNER',created_at:'',updated_at:''}
const row={id:'engineer',name:'Engineer',is_active:true,created_at:'',updated_at:''}
const wrap=(child:React.ReactNode)=>render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}>{child}</QueryClientProvider>)

it('creates and archives a workspace designation',async()=>{
  const actor=userEvent.setup()
  vi.mocked(workspaceApi.designations).mockResolvedValue([row])
  vi.mocked(workspaceApi.createDesignation).mockResolvedValue(row)
  vi.mocked(workspaceApi.updateDesignation).mockResolvedValue({...row,is_active:false})
  wrap(<DesignationMaster workspace={workspace}/>)
  await actor.type(screen.getByLabelText('New designation'),'Engineer')
  await actor.click(screen.getByRole('button',{name:'Add designation'}))
  await waitFor(()=>expect(workspaceApi.createDesignation).toHaveBeenCalledWith(workspace.id,'Engineer'))
  await actor.click(await screen.findByRole('button',{name:'Archive Engineer'}))
  await waitFor(()=>expect(workspaceApi.updateDesignation).toHaveBeenCalledWith(workspace.id,row.id,{is_active:false}))
})

it('keeps legacy values readable and emits the chosen active catalog ID',async()=>{
  const actor=userEvent.setup()
  const changed=vi.fn()
  vi.mocked(workspaceApi.designations).mockResolvedValue([row])
  wrap(<DesignationField workspaceId={workspace.id} value="Legacy Specialist" onChange={changed}/>)
  const select=screen.getByRole('combobox',{name:'Designation'})
  expect(select).toHaveValue('legacy')
  expect(await screen.findByRole('option',{name:'Engineer'})).toBeInTheDocument()
  await actor.selectOptions(select,row.id)
  expect(changed).toHaveBeenCalledWith('Engineer',row.id)
})
