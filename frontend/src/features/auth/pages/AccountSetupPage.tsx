import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { ArrowLeft, ArrowRight, CheckCircle2, LoaderCircle } from 'lucide-react'
import type { z } from 'zod'
import AuthFrame from '../components/AuthFrame'
import PasswordField from '../components/PasswordField'
import { accountSetupSchema } from '../schemas/authSchemas'
import { completeAccountSetup } from '../services/authService'
import { getApiError } from '../../../core/api/http'

type Values = z.infer<typeof accountSetupSchema>

export default function AccountSetupPage() {
  const [params] = useSearchParams()
  const [done, setDone] = useState(false)
  const [serverError, setServerError] = useState('')
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<Values>({
    resolver: zodResolver(accountSetupSchema),
    defaultValues: { email: params.get('email') || '', temporary_password: '', first_name: '', last_name: '', phone_number: '', password: '', password_confirm: '' },
  })
  const submit = handleSubmit(async values => {
    setServerError('')
    try {
      await completeAccountSetup(values)
      setDone(true)
    } catch (error) {
      setServerError(getApiError(error, 'We could not set up this account. Check the temporary password and try again.'))
    }
  })

  return <AuthFrame mode="setup">
    <div className="back-link"><Link to="/login"><ArrowLeft size={15}/> Back to sign in</Link></div>
    <div className="auth-heading"><span className="auth-step">INVITED MEMBER</span><h1>Set up your account</h1><p>Confirm your details, then replace the temporary password from your email.</p></div>
    {done ? <div className="success-panel"><CheckCircle2 size={25}/><b>Account is ready</b><p>Sign in with your email and new password to join your workspace.</p><Link className="primary-button" to="/login">Go to sign in <ArrowRight size={16}/></Link></div> : <form className="auth-form account-setup-form" onSubmit={submit} noValidate>
      {serverError && <div className="error-banner" role="alert">{serverError}</div>}
      <div className="field"><label htmlFor="setup-email">Work email</label><input className={`text-input ${errors.email ? 'input-error' : ''}`} id="setup-email" type="email" autoComplete="email" placeholder="you@company.com" {...register('email')}/>{errors.email && <span className="field-error">{errors.email.message}</span>}</div>
      <div className="account-setup-name-grid">
        <div className="field"><label htmlFor="setup-first-name">First name</label><input className={`text-input ${errors.first_name ? 'input-error' : ''}`} id="setup-first-name" autoComplete="given-name" {...register('first_name')}/>{errors.first_name && <span className="field-error">{errors.first_name.message}</span>}</div>
        <div className="field"><label htmlFor="setup-last-name">Last name</label><input className={`text-input ${errors.last_name ? 'input-error' : ''}`} id="setup-last-name" autoComplete="family-name" {...register('last_name')}/>{errors.last_name && <span className="field-error">{errors.last_name.message}</span>}</div>
      </div>
      <div className="field"><label htmlFor="setup-phone">Phone number</label><input className={`text-input ${errors.phone_number ? 'input-error' : ''}`} id="setup-phone" type="tel" autoComplete="tel" placeholder="+91 98765 43210" required {...register('phone_number')}/>{errors.phone_number && <span className="field-error">{errors.phone_number.message}</span>}</div>
      <PasswordField name="temporary_password" label="Temporary password from email" placeholder="Enter the one-time password" autoComplete="one-time-code" error={errors.temporary_password?.message} registration={register('temporary_password')}/>
      <PasswordField name="password" label="New password" placeholder="At least 10 characters" autoComplete="new-password" error={errors.password?.message} registration={register('password')}/>
      <PasswordField name="password_confirm" label="Confirm new password" placeholder="Enter it again" autoComplete="new-password" error={errors.password_confirm?.message} registration={register('password_confirm')}/>
      <button className="primary-button" type="submit" disabled={isSubmitting}>{isSubmitting ? <><LoaderCircle className="spin" size={17}/> Setting up…</> : <>Set up account <ArrowRight size={17}/></>}</button>
    </form>}
  </AuthFrame>
}
