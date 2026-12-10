import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { DeveloperTaskDetails } from './DeveloperTasks'
import type { Task } from '../../home/homeService'

const task:Task={id:'link',title:'Update release',status:'ASSIGNED',description:'',due_at:null,parent:null,subtasks:[],priority:'NORMAL',assignee_ids:['abc'],available_statuses:[
  {code:'ASSIGNED',name:'Assigned',category:'NOT_STARTED',color:'#778888',position:0},
  {code:'IN_PROGRESS',name:'In Progress',category:'ACTIVE',color:'#334488',position:1},
]}
describe('Developer assigned task detail',()=>{
  it('allows the assigned user to pick the next status',async()=>{
    const user=userEvent.setup(), onStatusChange=vi.fn()
    render(<DeveloperTaskDetails task={task} dark={false} onClose={vi.fn()} onStatusChange={onStatusChange}/>)
    await user.click(within(screen.getByRole('dialog')).getByRole('button',{name:'Status for Update release'}))
    await user.click(screen.getByRole('button',{name:'In Progress'}))
    expect(onStatusChange).toHaveBeenCalledWith('IN_PROGRESS')
  })
  it('renders status read-only without assignee permission',()=>{
    render(<DeveloperTaskDetails task={task} dark={false} onClose={vi.fn()}/>)
    expect(screen.queryByRole('button',{name:'Status for Update release'})).not.toBeInTheDocument()
    expect(screen.getByText('READ-ONLY TASK')).toBeVisible()
  })
})
