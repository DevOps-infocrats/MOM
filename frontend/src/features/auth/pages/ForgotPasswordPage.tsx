import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { ArrowLeft, ArrowRight, CheckCircle2, LoaderCircle } from 'lucide-react'
import type { z } from 'zod'
import AuthFrame from '../components/AuthFrame'
import { emailSchema } from '../schemas/authSchemas'
import { requestPasswordReset } from '../services/authService'
import { getApiError } from '../../../core/api/http'

type Values = z.infer<typeof emailSchema>
export default function ForgotPasswordPage() {
  const [notice, setNotice] = useState(''); const [serverError, setServerError] = useState('')
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<Values>({ resolver: zodResolver(emailSchema), defaultValues: { email: '' } })
  const submit = handleSubmit(async ({ email }) => { setServerError(''); try { setNotice(await requestPasswordReset(email.trim())) } catch (error) { setServerError(getApiError(error)) } })
  return <AuthFrame mode="reset"><div className="back-link"><Link to="/login"><ArrowLeft size={15}/> Back to sign in</Link></div><div className="auth-heading"><span className="auth-step">ACCOUNT RECOVERY</span><h1>Forgot your password?</h1><p>No worries. Enter your email and we’ll send you a reset link.</p></div>
    {notice ? <div className="success-panel"><CheckCircle2 size={25}/><b>Check your inbox</b><p>{notice}</p><p>Check your spam folder if the email does not arrive. If you still need help, contact your workspace administrator.</p><Link className="primary-button" to="/login">Return to sign in <ArrowRight size={16}/></Link></div> : <form className="auth-form" onSubmit={submit} noValidate>{serverError&&<div className="error-banner" role="alert">{serverError}</div>}<div className="field"><label htmlFor="email">Work email</label><input className={`text-input ${errors.email?'input-error':''}`} id="email" type="email" autoComplete="email" placeholder="you@company.com" {...register('email')}/>{errors.email&&<span className="field-error">{errors.email.message}</span>}</div><button className="primary-button" type="submit" disabled={isSubmitting}>{isSubmitting?<><LoaderCircle className="spin" size={17}/> Sending…</>:<>Send reset link <ArrowRight size={17}/></>}</button></form>}
  </AuthFrame>
}
