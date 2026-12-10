import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import RoleMaster from './RoleMaster'
import { workspaceApi, type Workspace, type WorkspaceRole } from './workspaceService'

vi.mock('./workspaceService',()=>({workspaceApi:{roles:vi.fn(),createRole:vi.fn(),updateRole:vi.fn(),deleteRole:vi.fn()}}))
const workspace:Workspace={id:'ws',name:'Workboard',slug:'workboard',role:'OWNER',created_at:'',updated_at:''}
const builtIn:WorkspaceRole={id:'management',workspace:'ws',name:'Management',description:'Workspace management',
  parent:null,parent_name:null,preset:'MANAGEMENT',permissions:{manage_members:true},created_at:'',updated_at:''}
const custom:WorkspaceRole={...builtIn,id:'lead',name:'Team Lead',description:'Custom team lead',preset:null,permissions:{manage_teams:true}}

function open(ws=workspace){
  const client=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}})
  render(<QueryClientProvider client={client}><RoleMaster workspace={ws}/></QueryClientProvider>)
}

describe('Role Master',()=>{
  beforeEach(()=>{
    vi.clearAllMocks()
    vi.mocked(workspaceApi.roles).mockResolvedValue([builtIn,custom])
  })
  it('keeps Save outside the permission scroller and resets scroll when switching sections',async()=>{
    open()
    fireEvent.click(await screen.findByRole('button',{name:/Team Lead/}))
    const list=screen.getByRole('region',{name:'Scrollable permissions'})
    const nav=screen.getByRole('navigation',{name:'Permission modules'})
    expect(within(list).queryByRole('button',{name:'Save changes'})).not.toBeInTheDocument()
    list.scrollTop=180
    fireEvent.click(within(nav).getByRole('button',{name:/Sidebar visibility/}))
    expect(list.scrollTop).toBe(0)
    expect(within(list).getByRole('checkbox',{name:'Allow Show Inbox'})).toBeChecked()
    expect(within(list).queryByRole('checkbox',{name:'Allow Inbox access'})).not.toBeInTheDocument()
    fireEvent.click(within(list).getByRole('checkbox',{name:'Allow Show Inbox'}))
    expect(screen.getByRole('button',{name:'Save changes'})).toBeEnabled()
    fireEvent.click(screen.getByRole('button',{name:'Discard edits'}))
    expect(within(list).getByRole('checkbox',{name:'Allow Show Inbox'})).toBeChecked()
  })
  it('shows built-in policies without exposing edit or delete controls',async()=>{
    open()
    expect(screen.queryByRole('form',{name:'Role privileges'})).not.toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button',{name:/Management/}))
    const form=await screen.findByRole('form',{name:'Role privileges'})
    expect(within(form).getByText(/The built-in role scope stays fixed/)).toBeInTheDocument()
    expect(within(form).queryByRole('button',{name:'Delete role'})).not.toBeInTheDocument()
    expect(within(form).getByRole('checkbox',{name:'Allow Members'})).toBeDisabled()
  })
  it('saves safe built-in visibility and Performance Insights without changing protected grants',async()=>{
    open()
    vi.mocked(workspaceApi.updateRole).mockResolvedValue({...builtIn,permissions:{manage_members:true,show_inbox:false,view_delivery_insights:true}})
    fireEvent.click(await screen.findByRole('button',{name:/Management/}))
    fireEvent.click(screen.getByRole('checkbox',{name:'Allow Show Inbox'}))
    fireEvent.click(screen.getByRole('checkbox',{name:'Allow View Performance Insights'}))
    fireEvent.click(screen.getByRole('button',{name:'Save changes'}))
    await waitFor(()=>expect(workspaceApi.updateRole).toHaveBeenCalledWith('ws','management',{
      permissions:{show_inbox:false,view_delivery_insights:true},
    }))
  })
  it('edits custom role overrides with explicit allow, deny and inherit',async()=>{
    open()
    vi.mocked(workspaceApi.updateRole).mockResolvedValue({...custom,permissions:{manage_teams:false}})
    fireEvent.click(await screen.findByRole('button',{name:/Team Lead/}))
    expect(screen.getByRole('checkbox',{name:'Allow Teams'})).toBeChecked()
    fireEvent.click(screen.getByRole('button',{name:'Inherit Teams'}))
    expect(screen.getByRole('checkbox',{name:'Allow Teams'})).not.toBeChecked()
    fireEvent.click(screen.getByRole('checkbox',{name:'Allow Teams'}))
    fireEvent.click(screen.getByRole('checkbox',{name:'Allow Teams'}))
    fireEvent.click(screen.getByRole('button',{name:'Save changes'}))
    await waitFor(()=>expect(workspaceApi.updateRole).toHaveBeenCalledWith('ws','lead',expect.objectContaining({permissions:{manage_teams:false}})))
    expect(await screen.findByText('Role saved.')).toBeInTheDocument()
  })
  it('grants View Performance Insights without granting Manage Performance Insights',async()=>{
    open()
    vi.mocked(workspaceApi.updateRole).mockResolvedValue({...custom,permissions:{manage_teams:true,view_delivery_insights:true}})
    fireEvent.click(await screen.findByRole('button',{name:/Team Lead/}))
    const view=screen.getByRole('checkbox',{name:'Allow View Performance Insights'})
    const manage=screen.getByRole('checkbox',{name:'Allow Manage Performance Insights'})
    expect(view).not.toBeChecked()
    expect(manage).not.toBeChecked()
    fireEvent.click(view)
    expect(view).toBeChecked()
    expect(manage).not.toBeChecked()
    fireEvent.click(screen.getByRole('button',{name:'Save changes'}))
    await waitFor(()=>expect(workspaceApi.updateRole).toHaveBeenCalledWith('ws','lead',expect.objectContaining({
      permissions:{manage_teams:true,view_delivery_insights:true},
    })))
  })
  it('searches roles and privileges without changing hidden privilege values',async()=>{
    open()
    await screen.findByRole('button',{name:/Management/})
    fireEvent.change(screen.getByRole('searchbox',{name:'Search roles'}),{target:{value:'team lead'}})
    expect(screen.queryByRole('button',{name:/Management/})).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button',{name:/Team Lead/}))
    fireEvent.change(screen.getByRole('searchbox',{name:'Search privileges'}),{target:{value:'invitation'}})
    expect(screen.getByRole('checkbox',{name:'Allow Members'})).toBeInTheDocument()
    expect(screen.queryByRole('checkbox',{name:'Allow Teams'})).not.toBeInTheDocument()
    vi.mocked(workspaceApi.updateRole).mockResolvedValue({...custom,permissions:{manage_teams:true,manage_members:true}})
    fireEvent.click(screen.getByRole('checkbox',{name:'Allow Members'}))
    fireEvent.click(screen.getByRole('button',{name:'Save changes'}))
    await waitFor(()=>expect(workspaceApi.updateRole).toHaveBeenCalledWith('ws','lead',expect.objectContaining({
      permissions:{manage_teams:true,manage_members:true},
    })))
  })
  it('protects unsaved edits when returning to the role directory',async()=>{
    open()
    fireEvent.click(await screen.findByRole('button',{name:/Team Lead/}))
    fireEvent.click(screen.getByRole('checkbox',{name:'Allow Teams'}))
    fireEvent.click(screen.getByRole('button',{name:'Back to roles'}))
    expect(screen.getByRole('group',{name:'Unsaved role changes'})).toBeVisible()
    fireEvent.click(screen.getByRole('button',{name:'Keep editing'}))
    expect(screen.getByRole('checkbox',{name:'Allow Teams'})).not.toBeChecked()
    fireEvent.click(screen.getByRole('button',{name:'Back to roles'}))
    fireEvent.click(screen.getByRole('button',{name:'Discard changes'}))
    expect(screen.getByRole('searchbox',{name:'Search roles'})).toBeVisible()
    expect(workspaceApi.updateRole).not.toHaveBeenCalled()
  })
  it('creates a custom role with a permitted parent and no preset inheritance',async()=>{
    open()
    vi.mocked(workspaceApi.createRole).mockResolvedValue({...custom,id:'new-role',name:'Release reviewer'})
    await screen.findByRole('button',{name:/Team Lead/})
    fireEvent.click(screen.getByRole('button',{name:'New Role'}))
    fireEvent.change(screen.getByRole('textbox',{name:'Role name'}),{target:{value:'Release reviewer'}})
    const parent=screen.getByRole('combobox',{name:'Parent role'})
    expect(within(parent).queryByRole('option',{name:'Management'})).not.toBeInTheDocument()
    fireEvent.change(parent,{target:{value:'lead'}})
    fireEvent.click(screen.getByRole('button',{name:'Create role'}))
    await waitFor(()=>expect(workspaceApi.createRole).toHaveBeenCalledWith('ws',{name:'Release reviewer',description:'',parent:'lead',permissions:{}}))
  })
  it('requires explicit confirmation before deleting a custom role',async()=>{
    open()
    vi.mocked(workspaceApi.deleteRole).mockResolvedValue({} as never)
    fireEvent.click(await screen.findByRole('button',{name:/Team Lead/}))
    fireEvent.click(screen.getByRole('button',{name:'Delete role'}))
    expect(workspaceApi.deleteRole).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button',{name:'Confirm delete'}))
    await waitFor(()=>expect(workspaceApi.deleteRole).toHaveBeenCalledWith('ws','lead'))
  })
  it('is read-only when the effective capability is denied',async()=>{
    open({...workspace, role:'ADMIN', effective_permissions:{manage_roles:false}})
    fireEvent.click(await screen.findByRole('button',{name:/Team Lead/}))
    expect(screen.getByText('You can view, but not edit, role permissions.')).toBeInTheDocument()
    expect(screen.queryByRole('button',{name:'New Role'})).not.toBeInTheDocument()
    expect(screen.queryByRole('button',{name:'Delete role'})).not.toBeInTheDocument()
  })
})
