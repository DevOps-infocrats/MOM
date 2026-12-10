import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { http } from '../../core/api/http'
import WatchersPanel from './WatchersPanel'

vi.mock('../../core/api/http',()=>({http:{get:vi.fn(),post:vi.fn(),patch:vi.fn(),delete:vi.fn()},getApiError:(_:unknown,message:string)=>message}))
vi.mock('./workspaceService',()=>({workspaceApi:{members:async()=>[{id:'member',full_name:'Alex Member',state:'ACTIVE'}]}}))

it('adds a portfolio watcher with view access by default and then revokes the grant',async()=>{
  const user=userEvent.setup()
  const grants:{id:string;scope:string;mode:string;member_name:string;target_name:string}[]=[]
  vi.mocked(http.get).mockImplementation(async (url:string)=>{
    if(url.endsWith('/targets/'))return {data:[{id:'portfolio',name:'Release',context:'Delivery'}]}
    if(url.endsWith('/watchers/'))return {data:[...grants]}
    return {data:{results:[],next_offset:null}}
  })
  vi.mocked(http.post).mockImplementation(async()=>{
    grants.push({id:'grant',scope:'PORTFOLIO',mode:'VIEW',member_name:'Alex Member',target_name:'Release'})
    return {data:grants[0]}
  })
  vi.mocked(http.delete).mockImplementation(async()=>{grants.length=0;return {status:204}})
  const client=new QueryClient({defaultOptions:{queries:{retry:false}}})
  render(<QueryClientProvider client={client}><WatchersPanel workspaceId="ws" canManage/></QueryClientProvider>)
  await user.click(screen.getByRole('button',{name:'Add watcher'}))
  const form=within(screen.getByRole('form',{name:'Add watcher'}))
  await form.findByRole('option',{name:'Alex Member'})
  await user.selectOptions(form.getByLabelText('Member'),'member')
  await user.selectOptions(form.getByLabelText('Scope'),'PORTFOLIO')
  await form.findByRole('option',{name:'Delivery / Release'})
  await user.selectOptions(form.getByLabelText('Portfolio'),'portfolio')
  expect(form.getByLabelText('Access')).toHaveValue('VIEW')
  await user.click(form.getByRole('button',{name:'Save watcher'}))
  expect(await screen.findByText('Portfolio: Release · View only')).toBeVisible()
  expect(http.post).toHaveBeenCalledWith('/workspaces/ws/watchers/',{member_id:'member',target_id:'portfolio',scope:'PORTFOLIO',mode:'VIEW'},expect.anything())
  await user.click(screen.getByRole('button',{name:'Revoke'}))
  await user.click(screen.getByRole('button',{name:'Confirm revoke'}))
  await waitFor(()=>expect(screen.queryByText('Alex Member')).not.toBeInTheDocument())
  expect(http.delete).toHaveBeenCalledWith('/workspaces/ws/watchers/grant/',expect.anything())
})

it('opens watched work for a member without showing administrative or edit controls',async()=>{
  const user=userEvent.setup()
  const task={id:'item',title:'Watch release',status:'TODO',portfolio:'Release'}
  vi.mocked(http.get).mockImplementation(async(url:string)=>url.endsWith('/watching/')
    ? {data:{results:[task],next_offset:null}}
    : {data:{...task,description:'Read this',can_manage:false,status_options:[],checkpoints:[{id:'c',title:'Verify',weight_percent:100,is_completed:false}]}})
  const client=new QueryClient({defaultOptions:{queries:{retry:false}}})
  render(<QueryClientProvider client={client}><WatchersPanel workspaceId="ws"/></QueryClientProvider>)
  expect(screen.queryByRole('button',{name:'Add watcher'})).not.toBeInTheDocument()
  await user.click(await screen.findByRole('button',{name:'Open Watch release'}))
  expect(await screen.findByText('Read this')).toBeVisible()
  expect(screen.queryByRole('button',{name:'Edit task'})).not.toBeInTheDocument()
  expect(screen.getByRole('checkbox',{name:'Verify (100%)'})).toBeDisabled()
})

it('offers the current Workspace as a target without requiring task or portfolio search',async()=>{
  const user=userEvent.setup()
  vi.mocked(http.get).mockImplementation(async(url:string)=>url.endsWith('/targets/')
    ? {data:[{id:'ws',name:'Delivery workspace',context:'Current workspace'}]}
    : url.endsWith('/watchers/')?{data:[]}:{data:{results:[],next_offset:null}})
  vi.mocked(http.post).mockResolvedValue({data:{}})
  const client=new QueryClient({defaultOptions:{queries:{retry:false}}})
  render(<QueryClientProvider client={client}><WatchersPanel workspaceId="ws" canManage/></QueryClientProvider>)
  await user.click(screen.getByRole('button',{name:'Add watcher'}))
  const form=within(screen.getByRole('form',{name:'Add watcher'}))
  await user.selectOptions(form.getByLabelText('Scope'),'WORKSPACE')
  await form.findByRole('option',{name:'Current workspace / Delivery workspace'})
  await form.findByRole('option',{name:'Alex Member'})
  await user.selectOptions(form.getByLabelText('Workspace'),'ws')
  await user.selectOptions(form.getByLabelText('Member'),'member')
  expect(form.queryByPlaceholderText(/Search by/)).not.toBeInTheDocument()
  expect(form.getByText(/Excludes private and Project Planner work/)).toBeVisible()
  await user.click(form.getByRole('button',{name:'Save watcher'}))
  expect(http.post).toHaveBeenCalledWith('/workspaces/ws/watchers/',{member_id:'member',target_id:'ws',scope:'WORKSPACE',mode:'VIEW'},expect.anything())
})
