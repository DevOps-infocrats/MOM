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
  const [busy,setBusy]=useState(false)
  const [done,setDone]=useState(false)
  const from='/workspace/accept-invitation#invite='+encodeURIComponent(token)
  return <AuthFrame mode="setup">
    <div className="auth-heading"><span className="auth-step">WORKSPACE INVITATION</span><h1>{done?'You joined the workspace':'Accept your invitation'}</h1>
      {invite.data&&!done&&<p>{invite.data.workspace}{invite.data.team?' · '+invite.data.team:''}</p>}</div>
    {done?<p role="status">Your account is ready. <Link to="/login">Sign in to continue</Link>.</p>:
     !token?<p role="alert">This invitation link is incomplete. Ask the sender for a new one.</p>:
     invite.isLoading?<p role="status">Checking invitation…</p>:
     invite.isError?<p role="alert">{getApiError(invite.error,'The invitation could not be checked.')} <button type="button" onClick={()=>void invite.refetch()}>Try again</button></p>:
     invite.data?.sign_in_required?<div className="auth-form"><p>Sign in as <strong>{invite.data.email}</strong> to join. Your password will not change.</p>
       {user?user.email.toLowerCase()===invite.data.email.toLowerCase()?<Link className="primary-button" to={from}>Continue to acceptance</Link>:<><p>You are signed in with a different email.</p><button className="primary-button" onClick={()=>void logout().catch(()=>setError('Could not sign out. Try again.'))}>Sign out to switch accounts</button>{error&&<p role="alert">{error}</p>}</>:<Link className="primary-button" state={{from}} to="/login">Sign in to accept</Link>}</div>:
     invite.data?<form className="auth-form" onSubmit={async event=>{
        event.preventDefault();if(busy)return
        const form=new FormData(event.currentTarget)
        const read=(key:string)=>String(form.get(key)||'')
        setError('');setBusy(true)
        try {
          const profile=invite.data?.profile_staged?{}:{first_name:read('first_name'),last_name:read('last_name'),phone_number:read('phone_number')}
          const result=await workspaceApi.finishJoin(token,{...profile,password:read('password'),password_confirm:read('password_confirm')})
          localStorage.setItem('active-workspace-id',result.workspace_id)
          setDone(true)
        } catch(reason) {setError(getApiError(reason,'Could not complete your account setup.'))}
        finally {setBusy(false)}
      }}>
      <p>Joining as <strong>{invite.data.email}</strong>.</p>
      {error&&<div className="error-banner" role="alert">{error}</div>}
      <fieldset disabled={busy} className="auth-form" style={{border:0,padding:0,margin:0}}>
        {!invite.data.profile_staged&&<><label className="field">First name<input className="text-input" name="first_name" required maxLength={90} autoComplete="given-name"/></label>
        <label className="field">Last name<input className="text-input" name="last_name" required maxLength={89} autoComplete="family-name"/></label>
        <label className="field">Phone number<input className="text-input" name="phone_number" required type="tel" maxLength={25} autoComplete="tel"/></label></>}
        <label className="field">New password<input className="text-input" name="password" required type="password" minLength={10} autoComplete="new-password"/></label>
        <label className="field">Confirm password<input className="text-input" name="password_confirm" required type="password" minLength={10} autoComplete="new-password"/></label>
        <button className="primary-button">{busy?'Joining…':'Create account and join'}</button>
      </fieldset>
     </form>:null}
  </AuthFrame>
}
