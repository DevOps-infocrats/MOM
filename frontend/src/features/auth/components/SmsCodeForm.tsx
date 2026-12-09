import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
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
  const [accepted, setAccepted] = useState(false)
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
    if (!phone.trim() || (!enroll && !accepted) || (enroll && !password)) return
    return run(async () => {
      const current = await requestSmsCode(phone.trim(), enroll ? password : undefined, enroll)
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
    setChallenge(''); setCode(''); setError(''); setWaitUntil(0); setAccepted(false)
  }

  return <form className="auth-form" onSubmit={submit} aria-label={enroll ? 'Verify sign-in phone' : 'Sign in with SMS code'}>
    {error && <div className="error-banner" role="alert">{error}</div>}
    {!challenge ? <>
      <div className="field">
        <label htmlFor={prefix + '-phone'}>Mobile number</label>
        <input className="text-input" id={prefix + '-phone'} type="tel" autoComplete="tel" placeholder="+91 98765 43210" maxLength={24} value={phone} disabled={busy} required onChange={event => setPhone(event.target.value)} />
      </div>
      {enroll && <div className="field">
        <label htmlFor={prefix + '-password'}>Current password</label>
        <input className="text-input" id={prefix + '-password'} type="password" autoComplete="current-password" value={password} disabled={busy} required onChange={event => setPassword(event.target.value)} />
      </div>}
      {!enroll && <div className="sms-consent">
        <div className="sms-consent-field">
          <input id={prefix + '-consent'} type="checkbox" required checked={accepted} disabled={busy} onChange={event => setAccepted(event.target.checked)} />
          <label htmlFor={prefix + '-consent'}>I agree to the SMS sign-in Terms and acknowledge the Privacy Policy.</label>
        </div>
        <div className="sms-consent-documents">
          <SmsNotice title="Terms & Conditions">
            <p>Use a mobile number you control and have verified in My Profile. By choosing Send code, you request an SMS with a one-time code to sign in to Workday.</p>
            <p>Enter the code only on the Workday sign-in page. It expires after 10 minutes. Do not share it with anyone. Administrator accounts should use Password sign-in.</p>
            <p>You can choose Password instead if you do not want to use SMS. Contact your workspace administrator for sign-in help.</p>
          </SmsNotice>
          <SmsNotice title="Privacy Policy">
            <p>This notice covers SMS sign-in. Workday uses the mobile number you enter to match it to a verified number and send a sign-in code when eligible. Workday keeps the verified sign-in number associated with your account so you can use it again.</p>
            <p>Workday sends the destination number and verification message to YourBulkSMS to deliver the code. Your Workday password is not sent to the SMS provider.</p>
            <p>Workday also uses request and verification limits to prevent abuse. You can change your verified number in My Profile. For questions about your data or to request assistance, contact your workspace administrator.</p>
          </SmsNotice>
        </div>
      </div>}
    </> : <>
      <p role="status">{enroll ? 'The SMS provider accepted your request. Enter the code when it arrives.' : 'If this number is verified for sign-in, you’ll receive a code.'}</p>
      <div className="field">
        <label htmlFor={prefix + '-code'}>Verification code</label>
        <input className="text-input" id={prefix + '-code'} inputMode="numeric" autoComplete="one-time-code" maxLength={6} pattern="[0-9]{6}" required value={code} disabled={busy} onChange={event => setCode(event.target.value.replace(/[^0-9]/g, ''))} />
      </div>
      <div className="form-between">
        <button className="text-link" type="button" onClick={reset} disabled={busy}>{enroll ? 'Start again' : 'Change number'}</button>
        {!enroll && <button className="text-link" type="button" onClick={send} disabled={busy || remaining > 0}>{remaining > 0 ? 'Resend in ' + remaining + 's' : 'Resend code'}</button>}
      </div>
    </>}
    <button className="primary-button" type="submit" disabled={busy || (!enroll && !challenge && !accepted)}>{busy ? (challenge ? 'Verifying code...' : 'Requesting code...') : challenge ? (enroll ? 'Verify mobile number' : 'Verify and sign in') : 'Send code'}</button>
  </form>
}


function SmsNotice({ title, children }: { title: string; children: React.ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const titleId = useId()
  function close() {
    if (typeof dialog.current?.close === 'function') dialog.current.close()
    else { dialog.current?.removeAttribute('open'); trigger.current?.focus() }
  }
  return <>
    <button className="text-link" type="button" ref={trigger} aria-haspopup="dialog" onClick={() => {
      if (typeof dialog.current?.showModal === 'function') dialog.current.showModal()
      else dialog.current?.setAttribute('open', '')
    }}>{title}</button>
    <dialog className="sms-notice-dialog" ref={dialog} aria-labelledby={titleId} onClose={() => trigger.current?.focus()}>
      <h2 id={titleId}>{title}</h2>
      {children}
      <button className="primary-button" type="button" onClick={close}>Close</button>
    </dialog>
  </>
}
