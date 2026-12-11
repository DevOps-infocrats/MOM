import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { expect, it, vi } from 'vitest'
import { workspaceApi } from '../../workspaces/workspaceService'
import JoinWorkspacePage from './JoinWorkspacePage'

vi.mock('../context/AuthContext',()=>({useAuth:()=>({user:null})}))
vi.mock('../../workspaces/workspaceService',()=>({workspaceApi:{
  previewJoin:vi.fn(), requestInvitationCode:vi.fn(), invitationCodeStatus:vi.fn(),
  verifyInvitationCode:vi.fn(), finishJoin:vi.fn(),
}}))

it('prefills the invitation, verifies the edited mobile inline and saves its proof with signup',async()=>{
  vi.mocked(workspaceApi.previewJoin).mockResolvedValue({
    email:'tester@example.test',workspace:'Delivery',team:'',sign_in_required:false,
    profile_staged:true,full_name:'OTP Test',phone_number:'9876500001',sms_available:true,
  })
  vi.mocked(workspaceApi.requestInvitationCode).mockResolvedValue({challenge_id:'challenge-1',resend_after:60})
  vi.mocked(workspaceApi.invitationCodeStatus).mockResolvedValue('accepted')
  vi.mocked(workspaceApi.verifyInvitationCode).mockResolvedValue({phone:'+919876500002'})
  vi.mocked(workspaceApi.finishJoin).mockResolvedValue({workspace_id:'workspace-1',phone_verified:true})
  const user=userEvent.setup()
  render(<MemoryRouter initialEntries={['/join#invite=sample-link']}><QueryClientProvider client={new QueryClient()}>
    <JoinWorkspacePage/>
  </QueryClientProvider></MemoryRouter>)
  expect(await screen.findByDisplayValue('OTP Test')).toHaveAttribute('readonly')
  expect(screen.getByDisplayValue('tester@example.test')).toHaveAttribute('readonly')
  const phone=screen.getByLabelText('Mobile number')
  expect(phone).toHaveValue('9876500001')
  await user.clear(phone)
  await user.type(phone,'9876500002')
  await user.click(screen.getByRole('button',{name:'Send code'}))
  expect(workspaceApi.requestInvitationCode).toHaveBeenCalledWith('sample-link','9876500002')
  expect(screen.getByRole('button',{name:'Create account and join'})).toBeDisabled()
  await user.type(await screen.findByLabelText('Verification code'),'123456')
  await user.click(screen.getByRole('button',{name:'Verify mobile'}))
  expect(await screen.findByText(/^Mobile verified/)).toBeInTheDocument()
  expect(workspaceApi.verifyInvitationCode).toHaveBeenCalledWith('sample-link','challenge-1','123456')
  await user.type(screen.getByLabelText('New password'),'Strong-test-password!')
  await user.type(screen.getByLabelText('Confirm password'),'Strong-test-password!')
  await user.click(screen.getByRole('button',{name:'Create account and join'}))
  expect(workspaceApi.finishJoin).toHaveBeenCalledWith('sample-link',expect.objectContaining({
    phone_number:'+919876500002',phone_verification_id:'challenge-1',
  }))
  expect(await screen.findByText(/Your mobile is verified and ready/)).toBeInTheDocument()
})
