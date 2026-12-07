import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ReportingManagerEditor, { availableManagers } from './ReportingManagerEditor'
import TeamRoster from './TeamRoster'
import type { TeamPerson } from './workspaceService'

afterEach(cleanup)

const actors = [
  { id:'lead', name:'Lead', managerId:'', active:true },
  { id:'person', name:'Employee', managerId:'', active:true },
  { id:'direct', name:'Direct report', managerId:'person', active:true },
  { id:'agent:bot', name:'Agent', managerId:'direct', active:true },
  { id:'inactive', name:'Inactive', managerId:'', active:false },
]

describe('Reporting and team management', () => {
  it('excludes inactive, self, and indirect reports across people and agents', () => {
    expect(availableManagers(actors, 'person').map(actor => actor.id)).toEqual(['lead'])
  })

  it('previews before saving and retains the draft when the server rejects it', async () => {
    const user = userEvent.setup()
    const save = vi.fn().mockRejectedValue({ response: { data: { manager_id: ['Manager is no longer active.'] } } })
    render(<ReportingManagerEditor scope="Workspace reporting manager" subjectName="Employee" subjectId="person" currentId="" currentName="" actors={actors} canEdit save={save}/>)
    const picker = screen.getByRole('combobox', {name:'Workspace reporting manager'})
    await user.selectOptions(picker, 'lead')
    expect(screen.getByText('Employee will report to', {exact:false})).toBeInTheDocument()
    expect(save).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', {name:'Save reporting line'}))
    expect(await screen.findByRole('alert')).toHaveTextContent('Manager is no longer active.')
    expect(picker).toHaveValue('lead')
    await user.click(screen.getByRole('button', {name:'Cancel'}))
    expect(picker).toHaveValue('')
  })

  const person:TeamPerson = { id:'alice', user_id:'alice', email:'alice@example.test', full_name:'Alice', state:'ACTIVE', role:'MEMBER', added_at:'' }
  const lead:TeamPerson = { ...person, id:'lead', user_id:'lead', email:'lead@example.test', full_name:'Lead', role:'ADMIN', manager_agent_id:'scout', manager_agent_name:'Scout' }

  it('shows roster members and counts agent-managed people correctly', async () => {
    const user = userEvent.setup()
    const remove = vi.fn().mockResolvedValue(undefined)
    render(<TeamRoster teamName="Delivery" people={[person, lead]} canManage busy={false} onRemove={remove} onSelect={vi.fn()} onAdd={vi.fn()} onChart={vi.fn()}/>)
    expect(screen.getByText('Scout')).toBeInTheDocument()
    await user.click(screen.getByRole('checkbox', {name:'No manager (1)'}))
    expect(screen.queryByText('Lead')).not.toBeInTheDocument()
    await user.type(screen.getByRole('textbox', {name:'Search team roster'}), 'somebody else')
    expect(screen.getByRole('status')).toHaveTextContent('No members match')
    await user.clear(screen.getByRole('textbox', {name:'Search team roster'}))
    await user.click(screen.getByRole('button', {name:'Remove Alice from team'}))
    expect(remove).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', {name:'Confirm removal'}))
    expect(remove).toHaveBeenCalledWith('alice')
  })

  it('shows reporting without write controls to a read-only viewer', () => {
    render(<TeamRoster teamName="Delivery" people={[lead]} canManage={false} busy={false} onRemove={vi.fn()} onSelect={vi.fn()} onAdd={vi.fn()} onChart={vi.fn()}/>)
    expect(screen.getByText('Scout')).toBeInTheDocument()
    expect(screen.queryByRole('button', {name:/add member|remove/i})).not.toBeInTheDocument()
  })
})
