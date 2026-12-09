import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import WorkspaceSwitcher from './WorkspaceSwitcher'

const workspaces = [
  { id: 'first', name: 'Design workspace' },
  { id: 'second', name: 'Engineering workspace' },
]

describe('Workspace switcher', () => {
  it('shows the active workspace and switches via the dropdown', async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    const { rerender } = render(<WorkspaceSwitcher workspaces={workspaces} activeId="first" onSelect={onSelect}/>)
    const trigger = screen.getByRole('button', { name: 'Workspace selector: Design workspace' })
    await user.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    const panel = within(screen.getByRole('region', { name: 'Available workspaces' }))
    expect(panel.getByRole('button', { name: 'Design workspace' })).toHaveAttribute('aria-current', 'true')
    expect(panel.getByRole('button', { name: 'Design workspace' })).toHaveFocus()
    await user.click(panel.getByRole('button', { name: 'Engineering workspace' }))
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('second')
    expect(trigger).toHaveFocus()
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    rerender(<WorkspaceSwitcher workspaces={workspaces} activeId="second" onSelect={onSelect}/>)
    expect(screen.getByRole('button', { name: 'Workspace selector: Engineering workspace' })).toBeVisible()
  })

  it('reaches Add workspace with the keyboard and invokes the existing creation callback', async () => {
    const user = userEvent.setup()
    const onAdd = vi.fn()
    const onSelect = vi.fn()
    render(<WorkspaceSwitcher workspaces={workspaces} activeId="second" onSelect={onSelect} onAdd={onAdd}/>)
    const trigger = screen.getByRole('button', { name: /Workspace selector/ })
    trigger.focus()
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('button', { name: 'Design workspace' })).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('button', { name: 'Engineering workspace' })).toHaveFocus()
    await user.keyboard('{End}')
    expect(screen.getByRole('button', { name: 'Add workspace' })).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(onSelect).not.toHaveBeenCalled()
    expect(onAdd).toHaveBeenCalledOnce()
    expect(screen.queryByRole('region', { name: 'Available workspaces' })).not.toBeInTheDocument()
  })

  it('dismisses on Escape and outside click, and omits creation without permission', async () => {
    const user = userEvent.setup()
    render(<><WorkspaceSwitcher workspaces={workspaces} activeId="first" onSelect={vi.fn()}/><button type="button">Outside</button></>)
    const trigger = screen.getByRole('button', { name: /Workspace selector/ })
    await user.click(trigger)
    expect(screen.queryByRole('button', { name: 'Add workspace' })).not.toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(trigger).toHaveFocus()
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await user.click(trigger)
    await user.click(screen.getByRole('button', { name: 'Outside' }))
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByRole('button', { name: 'Outside' })).toHaveFocus()
  })

  it('allows users with creation access to add their first workspace from the same menu', async () => {
    const user = userEvent.setup()
    const onAdd = vi.fn()
    render(<WorkspaceSwitcher workspaces={[]} activeId="" onSelect={vi.fn()} onAdd={onAdd}/>)
    await user.click(screen.getByRole('button', { name: 'Workspace selector: No workspace' }))
    expect(screen.getByText('No workspaces yet.')).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Add workspace' }))
    expect(onAdd).toHaveBeenCalledOnce()
  })
})
