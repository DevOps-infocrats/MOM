import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { ArrowRight, CheckCircle2, LoaderCircle } from 'lucide-react'
import type { z } from 'zod'
import AuthFrame from '../components/AuthFrame'
import PasswordField from '../components/PasswordField'
import { resetSchema } from '../schemas/authSchemas'
import { confirmPasswordReset } from '../services/authService'
import { getApiError } from '../../../core/api/http'

type Values = z.infer<typeof resetSchema>
export default function ResetPasswordConfirmPage() {
  const [params] = useSearchParams(); const [done, setDone] = useState(false); const [serverError, setServerError] = useState('')
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<Values>({ resolver: zodResolver(resetSchema), defaultValues: { password: '', password_confirm: '' } })
  const submit = handleSubmit(async ({ password, password_confirm }) => { setServerError(''); try { await confirmPasswordReset(params.get('uid')??'', params.get('token')??'', password, password_confirm); setDone(true) } catch (error) { setServerError(getApiError(error, 'This reset link is invalid or expired.')) } })
  return <AuthFrame mode="reset"><div className="auth-heading"><span className="auth-step">SECURE YOUR ACCOUNT</span><h2>Set a new<br/>password</h2><p>Choose a strong password you haven’t used before.</p></div>{done?<div className="success-panel"><CheckCircle2 size={25}/><b>Password updated</b><p>You can now sign in with your new password.</p><Link className="primary-button" to="/login">Sign in <ArrowRight size={16}/></Link></div>:<form className="auth-form" onSubmit={submit} noValidate>{serverError&&<div className="error-banner" role="alert">{serverError}</div>}<PasswordField name="password" label="New password" placeholder="At least 10 characters" error={errors.password?.message} autoComplete="new-password" registration={register('password')}/><PasswordField name="password_confirm" label="Confirm new password" placeholder="Enter it again" error={errors.password_confirm?.message} autoComplete="new-password" registration={register('password_confirm')}/><button className="primary-button" type="submit" disabled={isSubmitting}>{isSubmitting?<><LoaderCircle className="spin" size={17}/> Updating…</>:<>Update password <ArrowRight size={17}/></>}</button></form>}</AuthFrame>
}
