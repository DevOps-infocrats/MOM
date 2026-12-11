import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import ForgotPasswordPage from './ForgotPasswordPage'
import { confirmRecoveryCode, requestRecoveryCode } from '../services/authService'

vi.mock('../services/authService',()=>({requestRecoveryCode:vi.fn(),confirmRecoveryCode:vi.fn()}))

describe('Forgot password',()=>{
  it.each([['email','Sign-in email','work@example.test'],['sms','Verified mobile number','9876543210']])(
    'uses %s to reset on the same page',async (channel,label,destination)=>{
      vi.mocked(requestRecoveryCode).mockResolvedValue({challenge_id:'example-challenge',resend_after:60})
      vi.mocked(confirmRecoveryCode).mockResolvedValue('Password reset')
      render(<MemoryRouter initialEntries={['/forgot-password']}><ForgotPasswordPage/></MemoryRouter>)
      fireEvent.change(screen.getByLabelText('Send code via'),{target:{value:channel}})
      fireEvent.change(screen.getByLabelText(label),{target:{value:destination}})
      fireEvent.click(screen.getByRole('button',{name:'Send code'}))
      const otp=await screen.findByLabelText('Verification code (OTP)')
      expect(requestRecoveryCode).toHaveBeenLastCalledWith(channel,destination)
      fireEvent.change(otp,{target:{value:'654321'}})
      fireEvent.change(screen.getByLabelText('New password',{exact:true}),{target:{value:'New-Secure-Password-123!'}})
      fireEvent.change(screen.getByLabelText('Confirm new password',{exact:true}),{target:{value:'New-Secure-Password-123!'}})
      fireEvent.click(screen.getByRole('button',{name:'Reset password'}))
      expect(await screen.findByText('Password updated')).toBeVisible()
      expect(confirmRecoveryCode).toHaveBeenLastCalledWith('example-challenge','654321','New-Secure-Password-123!','New-Secure-Password-123!')
    }
  )
})
