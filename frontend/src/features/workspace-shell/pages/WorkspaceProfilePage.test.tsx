import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { expect, it, vi } from 'vitest'
import WorkspaceProfilePage from './WorkspaceProfilePage'

const mocks = vi.hoisted(() => ({
  saveProfilePhone: vi.fn().mockResolvedValue(undefined),
  saveDisplayName: vi.fn(),
  requestSmsCode: vi.fn(),
  getLoginPhoneDeliveryStatus: vi.fn(),
  user: {
    id: 'test-profile', full_name: 'Test Member', email: 'member@example.test',
    phone_number: '9876543210', verified_login_phone: '+919123456789',
    permissions: [], created_at: '2026-12-08',
  },
}))
vi.mock('../../auth/services/authService', async importOriginal => ({
  ...await importOriginal<typeof import('../../auth/services/authService')>(),
  requestSmsCode: mocks.requestSmsCode,
  getLoginPhoneDeliveryStatus: mocks.getLoginPhoneDeliveryStatus,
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

it('keeps the verification form inside the SMS section and lets the user cancel it', () => {
  render(<MemoryRouter><WorkspaceProfilePage workspace={null} initials="TM" /></MemoryRouter>)
  const sms = within(screen.getByRole('region', { name: 'SMS sign-in' }))
  fireEvent.click(sms.getByRole('button', { name: 'Change sign-in mobile' }))
  expect(sms.getByRole('form', { name: 'Verify sign-in phone' })).toBeTruthy()
  expect(sms.getByLabelText('Current password')).toBeTruthy()
  const mobile = sms.getByLabelText('Mobile number') as HTMLInputElement
  expect(mobile.value).toBe('9876543210')
  fireEvent.change(mobile, { target: { value: '9123456780' } })
  expect(mobile.value).toBe('9123456780')

  fireEvent.click(sms.getByRole('button', { name: 'Cancel verification' }))
  expect(sms.queryByRole('form', { name: 'Verify sign-in phone' })).toBeNull()
  expect(sms.getByRole('button', { name: 'Change sign-in mobile' })).toBeTruthy()
})

it('leaves verification blank when there is no saved number', () => {
  const original = { ...mocks.user }
  try {
    mocks.user.phone_number = ''
    mocks.user.verified_login_phone = ''
    render(<MemoryRouter><WorkspaceProfilePage workspace={null} initials="TM" /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'Verify mobile number' }))
    expect((screen.getByLabelText('Mobile number') as HTMLInputElement).value).toBe('')
  } finally {
    Object.assign(mocks.user, original)
  }
})

it('shows an SMS send failure instead of prompting for a verification code', async () => {
  mocks.requestSmsCode.mockResolvedValueOnce({ challenge_id: 'test-challenge', resend_after: 60 })
  mocks.getLoginPhoneDeliveryStatus.mockResolvedValueOnce('failed')
  render(<MemoryRouter><WorkspaceProfilePage workspace={null} initials="TM" /></MemoryRouter>)
  fireEvent.click(screen.getByRole('button', { name: 'Change sign-in mobile' }))
  const form = within(screen.getByRole('form', { name: 'Verify sign-in phone' }))
  fireEvent.change(form.getByLabelText('Current password'), { target: { value: 'test-password' } })
  fireEvent.click(form.getByRole('button', { name: 'Send code' }))
  expect(await form.findByRole('alert')).toHaveTextContent('The SMS provider could not send your verification code')
  expect(form.queryByLabelText('Verification code')).not.toBeInTheDocument()
})

it('waits for provider acceptance before showing the verification step', async () => {
  mocks.requestSmsCode.mockResolvedValueOnce({ challenge_id: 'test-challenge', resend_after: 60 })
  mocks.getLoginPhoneDeliveryStatus.mockResolvedValueOnce('pending').mockResolvedValueOnce('accepted')
  render(<MemoryRouter><WorkspaceProfilePage workspace={null} initials="TM" /></MemoryRouter>)
  fireEvent.click(screen.getByRole('button', { name: 'Change sign-in mobile' }))
  const form = within(screen.getByRole('form', { name: 'Verify sign-in phone' }))
  fireEvent.change(form.getByLabelText('Current password'), { target: { value: 'test-password' } })
  fireEvent.click(form.getByRole('button', { name: 'Send code' }))
  expect(form.queryByLabelText('Verification code')).not.toBeInTheDocument()
  expect(await form.findByLabelText('Verification code', {}, { timeout: 3000 })).toBeVisible()
})
