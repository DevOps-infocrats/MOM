import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, expect, it, vi } from 'vitest'
import LoginPage from './LoginPage'

const mocks = vi.hoisted(() => ({
  login: vi.fn(),
  loginWithOtp: vi.fn().mockResolvedValue(undefined),
  requestSmsCode: vi.fn().mockResolvedValue({ challenge_id: 'challenge-1', resend_after: 60 }),
}))
vi.mock('../context/AuthContext', () => ({ useAuth: () => mocks }))
vi.mock('../services/authService', () => ({ requestSmsCode: mocks.requestSmsCode, verifyLoginPhone: vi.fn() }))

beforeEach(() => vi.clearAllMocks())

it('offers email/password and verifies an SMS code using a mobile number instead', async () => {
  render(<MemoryRouter><LoginPage /></MemoryRouter>)
  expect(screen.getByRole('heading', { name: 'Sign in to Workday' })).toBeVisible()
  expect(screen.getByRole('button', { name: 'Password' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.queryByRole('link', { name: 'Create an account' })).not.toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Set up your account' })).toBeVisible()
  expect(screen.getByLabelText('Work email or verified mobile number')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'SMS code' }))
  expect(screen.queryByLabelText('Work email or verified mobile number')).toBeNull()
  fireEvent.change(screen.getByLabelText('Mobile number'), { target: { value: '9876543210' } })
  const send = screen.getByRole('button', { name: 'Send code' })
  expect(send).toBeDisabled()
  fireEvent.submit(screen.getByRole('form', { name: 'Sign in with SMS code' }))
  expect(mocks.requestSmsCode).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('checkbox', { name: /I agree to the SMS sign-in Terms/ }))
  fireEvent.click(send)
  expect(mocks.requestSmsCode).toHaveBeenCalledWith('9876543210', undefined, false)
  const code = await screen.findByLabelText('Verification code')
  fireEvent.change(code, { target: { value: '012345' } })
  fireEvent.click(screen.getByRole('button', { name: 'Verify and sign in' }))
  await waitFor(() => expect(mocks.loginWithOtp).toHaveBeenCalledWith('challenge-1', '012345'))
  expect(mocks.login).not.toHaveBeenCalled()
})


it('opens both notices without showing the removed SMS copy or password option', () => {
  render(<MemoryRouter><LoginPage /></MemoryRouter>)
  fireEvent.click(screen.getByRole('button', { name: 'SMS code' }))
  expect(screen.getAllByRole('checkbox')).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: 'Terms & Conditions' }))
  const terms = screen.getByRole('dialog', { name: 'Terms & Conditions' })
  expect(within(terms).getByText(/It expires after 10 minutes/)).toBeVisible()
  fireEvent.click(within(terms).getByRole('button', { name: 'Close' }))
  fireEvent.click(screen.getByRole('button', { name: 'Privacy Policy' }))
  const privacy = screen.getByRole('dialog', { name: 'Privacy Policy' })
  expect(within(privacy).getByText(/YourBulkSMS/)).toBeVisible()
  fireEvent.click(within(privacy).getByRole('button', { name: 'Close' }))
  expect(screen.queryByRole('button', { name: 'Use password with SMS code' })).not.toBeInTheDocument()
  expect(screen.queryByText(/Workday uses this number to send a one-time code/)).not.toBeInTheDocument()
  expect(screen.queryByLabelText('Current password')).not.toBeInTheDocument()
})

it.each(['employee@example.test', '+91 98765 43210'])('accepts %s in the password form without requesting SMS', async identifier => {
  render(<MemoryRouter><LoginPage /></MemoryRouter>)
  fireEvent.change(screen.getByLabelText('Work email or verified mobile number'), { target: { value: identifier } })
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'test-password' } })
  fireEvent.click(screen.getByRole('button', { name: /^Sign in$/ }))
  await waitFor(() => expect(mocks.login).toHaveBeenCalledWith(identifier, 'test-password', true))
  expect(mocks.requestSmsCode).not.toHaveBeenCalled()
})
