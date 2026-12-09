import { useEffect, useId, useState, type FormEvent } from 'react'
import { getApiError } from '../../../core/api/http'
import { getLoginPhoneDeliveryStatus, requestSmsCode, verifyLoginPhone } from '../services/authService'

export default function SmsCodeForm({ enroll = false, initialPhone = '', onLogin, onEnrolled, onBusy }: {
  enroll?: boolean
  initialPhone?: string
  onLogin?: (id: string, code: string) => Promise<void>
  onEnrolled?: (phone: string) => void
  onBusy?: (busy: boolean) => void
}) {
  const prefix = useId()
  const [phone, setPhone] = useState(() => enroll ? initialPhone.trim() : '')
  const [adminMode, setAdminMode] = useState(false)
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [challenge, setChallenge] = useState('')
  const [waitUntil, setWaitUntil] = useState(0)
  const [remaining, setRemaining] = useState(0)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!waitUntil) return
    const tick = () => setRemaining(Math.max(0, Math.ceil((waitUntil - Date.now()) / 1000)))
    tick()
    const interval = window.setInterval(tick, 500)
    return () => window.clearInterval(interval)
  }, [waitUntil])

  async function run(action: () => Promise<void>) {
    if (busy) return
    setBusy(true); onBusy?.(true); setError('')
    try { await action() }
    catch (reason) { setError(getApiError(reason, 'Could not complete SMS verification. Try again.')) }
    finally { setBusy(false); onBusy?.(false) }
  }

  function send() {
    if (!phone.trim() || ((enroll || adminMode) && !password)) return
    return run(async () => {
      const current = await requestSmsCode(phone.trim(), enroll || adminMode ? password : undefined, enroll)
      if (enroll) {
        setPassword('')
        const deadline = Date.now() + 18000
        while (true) {
          let delivery
          try { delivery = await getLoginPhoneDeliveryStatus(current.challenge_id) }
          catch { setError('Could not check whether the verification code was sent. Wait a minute and try again.'); return }
          if (delivery === 'accepted') break
          if (delivery === 'failed') {
            setError('The SMS provider could not send your verification code. Wait a minute before trying again. If it keeps failing, contact your portal administrator.')
            return
          }
          if (Date.now() >= deadline) {
            setError('We could not confirm that the verification code was sent. Wait a minute before trying again.')
            return
          }
          await new Promise<void>(resolve => window.setTimeout(resolve, 750))
        }
      }
      setChallenge(current.challenge_id)
      setCode('')
      setWaitUntil(Date.now() + current.resend_after * 1000)
      setPassword('')
    })
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!challenge) { void send(); return }
    if (!/^[0-9]{6}$/.test(code)) { setError('Enter the six-digit code.'); return }
    void run(async () => {
      if (enroll) {
        const verified = await verifyLoginPhone(challenge, code)
        onEnrolled?.(verified.phone)
        setChallenge(''); setCode(''); setPhone(''); setWaitUntil(0)
      } else await onLogin?.(challenge, code)
    })
  }

  function reset() {
    setChallenge(''); setCode(''); setError(''); setWaitUntil(0)
  }

  return <form className="auth-form" onSubmit={submit} aria-label={enroll ? 'Verify sign-in phone' : 'Sign in with SMS code'}>
    {error && <div className="error-banner" role="alert">{error}</div>}
    {!challenge ? <>
      <div className="field">
        <label htmlFor={prefix + '-phone'}>Mobile number</label>
        <input className="text-input" id={prefix + '-phone'} aria-describedby={enroll ? undefined : prefix + '-phone-help'} type="tel" autoComplete="tel" placeholder="+91 98765 43210" maxLength={24} value={phone} disabled={busy} required onChange={event => setPhone(event.target.value)} />
        {!enroll && <small id={prefix + '-phone-help'} className="login-field-help">Use the number you verified in My Profile.</small>}
      </div>
      {!enroll && <label className="login-admin-option"><input type="checkbox" checked={adminMode} disabled={busy} onChange={event => { setAdminMode(event.target.checked); setPassword('') }} /><span><strong>Administrator sign-in</strong><small>Use your password and an SMS code.</small></span></label>}
      {(enroll || adminMode) && <div className="field">
        <label htmlFor={prefix + '-password'}>Current password</label>
        <input className="text-input" id={prefix + '-password'} type="password" autoComplete="current-password" value={password} disabled={busy} required onChange={event => setPassword(event.target.value)} />
      </div>}
    </> : <>
      <p role="status">{enroll ? 'The SMS provider accepted your request. Enter the code when it arrives.' : 'If this number is verified for sign-in, you’ll receive a code.'}</p>
      <div className="field">
        <label htmlFor={prefix + '-code'}>Verification code</label>
        <input className="text-input" id={prefix + '-code'} inputMode="numeric" autoComplete="one-time-code" maxLength={6} pattern="[0-9]{6}" required value={code} disabled={busy} onChange={event => setCode(event.target.value.replace(/[^0-9]/g, ''))} />
      </div>
      <div className="form-between">
        <button className="text-link" type="button" onClick={reset} disabled={busy}>{enroll || adminMode ? 'Start again' : 'Change number'}</button>
        {!enroll && !adminMode && <button className="text-link" type="button" onClick={send} disabled={busy || remaining > 0}>{remaining > 0 ? 'Resend in ' + remaining + 's' : 'Resend code'}</button>}
      </div>
    </>}
    <button className="primary-button" type="submit" disabled={busy}>{busy ? (challenge ? 'Verifying code...' : 'Requesting code...') : challenge ? (enroll ? 'Verify mobile number' : 'Verify and sign in') : 'Send code'}</button>
  </form>
}
