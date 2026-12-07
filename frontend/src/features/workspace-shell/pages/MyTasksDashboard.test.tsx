import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import type { Task } from '../../home/homeService'
import MyTasksDashboard from './MyTasksDashboard'

const task = (overrides: Partial<Task> = {}): Task => ({
  id: 'task-1', owner_id: 'user-1', created_at: '2026-11-27T09:00:00Z', updated_at: '2026-11-27T09:00:00Z',
  title: 'Prepare launch', description: '', status: 'TODO', priority: 'NORMAL', task_type: 'TASK',
  due_at: null, parent: null, assignee_ids: ['user-1'], subtasks: [], ...overrides,
})

function renderDashboard(tasks: Task[] = [task()]) {
  const noop = vi.fn()
  return render(<MemoryRouter><MyTasksDashboard
    userId="user-1" userName="Home Member" tasks={tasks} meetings={[]} spaces={[]} lists={[]}
    loading={false} error={false} meetingsLoading={false} meetingsError={false} hierarchyError={false}
    onRetry={noop} onRetryMeetings={noop} onRetryHierarchy={noop} onEdit={noop} onChange={noop}
    onArchive={noop} onShowAllTasks={noop}
  /></MemoryRouter>)
}

describe('My Tasks dashboard', () => {
  beforeEach(() => localStorage.clear())

  it('shows the four dashboard cards and opens card management', () => {
    renderDashboard()
    expect(screen.getByRole('heading', { name: 'Recents' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Agenda' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'My Work' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Assigned to me' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Manage cards' }))
    expect(screen.getByRole('dialog', { name: 'Manage cards' })).toBeInTheDocument()
  })

  it('persists hidden cards and restores the default card set', () => {
    renderDashboard()
    fireEvent.click(screen.getByRole('button', { name: 'Manage cards' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Agenda' }))
    expect(localStorage.getItem('my-tasks-dashboard-cards')).toContain('"agenda":false')
    fireEvent.click(screen.getByRole('button', { name: 'Reset cards' }))
    expect(localStorage.getItem('my-tasks-dashboard-cards')).toContain('"agenda":true')
  })

  it('filters the Assigned to me card by task title and closed state', () => {
    renderDashboard([
      task(),
      task({ id: 'task-2', title: 'Review brief', status: 'DONE', completed_at: '2026-11-27T10:00:00Z' }),
      task({ id: 'task-3', title: 'Unassigned work', assignee_ids: [] }),
    ])
    const assigned = screen.getByRole('region', { name: 'Assigned to me' })
    expect(within(assigned).getByRole('button', { name: 'Prepare launch' })).toBeInTheDocument()
    expect(within(assigned).queryByRole('button', { name: 'Review brief' })).not.toBeInTheDocument()
    fireEvent.click(within(assigned).getByRole('checkbox', { name: 'Closed' }))
    expect(within(assigned).getByRole('button', { name: 'Review brief' })).toBeInTheDocument()
    fireEvent.change(within(assigned).getByRole('textbox', { name: 'Search assigned tasks' }), { target: { value: 'review' } })
    expect(within(assigned).queryByRole('button', { name: 'Prepare launch' })).not.toBeInTheDocument()
    expect(within(assigned).getByRole('button', { name: 'Review brief' })).toBeInTheDocument()
  })

  it('switches My Work to Done and Agenda between list and calendar', () => {
    const dueTask = task({ id: 'task-due', title: 'Ship release', due_at: new Date().toISOString() })
    const doneTask = task({ id: 'task-done', title: 'Close milestone', status: 'DONE', completed_at: new Date().toISOString() })
    renderDashboard([dueTask, doneTask])
    fireEvent.click(screen.getByRole('tab', { name: 'Done' }))
    const workCard = screen.getByRole('region', { name: 'My Work' })
    expect(within(workCard).getByRole('button', { name: 'Close milestone' })).toBeInTheDocument()
    expect(within(workCard).queryByRole('button', { name: 'Ship release' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Agenda list view' }))
    expect(screen.getByRole('button', { name: 'Agenda calendar view' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByText('All day')).toBeInTheDocument()
  })
})
