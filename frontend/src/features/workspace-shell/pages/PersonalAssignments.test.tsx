import { render, screen, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import { http } from '../../../core/api/http'
import { assignmentRow, updatePersonalAssignment } from './PersonalAssignments'
import { homeApi, type Task } from '../../home/homeService'
import OverviewTaskViews from './OverviewTaskViews'

vi.mock('../../../core/api/http', () => ({ http: { patch: vi.fn() } }))
vi.mock('../../home/homeService', () => ({ homeApi: { overviewTaskViewPreference: vi.fn(), saveOverviewTaskViewPreference: vi.fn(), overviewAllTasks: vi.fn() } }))

const source = 'origin'
const workspace = { id: 'personal', name: "abc's Workspace", time_zone: 'UTC', role: 'OWNER' }
const shared = assignmentRow({
  id:'linked', title:'Linked assignment', workspace_id:source, workspace_name:'Origin workspace',
  status:'ASSIGNED', relationship:'ASSIGNED', can_update:true, assignee_details:[{ id:'abc', name:'abc' }],
  status_options:[{code:'ASSIGNED',name:'Assigned',position:0,color:'#777777',category:'NOT_STARTED'}, {code:'IN_PROGRESS',name:'In Progress',position:1,color:'#3344aa',category:'ACTIVE'}],
},workspace.id)
const local:Task = { ...shared, id:'local', title:'Local task', linked_assignment:undefined }
const readOnly:Task = { ...shared, id:'readonly', title:'Accountable task', linked_assignment:{...shared.linked_assignment!,canUpdate:false,role:'ACCOUNTABLE'} }

describe('Inline workspace assignments', () => {
  it('uses the original workspace status patch for a source manager', async () => {
    vi.mocked(http.patch).mockResolvedValue({data:{status:'IN_PROGRESS'}})
    const task:Task={...shared,status:'IN_PROGRESS',linked_assignment:{...shared.linked_assignment!,asSourceManager:true}}
    await expect(updatePersonalAssignment(task)).resolves.toMatchObject({status:'IN_PROGRESS'})
    expect(http.patch).toHaveBeenLastCalledWith('/home/tasks/linked/',{status:'IN_PROGRESS'},{headers:{'X-Workspace-ID':source}})
  })
  it('renders local and linked tasks in the same table and updates the linked original', async () => {
    vi.mocked(homeApi.overviewTaskViewPreference).mockResolvedValue({scope:'WORKSPACE',configured:false,configuration:{}})
    vi.mocked(http.patch).mockResolvedValue({data:{status:'IN_PROGRESS'}})
    const user=userEvent.setup()
    const client=new QueryClient({defaultOptions:{queries:{retry:false}}})
    render(<QueryClientProvider client={client}><OverviewTaskViews workspaceId={workspace.id} userId="abc" workspaces={[workspace]}
      tasks={[local]} sharedTasks={[shared,readOnly]} loading={false} error={false} nextOffset={null}
      onLoadMore={vi.fn()} onOpenTask={vi.fn()} onUpdateTask={task=>void updatePersonalAssignment(task)} onCreateTask={vi.fn()}/></QueryClientProvider>)
    const table=await screen.findByRole('table')
    expect(within(table).getByRole('button',{name:'Local task'})).toBeVisible()
    expect(within(table).getByRole('button',{name:'Linked assignment'})).toBeVisible()
    expect(within(table).queryByText('Origin workspace')).not.toBeInTheDocument()
    expect(within(table).getByRole('button',{name:'Status for Accountable task'})).toBeDisabled()
    expect(screen.queryByText('Tasks from other workspaces')).not.toBeInTheDocument()
    await user.click(within(table).getByRole('button',{name:'Status for Linked assignment'}))
    await user.click(await screen.findByRole('button',{name:'In Progress'}))
    await waitFor(()=>expect(http.patch).toHaveBeenCalledWith('/home/tasks/linked/assigned-status/',{status:'IN_PROGRESS'},{headers:{'X-Workspace-ID':source}}))
  })
})
