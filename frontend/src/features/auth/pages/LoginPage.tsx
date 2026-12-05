import { useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { ArrowRight, AlertCircle, LoaderCircle } from 'lucide-react'
import { toast } from 'sonner'
import AuthFrame from '../components/AuthFrame'
import PasswordField from '../components/PasswordField'
import { loginSchema } from '../schemas/authSchemas'
import { useAuth } from '../context/AuthContext'
import { getApiError } from '../../../core/api/http'
import type { z } from 'zod'

type Values = z.infer<typeof loginSchema>
export default function LoginPage() {
  const { login } = useAuth(); const navigate = useNavigate(); const location = useLocation()
  const [serverError, setServerError] = useState('')
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<Values>({ resolver: zodResolver(loginSchema), defaultValues: { email: '', password: '', remember: true } })
  const submit = handleSubmit(async ({ email, password, remember }) => {
    setServerError('')
    try { await login(email.trim(), password, remember); toast.success('Welcome back'); const from = location.state?.from; navigate(typeof from === 'string' && from.startsWith('/workspace/') ? from : '/workspace', { replace: true }) }
    catch (error) { setServerError(getApiError(error, 'We could not sign you in. Please try again.')) }
  })
  return <AuthFrame><div className="auth-heading"><span className="auth-step">WELCOME BACK</span><h1>Sign in to your workspace</h1><p>Pick up where your team left off.</p></div>
    <form className="auth-form" onSubmit={submit} noValidate>
      {serverError && <div className="error-banner" role="alert"><AlertCircle size={17}/><span>{serverError}</span></div>}
      <div className="field"><label htmlFor="email">Work email</label><input className={`text-input ${errors.email ? 'input-error' : ''}`} id="email" aria-invalid={errors.email ? true : undefined} aria-describedby={errors.email ? "login-email-error" : undefined} type="email" autoComplete="email" placeholder="you@company.com" {...register('email')}/>{errors.email && <span id="login-email-error" className="field-error">{errors.email.message}</span>}</div>
      <PasswordField name="password" label="Password" placeholder="Enter your password" error={errors.password?.message} registration={register('password')} />
      <div className="form-between"><label className="remember"><input type="checkbox" {...register('remember')}/><span className="checkmark"/>Remember me</label><Link className="text-link" to="/forgot-password">Forgot password?</Link></div>
      <button className="primary-button" type="submit" disabled={isSubmitting}>{isSubmitting ? <><LoaderCircle className="spin" size={17}/> Signing in…</> : <>Sign in <ArrowRight size={17}/></>}</button>
    </form>
    <div className="secure-note"><span className="secure-dot"/>Your workspace is private and secure</div>
  </AuthFrame>
}
