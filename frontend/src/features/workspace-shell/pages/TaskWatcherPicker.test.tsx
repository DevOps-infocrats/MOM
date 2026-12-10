import { useState } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import TaskWatcherPicker, { type TaskWatcherMode, type TaskWatcherOptions } from './TaskWatcherPicker'

it('shows inherited names and keeps changes scoped to the current task', async()=>{
  const user=userEvent.setup()
  const onChange=vi.fn()
  const data:TaskWatcherOptions={available:true,options:[
    {member_id:'p', name:'Priya', sources:['Portfolio'], mode:'MANAGE'},
    {member_id:'a', name:'Alex', sources:[], mode:null}
  ]}
  function Form(){
    const [value,setValue]=useState<Record<string,TaskWatcherMode>>({})
    return <TaskWatcherPicker data={data} overrides={value} loading={false} error={false} retry={()=>{}} onChange={next=>{onChange(next);setValue(next)}}/>
  }
  render(<Form/>)
  await user.click(screen.getByText('Watchers · Priya'))
  expect(screen.getByText('From Portfolio')).toBeVisible()
  const priya=screen.getByRole('combobox',{name:'Watcher access for Priya'})
  expect(priya).toHaveValue('INHERIT')
  await user.selectOptions(priya,'EXCLUDE')
  expect(onChange).toHaveBeenLastCalledWith({p:'EXCLUDE'})
  await user.selectOptions(screen.getByRole('combobox',{name:'Member to add as watcher'}),'a')
  await user.click(screen.getByRole('button',{name:'Add watcher'}))
  expect(onChange).toHaveBeenLastCalledWith({p:'EXCLUDE',a:'VIEW'})
  expect(screen.getByText('Watchers · Alex')).toBeVisible()
  await user.selectOptions(priya,'INHERIT')
  expect(onChange).toHaveBeenLastCalledWith({a:'VIEW'})
})

it('lists parent watchers without selecting access for the subtask', async()=>{
  const user=userEvent.setup()
  const onChange=vi.fn()
  render(<TaskWatcherPicker data={{available:true,options:[{member_id:'p',name:'Parent watcher',sources:[],mode:null,parent_mode:'MANAGE'}]}} overrides={{}} onChange={onChange} loading={false} error={false} retry={()=>{}} />)
  await user.click(screen.getByText('Watchers · None · 1 on parent'))
  expect(screen.getByText('On parent task (Manage work)')).toBeVisible()
  expect(onChange).not.toHaveBeenCalled()
  await user.selectOptions(screen.getByRole('combobox',{name:'Watcher access for Parent watcher'}),'VIEW')
  expect(onChange).toHaveBeenCalledWith({p:'VIEW'})
})
