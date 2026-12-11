import { isAxiosError } from 'axios'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useLocation } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import AuthFrame from '../components/AuthFrame'
import { workspaceApi } from '../../workspaces/workspaceService'
import { getApiError } from '../../../core/api/http'

export default function JoinWorkspacePage() {
  const {hash}=useLocation()
  const {user,logout}=useAuth()
  const token=new URLSearchParams(hash.slice(1)).get('invite')||''
  const invite=useQuery({queryKey:['join-invitation',token],queryFn:()=>workspaceApi.previewJoin(token),enabled:!!token,retry:false,gcTime:0,refetchOnMount:'always',refetchOnWindowFocus:false})
  const [error,setError]=useState('')
  const [done,setDone]=useState(false)
  const [verified,setVerified]=useState(false)
  const from='/workspace/accept-invitation#invite='+encodeURIComponent(token)
  return <AuthFrame mode="setup">
    <div className="auth-heading"><span className="auth-step">WORKSPACE INVITATION</span><h1>{done?'You joined the workspace':'Accept your invitation'}</h1>
      {invite.data&&!done&&<p>{invite.data.workspace}{invite.data.team?' · '+invite.data.team:''}</p>}</div>
    {done?<p role="status">{verified?'Your mobile is verified and ready for SMS sign-in.':'Your account is ready.'} <Link to="/login">Sign in to continue</Link>.</p>:
     !token?<p role="alert">This invitation link is incomplete. Ask the sender for a new one.</p>:
     invite.isLoading?<p role="status">Checking invitation…</p>:
     invite.isError?<p role="alert">{getApiError(invite.error,'The invitation could not be checked.')} <button type="button" onClick={()=>void invite.refetch()}>Try again</button></p>:
     invite.data?.sign_in_required?<div className="auth-form"><p>Sign in as <strong>{invite.data.email}</strong> to join. Your password will not change.</p>
       {user?user.email.toLowerCase()===invite.data.email.toLowerCase()?<Link className="primary-button" to={from}>Continue to acceptance</Link>:<><p>You are signed in with a different email.</p><button className="primary-button" onClick={()=>void logout().catch(()=>setError('Could not sign out. Try again.'))}>Sign out to switch accounts</button>{error&&<p role="alert">{error}</p>}</>:<Link className="primary-button" state={{from}} to="/login">Sign in to accept</Link>}</div>:
     invite.data?<NewMemberForm key={token} token={token} invite={invite.data} onJoined={(phoneVerified)=>{
       setVerified(phoneVerified);setDone(true)
     }}/>:null}
  </AuthFrame>
}

type InviteDetails = Awaited<ReturnType<typeof workspaceApi.previewJoin>>

