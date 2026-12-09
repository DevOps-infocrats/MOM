import { useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { ArrowRight, AlertCircle, LoaderCircle, KeyRound, ShieldCheck, Smartphone } from 'lucide-react'
import { toast } from 'sonner'
import AuthFrame from '../components/AuthFrame'
import SmsCodeForm from '../components/SmsCodeForm'
import './LoginMethods.css'
import PasswordField from '../components/PasswordField'
import { loginSchema } from '../schemas/authSchemas'
import { useAuth } from '../context/AuthContext'
import { getApiError } from '../../../core/api/http'
import type { z } from 'zod'

type Values = z.infer<typeof loginSchema>
export default function LoginPage() {
  const { login, loginWithOtp } = useAuth(); const navigate = useNavigate(); const location = useLocation()
  const [mode, setMode] = useState<'password' | 'otp'>('password')
  const [otpBusy, setOtpBusy] = useState(false)
  const finish = () => {
    toast.success('Welcome back')
    const from = location.state?.from
    navigate(typeof from === 'string' && from.startsWith('/workspace/') ? from : '/workspace', { replace: true })
  }
  const [serverError, setServerError] = useState('')
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<Values>({ resolver: zodResolver(loginSchema), defaultValues: { email: '', password: '', remember: true } })
  const submit = handleSubmit(async ({ email, password, remember }) => {
    setServerError('')
    try { await login(email.trim(), password, remember); finish() }
    catch (error) { setServerError(getApiError(error, 'We could not sign you in. Please try again.')) }
  })
  return <AuthFrame><div className="auth-heading"><span className="auth-step">WELCOME BACK</span><h1>Sign in to Workday</h1><p>Choose how you want to sign in to your workspace.</p></div>
    <div className="auth-methods" role="group" aria-label="Sign-in method">
      <button type="button" aria-pressed={mode === 'password'} disabled={otpBusy || isSubmitting} onClick={() => { setMode('password'); setServerError('') }}><KeyRound size={17} aria-hidden="true"/> Password</button>
      <button type="button" aria-pressed={mode === 'otp'} disabled={otpBusy || isSubmitting} onClick={() => setMode('otp')}><Smartphone size={17} aria-hidden="true"/> SMS code</button>
    </div>
    {mode === 'otp' ? <>
      <SmsCodeForm onBusy={setOtpBusy} onLogin={async (id, code) => { await loginWithOtp(id, code); finish() }} />
    </> : <form className="auth-form" onSubmit={submit} noValidate>
      {serverError && <div className="error-banner" role="alert"><AlertCircle size={17}/><span>{serverError}</span></div>}
      <div className="field"><label htmlFor="email">Work email</label><input className={`text-input ${errors.email ? 'input-error' : ''}`} id="email" aria-invalid={errors.email ? true : undefined} aria-describedby={errors.email ? "login-email-error" : undefined} type="email" autoComplete="email" placeholder="you@company.com" {...register('email')}/>{errors.email && <span id="login-email-error" className="field-error">{errors.email.message}</span>}</div>
      <PasswordField name="password" label="Password" placeholder="Enter your password" error={errors.password?.message} registration={register('password')} />
      <div className="form-between"><label className="remember"><input type="checkbox" {...register('remember')}/><span className="checkmark"/>Remember me</label><Link className="text-link" to="/forgot-password">Forgot password?</Link></div>
      <button className="primary-button" type="submit" disabled={isSubmitting}>{isSubmitting ? <><LoaderCircle className="spin" size={17}/> Signing in…</> : <>Sign in <ArrowRight size={17}/></>}</button>
    </form>}
    <div className="secure-note"><ShieldCheck size={16} aria-hidden="true"/> Private workspace sign-in</div>
  </AuthFrame>
}
