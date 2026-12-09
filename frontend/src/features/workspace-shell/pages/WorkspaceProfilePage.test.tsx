import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { expect, it, vi } from 'vitest'
import WorkspaceProfilePage from './WorkspaceProfilePage'

const mocks = vi.hoisted(() => ({
  saveProfilePhone: vi.fn().mockResolvedValue(undefined),
  saveDisplayName: vi.fn(),
  user: {
    id: 'test-profile', full_name: 'Test Member', email: 'member@example.test',
    phone_number: '9876543210', verified_login_phone: '+919123456789',
    permissions: [], created_at: '2026-12-08',
  },
}))
vi.mock('../../auth/context/AuthContext', () => ({ useAuth: () => mocks }))

it('edits the profile phone without changing SMS sign-in', async () => {
  render(<MemoryRouter><WorkspaceProfilePage workspace={null} initials="TM" /></MemoryRouter>)
  fireEvent.click(screen.getByRole('button', { name: 'Edit phone number' }))
  const phone = screen.getByLabelText('Phone number on file')
  expect((phone as HTMLInputElement).value).toBe('9876543210')
  fireEvent.change(phone, { target: { value: '9999901234' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save number' }))
  expect(await screen.findByText('Phone number saved.')).toBeTruthy()
  expect(mocks.saveProfilePhone).toHaveBeenCalledWith('9999901234')
  expect(mocks.saveDisplayName).not.toHaveBeenCalled()
  expect(screen.getByText('Verified sign-in number: +919123456789')).toBeTruthy()
})
