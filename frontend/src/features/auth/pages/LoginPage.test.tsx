import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { expect, it, vi } from 'vitest'
import LoginPage from './LoginPage'

const mocks = vi.hoisted(() => ({
  login: vi.fn(),
  loginWithOtp: vi.fn().mockResolvedValue(undefined),
  requestSmsCode: vi.fn().mockResolvedValue({ challenge_id: 'challenge-1', resend_after: 60 }),
}))
vi.mock('../context/AuthContext', () => ({ useAuth: () => mocks }))
vi.mock('../services/authService', () => ({ requestSmsCode: mocks.requestSmsCode, verifyLoginPhone: vi.fn() }))

it('offers email/password and verifies an SMS code using a mobile number instead', async () => {
  render(<MemoryRouter><LoginPage /></MemoryRouter>)
  expect(screen.getByRole('heading', { name: 'Sign in to Workday' })).toBeVisible()
  expect(screen.getByRole('button', { name: 'Password' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.queryByRole('link', { name: 'Create an account' })).not.toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Set up your account' })).toBeVisible()
  expect(screen.getByLabelText('Work email')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'SMS code' }))
  expect(screen.queryByLabelText('Work email')).toBeNull()
  fireEvent.change(screen.getByLabelText('Mobile number'), { target: { value: '9876543210' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send code' }))
  expect(mocks.requestSmsCode).toHaveBeenCalledWith('9876543210', undefined, false)
  const code = await screen.findByLabelText('Verification code')
  fireEvent.change(code, { target: { value: '012345' } })
  fireEvent.click(screen.getByRole('button', { name: 'Verify and sign in' }))
  await waitFor(() => expect(mocks.loginWithOtp).toHaveBeenCalledWith('challenge-1', '012345'))
  expect(mocks.login).not.toHaveBeenCalled()
})
