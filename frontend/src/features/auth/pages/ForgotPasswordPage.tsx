import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { ArrowLeft, ArrowRight, CheckCircle2 } from 'lucide-react'
import type { z } from 'zod'
import AuthFrame from '../components/AuthFrame'
import PasswordField from '../components/PasswordField'
import { resetSchema } from '../schemas/authSchemas'
import { confirmRecoveryCode, requestRecoveryCode, type RecoveryChannel } from '../services/authService'
import { getApiError } from '../../../core/api/http'

type Values = z.infer<typeof resetSchema>
export default function ForgotPasswordPage() {
  const [channel, setChannel] = useState<RecoveryChannel>('email')
  const [destination, setDestination] = useState('')
  const [challenge, setChallenge] = useState('')
  const [code, setCode] = useState('')
  const [sending, setSending] = useState(false)
  const [done, setDone] = useState(false)
  const [serverError, setServerError] = useState('')
  const [resendAt, setResendAt] = useState(0)
  const [seconds, setSeconds] = useState(0)
  const { register, handleSubmit, reset, formState:{ errors, isSubmitting } } = useForm<Values>({
    resolver: zodResolver(resetSchema), defaultValues:{password:'',password_confirm:''},
  })
  useEffect(() => {
    if (!resendAt) return
    const tick = () => setSeconds(Math.max(0, Math.ceil((resendAt - Date.now()) / 1000)))
    tick()
    const timer = window.setInterval(tick, 1000)
    return () => window.clearInterval(timer)
  }, [resendAt])
  const send = async () => {
    setServerError('')
    setSending(true)
    try {
      const result = await requestRecoveryCode(channel, destination.trim())
      setChallenge(result.challenge_id)
      setCode('')
      setSeconds(result.resend_after)
      setResendAt(Date.now() + result.resend_after * 1000)
    } catch (error) {
      setServerError(getApiError(error, 'Could not request a reset code. Try again.'))
    } finally {
      setSending(false)
    }
  }
  const submit = handleSubmit(async ({password, password_confirm}) => {
    setServerError('')
    try {
      await confirmRecoveryCode(challenge, code, password, password_confirm)
      reset()
      setCode('')
      setDone(true)
    } catch (error) { setServerError(getApiError(error, 'Could not reset your password.')) }
  })
  const changeDestination = () => {
    setChallenge('')
    setCode('')
    setServerError('')
    setResendAt(0)
    setSeconds(0)
    reset()
  }

  const method = channel === 'email' ? 'sign-in email' : 'verified mobile number'
  return <AuthFrame mode="reset">
    <div className="back-link"><Link to="/login"><ArrowLeft size={15}/> Back to sign in</Link></div>
    <div className="auth-heading"><span className="auth-step">ACCOUNT RECOVERY</span><h1>Forgot your password?</h1>
      <p>Use your sign-in email or a verified mobile number to get a reset code.</p>
    </div>
    {serverError&&<div className="error-banner" role="alert">{serverError}</div>}
    {done ? <div className="success-panel"><CheckCircle2 size={25}/><b>Password updated</b><p>You can now sign in with your new password.</p><Link className="primary-button" to="/login">Sign in <ArrowRight size={16}/></Link></div> :
      !challenge ? <form className="auth-form" onSubmit={event=>{event.preventDefault();void send()}}>
        <div className="field"><label htmlFor="recovery-channel">Send code via</label>
          <select className="text-input" id="recovery-channel" value={channel} disabled={sending}
            onChange={event=>{setChannel(event.target.value as RecoveryChannel);setDestination('');setServerError('')}}>
            <option value="email">Email</option><option value="sms">SMS</option>
          </select>
        </div>
        <div className="field"><label htmlFor="recovery-destination">{channel==='email'?'Sign-in email':'Verified mobile number'}</label>
          <input key={channel} className="text-input" id="recovery-destination" type={channel==='email'?'email':'tel'}
            autoComplete={channel==='email'?'email':'tel'} placeholder={channel==='email'?'you@company.com':'+91 98765 43210'}
            required maxLength={channel==='email'?254:24} value={destination} onChange={event=>setDestination(event.target.value)}/>
        </div>
        <button className="primary-button" type="submit" disabled={sending}>{sending?'Sending…':<>Send code <ArrowRight size={17}/></>}</button>
      </form> : <form className="auth-form" onSubmit={submit}>
        <p role="status">If an eligible account matches your {method}, a code will arrive shortly. The code expires in 10 minutes.</p>
        {channel==='sms'&&<p>The SMS may mention sign-in. If you just requested a reset here, enter the code only on this page.</p>}
        <div className="field"><label htmlFor="recovery-code">Verification code (OTP)</label>
          <input className="text-input" id="recovery-code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}"
            required maxLength={6} value={code} onChange={event=>setCode(event.target.value.replace(/[^0-9]/g,''))}/>
        </div>
        <PasswordField name="password" label="New password" placeholder="At least 10 characters" autoComplete="new-password" error={errors.password?.message} registration={register('password')}/>
        <PasswordField name="password_confirm" label="Confirm new password" placeholder="Enter it again" autoComplete="new-password" error={errors.password_confirm?.message} registration={register('password_confirm')}/>
        <button className="primary-button" type="submit" disabled={sending||isSubmitting}>{isSubmitting?'Resetting…':<>Reset password <ArrowRight size={17}/></>}</button>
        <div className="form-between"><button className="text-link" type="button" onClick={changeDestination} disabled={isSubmitting||sending}>Change email or number</button>
          <button className="text-link" type="button" onClick={()=>void send()} disabled={sending||isSubmitting||seconds>0}>{seconds>0?`Resend in ${seconds}s`:'Resend code'}</button></div>
      </form>}
  </AuthFrame>
}
