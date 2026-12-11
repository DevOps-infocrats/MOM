import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { http } from '../../core/api/http'
import BlockerRecipientsPanel from './BlockerRecipientsPanel'

vi.mock('../../core/api/http',()=>({http:{get:vi.fn(),post:vi.fn(),delete:vi.fn()},getApiError:(_:unknown,message:string)=>message}))

it('searches, adds and removes workspace blocker recipients, restoring the empty-list fallback',async()=>{
  const user=userEvent.setup()
  const alice={id:'alice',name:'Alice Member',available:true}
  const denise={id:'denise',name:'Denise Member',available:true}
  let added=false
  vi.mocked(http.get).mockImplementation(async()=>({data:{recipients:added?[alice]:[],candidates:added?[denise]:[alice,denise]}}))
  vi.mocked(http.post).mockImplementation(async()=>{added=true;return {data:alice}})
  vi.mocked(http.delete).mockImplementation(async()=>{added=false;return {status:204}})
  const client=new QueryClient({defaultOptions:{queries:{retry:false}}})
  render(<QueryClientProvider client={client}><BlockerRecipientsPanel workspaceId="ws" canManage/></QueryClientProvider>)
  const fallback=/tag any eligible workspace member/
  expect(await screen.findByText(fallback)).toBeVisible()
  await user.type(screen.getByRole('searchbox',{name:'Search members'}),'alice')
  expect(screen.queryByRole('option',{name:'Denise Member'})).not.toBeInTheDocument()
  await user.selectOptions(screen.getByLabelText('Member'),'alice')
  await user.click(screen.getByRole('button',{name:'Add recipient'}))
  const remove=await screen.findByRole('button',{name:'Remove Alice Member from blocker recipients'})
  expect(screen.queryByText(fallback)).not.toBeInTheDocument()
  expect(http.post).toHaveBeenCalledWith('/home/blocker-recipients/',{member_id:'alice'},{headers:{'X-Workspace-ID':'ws'}})
  await user.click(remove)
  expect(await screen.findByText(fallback)).toBeVisible()
  expect(http.delete).toHaveBeenCalledWith('/home/blocker-recipients/',{headers:{'X-Workspace-ID':'ws'},params:{member_id:'alice'}})
})
