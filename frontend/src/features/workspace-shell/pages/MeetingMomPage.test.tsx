import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, expect, it, vi } from 'vitest'
import MeetingMomPage from './MeetingMomPage'
import { homeApi, type Meeting, type MeetingActionItem } from '../../home/homeService'

vi.mock('../../home/homeService', () => ({homeApi:{
  meetings:vi.fn(),teamsStatus:vi.fn(),tasks:vi.fn(),saveMeeting:vi.fn(),saveActionItem:vi.fn(),convertMeetingAction:vi.fn(),
}}))
vi.mock('../../workspaces/workspaceService', () => ({workspaceApi:{
  members:vi.fn(async()=>[{user_id:'member',email:'member@example.test',full_name:'Sample Teammate',state:'ACTIVE'}]),teams:vi.fn(async()=>[]),
}}))
vi.mock('../../project-planning/projectService', () => ({projectApi:{projects:vi.fn(async()=>({results:[],next_cursor:null}))}}))
vi.mock('./MeetingNotesEditor', () => ({default:()=>null}))
const created = {
  id:'meeting',owner_id:'owner',title:'Project review',starts_at:'2099-03-17T10:00:00Z',ends_at:'2099-03-17T10:45:00Z',
  participants:[],attendees:[],agenda_items:[],action_items:[],decisions:[],mom_status:'PREPARING',summary:'',notes:'',
} as unknown as Meeting
let records:Meeting[]=[]
function setup() {
  render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}>
    <MemoryRouter><MeetingMomPage workspaceId="ws" workspaceName="QA workspace" userId="owner" canPublish onOpenTask={vi.fn()}/></MemoryRouter>
  </QueryClientProvider>)
}
beforeEach(()=>{
  vi.clearAllMocks()
  records=[]
  if(!HTMLDialogElement.prototype.showModal)HTMLDialogElement.prototype.showModal=function(){this.setAttribute('open','')}
  if(!HTMLDialogElement.prototype.close)HTMLDialogElement.prototype.close=function(){this.removeAttribute('open')}
  vi.mocked(homeApi.meetings).mockImplementation(async()=>records)
  vi.mocked(homeApi.teamsStatus).mockResolvedValue({connected:false} as Awaited<ReturnType<typeof homeApi.teamsStatus>>)
  vi.mocked(homeApi.tasks).mockResolvedValue([])
  vi.mocked(homeApi.saveMeeting).mockImplementation(async payload=>{
    const row={...created,...payload}
    records=[row]
    return row
  })
})
it('validates the modal and saves structured attendees with a draft', async()=>{
  const user=userEvent.setup()
  setup()
  const empty=await screen.findByRole('heading',{name:'No meetings yet'})
  expect(empty).toBeInTheDocument()
  expect(screen.queryByText('Select a meeting to view its minutes')).not.toBeInTheDocument()
  await user.click(screen.getByRole('button',{name:'Create your first meeting'}))
  const dialog=within(screen.getByRole('dialog',{name:'New meeting'}))
  await user.click(dialog.getByRole('button',{name:'Create meeting'}))
  expect(await dialog.findByText('Enter a title.')).toBeInTheDocument()
  expect(homeApi.saveMeeting).not.toHaveBeenCalled()
  await user.type(dialog.getByLabelText('Title *'),'Project review')
  fireEvent.change(dialog.getByLabelText('Date *'),{target:{value:'2099-03-17'}})
  fireEvent.change(dialog.getByLabelText('Start time *'),{target:{value:'10:00'}})
  await user.selectOptions(dialog.getByLabelText('Duration'),'45')
  expect(dialog.getByText(/Ends/)).toBeInTheDocument()
  await user.type(dialog.getByLabelText('External email'),'wrong')
  await user.click(dialog.getByRole('button',{name:'Add email'}))
  expect(dialog.getByText('Enter a valid email address.')).toBeInTheDocument()
  await user.clear(dialog.getByLabelText('External email'))
  await user.type(dialog.getByLabelText('External email'),'guest@example.test')
  await user.click(dialog.getByRole('button',{name:'Add email'}))
  await user.selectOptions(dialog.getByRole('combobox',{name:'Role for guest@example.test'}),'OPTIONAL')
  await user.type(dialog.getByLabelText('Find a workspace member'),'Sample')
  await user.click(await dialog.findByRole('button',{name:'Sample Teammate'}))
  await user.click(dialog.getByRole('button',{name:'Save as draft'}))
  await waitFor(()=>expect(homeApi.saveMeeting).toHaveBeenCalledWith(expect.objectContaining({mom_status:'DRAFT',attendees:[expect.objectContaining({email:'guest@example.test',role:'OPTIONAL'}),expect.objectContaining({user_id:'member',role:'REQUIRED'})]})))
  expect(await screen.findByRole('heading',{name:'Project review'})).toBeInTheDocument()
  expect(screen.getByRole('button',{name:'Drafts'})).toHaveAttribute('aria-pressed','true')
})

it('shows a single selection prompt and converts an action item into a linked task', async()=>{
  const user=userEvent.setup()
  records=[created]
  const item={id:'action',title:'Send recap',state:'OPEN',assignees_detail:[],reviewers_detail:[],dependency_ids:[],priority:'NORMAL'} as unknown as MeetingActionItem
  vi.mocked(homeApi.saveActionItem).mockImplementation(async()=>{
    records=[{...created,action_items:[item]}]
    return item
  })
  vi.mocked(homeApi.convertMeetingAction).mockImplementation(async()=>{
    const linked={id:'task',title:'Send recap',status:'TODO',due_at:null,completed_at:null,progress_percent:0}
    const converted={...item,state:'CONVERTED' as const,task:'task',linked_task:linked}
    records=[{...created,action_items:[converted]}]
    return {action_item:converted,task:linked} as Awaited<ReturnType<typeof homeApi.convertMeetingAction>>
  })
  setup()
  expect(await screen.findByText('Select a meeting to view its minutes')).toBeInTheDocument()
  await user.click(screen.getByRole('button',{name:/Project review/}))
  await user.click(screen.getByRole('button',{name:'Action items'}))
  await user.type(screen.getByRole('textbox',{name:'Action item'}),'Send recap')
  await user.click(screen.getByRole('button',{name:'Add action item'}))
  await user.click(await screen.findByRole('button',{name:/^Create task$/}))
  expect(await screen.findByRole('button',{name:'Open task'})).toBeInTheDocument()
  expect(homeApi.convertMeetingAction).toHaveBeenCalledTimes(1)
})
