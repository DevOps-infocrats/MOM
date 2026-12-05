import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { PostBodyEditor } from './PostBodyEditor'

const member={id:'membership-1',workspace_id:'workspace-1',user_id:'user-1',email:'aarav@example.test',full_name:'Aarav Sharma',role:'MEMBER' as const,state:'ACTIVE' as const,joined_at:'2026-12-03T00:00:00Z'}
function Harness({onSelectedIds=vi.fn(),onMentionAll=vi.fn()}:{onSelectedIds?:(ids:string[])=>void;onMentionAll?:(value:boolean)=>void}){const [value,setValue]=useState(''),[ids,setIds]=useState<string[]>([]),[all,setAll]=useState(false);return <PostBodyEditor value={value} onChange={setValue} members={[member]} selectedIds={ids} onSelectedIds={ids=>{setIds(ids);onSelectedIds(ids)}} mentionAll={all} onMentionAll={value=>{setAll(value);onMentionAll(value)}}/>}

describe('PostBodyEditor mentions',()=>{
  it('searches workspace people and records the selected member id',async()=>{
    const user=userEvent.setup(),onSelectedIds=vi.fn()
    render(<Harness onSelectedIds={onSelectedIds}/> )
    await user.type(screen.getByRole('textbox',{name:'Post body'}),'Hello @Aa')
    await user.click(screen.getByRole('option',{name:/Aarav Sharma/}))
    expect(screen.getByRole('textbox',{name:'Post body'})).toHaveValue('Hello @Aarav Sharma ')
    expect(onSelectedIds).toHaveBeenCalledWith(['user-1'])
  })

  it('offers an explicit @all choice',async()=>{
    const user=userEvent.setup(),onMentionAll=vi.fn()
    render(<Harness onMentionAll={onMentionAll}/> )
    await user.type(screen.getByRole('textbox',{name:'Post body'}),'@')
    await user.click(screen.getByRole('option',{name:/@all/}))
    expect(onMentionAll).toHaveBeenCalledWith(true)
  })
})