function NewMemberForm({token,invite,onJoined}:{token:string;invite:InviteDetails;onJoined:(verified:boolean)=>void}) {
  const [phone,setPhone]=useState(invite.phone_number ?? '')
  const [challenge,setChallenge]=useState('')
  const [code,setCode]=useState('')
  const [proof,setProof]=useState('')
  const [sendAfter,setSendAfter]=useState(0)
  const [skip,setSkip]=useState(false)
  const [error,setError]=useState('')
  const [busy,setBusy]=useState<'sending'|'verifying'|'joining'|null>(null)
  const checking=Boolean(challenge && !proof)
  const canJoin=Boolean(proof || skip || !invite.sms_available)

  function changePhone(value:string) {
    setPhone(value);setChallenge('');setCode('');setProof('');setSkip(false);setError('')
  }

  async function sendCode() {
    if (busy || !phone.trim()) return
    if (Date.now()<sendAfter) {setError('Wait up to a minute before requesting a new code.');return}
    setBusy('sending');setError('');setProof('');setCode('');setSkip(false)
    try {
      const result=await workspaceApi.requestInvitationCode(token,phone.trim())
      setSendAfter(Date.now()+result.resend_after*1000)
      setChallenge(result.challenge_id)
    } catch (reason) {setError(getApiError(reason,'Could not request an SMS code.'))}
    finally {setBusy(null)}
  }

  async function verifyCode() {
    if (busy) return
    if (!/^[0-9]{6}$/.test(code)) {setError('Enter the six-digit code from the SMS.');return}
    setBusy('verifying');setError('')
    try {
      const status=await workspaceApi.invitationCodeStatus(token,challenge)
      if (status==='pending') {setError('The code is still being sent. Wait for the SMS, then try again.');return}
      if (status==='failed') {setError('The code could not be sent or has expired. Request a new code.');return}
      const result=await workspaceApi.verifyInvitationCode(token,challenge,code)
      setProof(challenge);setPhone(result.phone);setCode('')
    } catch (reason) {setError(getApiError(reason,'Could not verify the SMS code.'))}
    finally {setBusy(null)}
  }

  return <form className="auth-form" onSubmit={async event=>{
    event.preventDefault()
    if(busy||!canJoin)return
    const form=new FormData(event.currentTarget)
    const read=(key:string)=>String(form.get(key)||'')
    setError('');setBusy('joining')
    try {
      const profile=invite.profile_staged?{}:{first_name:read('first_name'),last_name:read('last_name')}
      const result=await workspaceApi.finishJoin(token,{...profile,phone_number:phone.trim(),
        ...(proof?{phone_verification_id:proof}:{}),password:read('password'),password_confirm:read('password_confirm')})
      localStorage.setItem('active-workspace-id',result.workspace_id)
      onJoined(result.phone_verified)
    } catch(reason) {
      const resetProof=isAxiosError(reason) && reason.response?.data?.phone_verification_id
      if(resetProof){setProof('');setChallenge('');setCode('')}
      setError(Array.isArray(resetProof) && typeof resetProof[0]==='string'
        ? resetProof[0] : getApiError(reason,'Could not complete your account setup.'))
    } finally {setBusy(null)}
  }}>
    <label className="field">Work email<input className="text-input" type="email" value={invite.email} readOnly/></label>
    {invite.profile_staged?<label className="field">Full name<input className="text-input" value={invite.full_name ?? ''} readOnly/></label>:<>
      <label className="field">First name<input className="text-input" name="first_name" required maxLength={90} autoComplete="given-name"/></label>
      <label className="field">Last name<input className="text-input" name="last_name" required maxLength={89} autoComplete="family-name"/></label>
    </>}
    <label className="field">Mobile number<input className="text-input" value={phone} onChange={event=>changePhone(event.target.value)} required type="tel" maxLength={25} autoComplete="tel" disabled={!!busy}/></label>
    {proof?<p role="status">Mobile verified. You can use this number for SMS sign-in after joining.</p>:invite.sms_available?<>
      {checking&&<>
        <p role="status">Code requested for {phone}. Enter the six-digit code here when it arrives.</p>
        <label className="field">Verification code<input className="text-input" value={code} inputMode="numeric" autoComplete="one-time-code" maxLength={6}
          onChange={event=>setCode(event.target.value.replace(/[^0-9]/g,''))} disabled={!!busy}
          onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();void verifyCode()}}}/></label>
      </>}
      <div className="form-between">
        <button className={checking?'text-link':'primary-button'} type="button" onClick={()=>void sendCode()} disabled={!!busy||!phone.trim()}>
          {busy==='sending'?'Requesting code…':checking?'Resend code':'Send code'}
        </button>
        {checking&&<button className="primary-button" type="button" disabled={!!busy||code.length!==6} onClick={()=>void verifyCode()}>
          {busy==='verifying'?'Verifying…':'Verify mobile'}
        </button>}
      </div>
      {!skip?<button className="text-link" type="button" disabled={!!busy} onClick={()=>{setSkip(true);setChallenge('');setCode('');setError('')}}>Continue without SMS sign-in</button>:
        <p role="status">You’ll sign in with your password. You can enable SMS sign-in later.</p>}
    </>:<p>SMS verification is unavailable. You can still join and sign in with a password.</p>}
    {error&&<div className="error-banner" role="alert">{error}</div>}
    <label className="field">New password<input className="text-input" name="password" required type="password" minLength={10} maxLength={128} autoComplete="new-password"/></label>
    <label className="field">Confirm password<input className="text-input" name="password_confirm" required type="password" minLength={10} maxLength={128} autoComplete="new-password"/></label>
    <button className="primary-button" type="submit" disabled={!!busy||!canJoin}>{busy==='joining'?'Joining…':'Create account and join'}</button>
  </form>
}
