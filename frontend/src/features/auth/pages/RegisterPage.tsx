import { useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { ArrowRight, AlertCircle, LoaderCircle } from 'lucide-react'
import { toast } from 'sonner'
import type { z } from 'zod'
import AuthFrame from '../components/AuthFrame'
import PasswordField from '../components/PasswordField'
import { registerSchema } from '../schemas/authSchemas'
import { useAuth } from '../context/AuthContext'
import { getApiError } from '../../../core/api/http'

type Values = z.infer<typeof registerSchema>
export default function RegisterPage() {
  const { register: createAccount } = useAuth(); const navigate = useNavigate(); const location = useLocation(); const [serverError, setServerError] = useState('')
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<Values>({ resolver: zodResolver(registerSchema), defaultValues: { full_name: '', email: '', password: '', password_confirm: '' } })
  const submit = handleSubmit(async (values) => { setServerError(''); try { await createAccount(values.email.trim(), values.full_name.trim(), values.password, values.password_confirm); toast.success('Your workspace is ready'); const from = location.state?.from; navigate(typeof from === 'string' && from.startsWith('/workspace/') ? from : '/workspace', { replace: true }) } catch (error) { setServerError(getApiError(error, 'We could not create your account.')) } })
  return <AuthFrame mode="register"><div className="auth-heading"><span className="auth-step">GET STARTED</span><h2>Create your<br/>Workboard account</h2><p>Bring your team’s work together.</p></div><form className="auth-form" onSubmit={submit} noValidate>
    {serverError && <div className="error-banner" role="alert"><AlertCircle size={17}/><span>{serverError}</span></div>}
    <div className="field"><label htmlFor="full_name">Full name</label><input id="full_name" className={`text-input ${errors.full_name?'input-error':''}`} autoComplete="name" placeholder="Your name" {...register('full_name')}/>{errors.full_name&&<span className="field-error">{errors.full_name.message}</span>}</div>
    <div className="field"><label htmlFor="email">Work email</label><input id="email" type="email" className={`text-input ${errors.email?'input-error':''}`} autoComplete="email" placeholder="you@company.com" {...register('email')}/>{errors.email&&<span className="field-error">{errors.email.message}</span>}</div>
    <PasswordField name="password" label="Create password" placeholder="At least 10 characters" error={errors.password?.message} autoComplete="new-password" registration={register('password')}/>
    <PasswordField name="password_confirm" label="Confirm password" placeholder="Enter it again" error={errors.password_confirm?.message} autoComplete="new-password" registration={register('password_confirm')}/>
    <p className="password-hint">Use 10 or more characters, with at least one letter and one number.</p>
    <button className="primary-button" type="submit" disabled={isSubmitting}>{isSubmitting?<><LoaderCircle className="spin" size={17}/> Creating account…</>:<>Create account <ArrowRight size={17}/></>}</button>
  </form><p className="auth-switch">Already have an account? <Link to="/login" state={location.state}>Sign in</Link></p></AuthFrame>
}
