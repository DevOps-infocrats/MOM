import { fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import { workspaceApi, type WorkspaceMember } from '../workspaces/workspaceService'
import WorkspaceOwnership from './WorkspaceOwnership'

vi.mock('../workspaces/workspaceService', () => ({workspaceApi:{members:vi.fn(),setWorkspaceOwnerRole:vi.fn()}}))

const base = {workspace_id:'ws',role:'MEMBER',state:'ACTIVE',joined_at:''} as const
const person = (id:string,name:string,fields:Partial<WorkspaceMember>={}) => ({
  ...base,id,user_id:id,email:id+'@example.test',full_name:name,...fields,
})
const primary=person('primary','Original Owner',{role:'OWNER'})
const active=person('new','New Owner')
const scoped=person('scoped','Scoped User',{access_scope:'PORTFOLIO'})

describe('Workspace owner settings',()=>{
  it('keeps scoped users out and requires confirmation to add or remove an owner',async()=>{
    vi.mocked(workspaceApi.members).mockResolvedValue([primary,active,scoped])
    const update=vi.mocked(workspaceApi.setWorkspaceOwnerRole).mockImplementation(async (_workspace,_member,role)=>{
      const updated={...active,role}
      vi.mocked(workspaceApi.members).mockResolvedValue([primary,updated,scoped])
      return updated
    })
    const client=new QueryClient({defaultOptions:{queries:{retry:false}}})
    render(<QueryClientProvider client={client}><MemoryRouter><WorkspaceOwnership workspace={{
      id:'ws',name:'Delivery',slug:'delivery',role:'ADMIN',portal_admin:true,primary_owner_id:primary.user_id,created_at:'',updated_at:'',
    }}/></MemoryRouter></QueryClientProvider>)
    const owners=within(await screen.findByRole('region',{name:'Current workspace owners'}))
    expect(await owners.findByText('Primary owner')).toBeVisible()
    expect(owners.queryByRole('button',{name:/Original Owner/})).toBeNull()
    expect(screen.queryByRole('option',{name:/Scoped User/})).toBeNull()
    fireEvent.change(screen.getByLabelText('Active workspace member'),{target:{value:active.id}})
    fireEvent.click(screen.getByRole('button',{name:'Add owner'}))
    expect(update).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button',{name:'Confirm role change'}))
    expect(await owners.findByRole('button',{name:'Change New Owner to Member'})).toBeVisible()
    expect(update).toHaveBeenLastCalledWith('ws','new','OWNER')
    fireEvent.click(owners.getByRole('button',{name:'Change New Owner to Member'}))
    expect(update).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button',{name:'Confirm role change'}))
    expect(await screen.findByText('New Owner is now Member.')).toBeVisible()
    expect(update).toHaveBeenLastCalledWith('ws','new','MEMBER')
  })
})
