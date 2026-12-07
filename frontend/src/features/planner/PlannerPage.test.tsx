import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import PlannerPage from './PlannerPage'
import { plannerApi, type PlanTask } from './plannerService'
import { localFormTime, monday } from './plannerDates'

vi.mock('./plannerService',()=>({plannerApi:{agenda:vi.fn(),queue:vi.fn(),create:vi.fn(),edit:vi.fn(),pin:vi.fn(),cancel:vi.fn(),task:vi.fn()}}))

const workspace={id:'planner-test',name:'Product',slug:'product',time_zone:'Asia/Kolkata',role:'MEMBER' as const,created_at:'',updated_at:''}
const ready:PlanTask={id:'task-ready',title:'Publish report',due_at:null,priority:'HIGH',readiness:'READY',timing:'LATER',
  estimate_minutes:null,planned_minutes:0,remaining_minutes:null,pinned:false}
const blocked={...ready,id:'task-blocked',title:'Blocked proof',readiness:'WAITING_DEPENDENCY'}
function mount(){
 const client=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}})
 return render(<QueryClientProvider client={client}><MemoryRouter><PlannerPage workspace={workspace} userId="me" onOpenTask={vi.fn()}/></MemoryRouter></QueryClientProvider>)
}

afterEach(cleanup)
beforeEach(()=>{
 vi.clearAllMocks()
 vi.mocked(plannerApi.agenda).mockImplementation(async (_,date,count)=>({
    time_zone:workspace.time_zone,today:date,
    days:Array.from({length:count},(_,index)=>{
       const stamp=new Date(date+'T00:00:00Z'); stamp.setUTCDate(stamp.getUTCDate()+index)
       const day=stamp.toISOString().slice(0,10)
       return {date:day,time_off:false,work_start:day+'T03:30:00Z',work_end:day+'T11:30:00Z',
         capacity_minutes:480,free_minutes:480,planned_minutes:0,meeting_minutes:0,free_slots:[{starts_at:day+'T03:30:00Z',ends_at:day+'T11:30:00Z'}],meetings:[],blocks:[]}
    }),
 }))
 vi.mocked(plannerApi.queue).mockResolvedValue({tasks:[ready,blocked],limited:false})
 Object.defineProperty(HTMLDialogElement.prototype,'showModal',{configurable:true,value:function(this:HTMLDialogElement){this.setAttribute('open','')}})
 Object.defineProperty(HTMLDialogElement.prototype,'close',{configurable:true,value:function(this:HTMLDialogElement){this.removeAttribute('open')}})
})

describe('personal Planner',()=>{
 it('shows blocked work without a schedule action, unknown estimates, and seven weekly days',async ()=>{
   const user=userEvent.setup()
   mount()
   const queue=await screen.findByRole('region',{name:'Task queue'})
   expect(await within(queue).findByText('No estimate')).toBeInTheDocument()
   expect(within(queue).getByText('Waiting on dependency')).toBeInTheDocument()
   expect(within(queue).queryByRole('button',{name:'Schedule Blocked proof'})).not.toBeInTheDocument()
   await user.click(screen.getByRole('button',{name:'This Week'}))
   expect(await screen.findAllByRole('button',{name:/View (Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)/})).toHaveLength(7)
   expect(plannerApi.agenda).toHaveBeenLastCalledWith(workspace.id,expect.any(String),7)
 })
 it('saves a task block without editing the task itself',async ()=>{
   const user=userEvent.setup()
   vi.mocked(plannerApi.create).mockResolvedValue({} as never)
   mount()
   await user.click(await screen.findByRole('button',{name:'Schedule Publish report'}))
   const dialog=screen.getByRole('dialog',{name:'Schedule task'})
   expect(within(dialog).getByText(/does not change the task deadline/i)).toBeInTheDocument()
   await user.click(within(dialog).getByRole('button',{name:'Save block'}))
   await waitFor(()=>expect(plannerApi.create).toHaveBeenCalledWith(workspace.id,expect.objectContaining({
      task_id:ready.id,local_start:expect.stringMatching(/T09:00$/),duration_minutes:30,client_request_id:expect.any(String)
   })))
   expect(await screen.findByText(/Work block saved/)).toBeInTheDocument()
 })
 it('preserves entered values on save errors',async ()=>{
   const user=userEvent.setup()
   vi.mocked(plannerApi.create).mockRejectedValue(new Error('conflict'))
   mount()
   await user.click(screen.getByRole('button',{name:'New focus block'}))
   const dialog=screen.getByRole('dialog',{name:'New focus block'})
   await user.type(within(dialog).getByLabelText('Focus block name'),'Research')
   await user.click(within(dialog).getByRole('button',{name:'Save block'}))
   expect(await within(dialog).findByRole('alert')).toHaveTextContent('Could not save this block')
   expect(within(dialog).getByLabelText('Focus block name')).toHaveValue('Research')
 })
 it('uses workspace-local dates and a Monday week boundary',()=>{
   expect(localFormTime('2026-12-07T20:30:00Z','Asia/Kolkata')).toBe('2026-12-08T02:00')
   expect(monday('2026-12-13')).toBe('2026-12-07')
 })
})
