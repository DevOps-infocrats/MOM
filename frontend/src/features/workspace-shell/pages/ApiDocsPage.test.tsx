import { fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import { http } from '../../../core/api/http'
import ApiDocsPage from './ApiDocsPage'

const reference = { workspace_id:'w1', endpoints:[
  { path:'/api/v1/integrations/tasks/', method:'GET', title:'List tasks', group:'Integrations', auth:'API key', scope:'tasks:read', params:[], example:{results:[]} },
  { path:'/api/v1/home/tasks/', method:'POST', title:'Create task', group:'Home', auth:'Session bearer', params:[] },
] }
const renderDocs = () => render(<QueryClientProvider client={new QueryClient()}><ApiDocsPage workspaceId="w1" workspaceName="Product" userId="u1"/></QueryClientProvider>)

it('filters the real reference by method and exposes the tester only on integration reads', async () => {
  const mock=vi.spyOn(http,'get').mockResolvedValue({data:reference})
  try {
    renderDocs()
    expect(await screen.findByRole('heading',{name:'List tasks'})).toBeVisible()
    expect(screen.getByText('Try a read-only request')).toBeVisible()
    fireEvent.change(screen.getByRole('combobox',{name:'HTTP method'}),{target:{value:'POST'}})
    expect(screen.getByRole('heading',{name:'Create task'})).toBeVisible()
    expect(screen.queryByText('Try a read-only request')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('checkbox',{name:'API key endpoints only'}))
    expect(screen.getByText('No matching endpoints.')).toBeVisible()
  } finally {mock.mockRestore()}
})

it('shows a new scoped key only until dismissed and requires confirmation for revocation', async () => {
  const row={id:1,label:'Reports',prefix:'wd_live_demo',scopes:['tasks:read'],created_by:'Owner',expires_at:'2026-12-31T00:00:00Z',last_used_at:null,state:'Active',can_rotate:true}
  const get=vi.spyOn(http,'get').mockImplementation(async url=>({data:url.includes('/keys/')?{keys:[row]}:reference}))
  const post=vi.spyOn(http,'post').mockResolvedValueOnce({data:{key:row,secret:'fake-test-key'}}).mockResolvedValueOnce({data:{key:{...row,state:'Revoked'}}})
  try {
    renderDocs()
    fireEvent.click(screen.getByRole('button',{name:'API keys'}))
    fireEvent.click(await screen.findByRole('button',{name:'Create API key'}))
    fireEvent.change(screen.getByRole('textbox',{name:'Key name'}),{target:{value:'Reports'}})
    fireEvent.click(screen.getByRole('button',{name:/^Create key$/}))
    expect(await screen.findByLabelText('New API key value')).toHaveValue('fake-test-key')
    fireEvent.click(screen.getByRole('button',{name:'Done'}))
    expect(screen.queryByLabelText('New API key value')).toBeNull()
    fireEvent.click(screen.getByRole('button',{name:'Revoke'}))
    expect(post).toHaveBeenCalledTimes(1)
    fireEvent.click(within(screen.getByRole('region',{name:'Confirm key change'})).getByRole('button',{name:'Confirm revoke'}))
    expect(await screen.findByText('Key revoked.')).toBeVisible()
    expect(post).toHaveBeenLastCalledWith('/api-docs/keys/1/revoke/',{}, {headers:{'X-Workspace-ID':'w1'}})
  } finally {get.mockRestore();post.mockRestore()}
})
