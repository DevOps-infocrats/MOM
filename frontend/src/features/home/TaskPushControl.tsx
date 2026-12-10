import {useEffect, useState} from 'react'
import {Bell, BellOff} from 'lucide-react'
import {detachTaskPushDevice, enableTaskPush, readTaskPushDevice, supportsTaskPush, taskPushAvailable, taskPushPublicKey, taskPushErrorMessage} from './taskPushDevice'
import './TaskPushControl.css'

export default function TaskPushControl({userId, showControl = true, canPresent = true}: {userId: string; showControl?: boolean; canPresent?: boolean}) {
  const [key, setKey] = useState<string | null>(null)
  const [enabled, setEnabled] = useState(false)
  const [busy, setBusy] = useState(false)
  const [checking, setChecking] = useState(true)
  const [notice, setNotice] = useState('')
  useEffect(() => {
    if (!supportsTaskPush()) {setChecking(false); return}
    setChecking(true)
    let active = true
    void taskPushPublicKey().then(value => {if (active) setKey(value)}).catch(() => {if (active) setKey(null)}).finally(() => {if (active) setChecking(false)})
    void taskPushAvailable(userId).then(value => {if (active) setEnabled(value)}).catch(() => undefined)
    const listener = (e: MessageEvent) => {
      const device = readTaskPushDevice()
      if (e.data?.type === 'workday-task-push-probe' && document.visibilityState === 'visible' &&
          device?.userId === userId && device.id === e.data.device && canPresent &&
          localStorage.getItem('active-workspace-id') === e.data.workspace) {
        e.ports[0]?.postMessage(true)
        window.dispatchEvent(new Event('workday:task-push'))
      }
    }
    navigator.serviceWorker.addEventListener('message', listener)
    return () => {active = false; navigator.serviceWorker.removeEventListener('message', listener)}
  }, [userId, canPresent])
  async function toggle() {
    setBusy(true)
    setNotice('')
    try {
      if (enabled) {await detachTaskPushDevice(); setEnabled(false)}
      else if (key) {
        const granted = await enableTaskPush(userId, key)
        setEnabled(granted)
        if (!granted) setNotice('Allow notifications in your browser to receive desktop alerts.')
      }
    } catch (error) {
      setNotice(taskPushErrorMessage(error))
    } finally {setBusy(false)}
  }
  if (!showControl) return null
  if (checking && !enabled) return <small role="status">Checking desktop notifications…</small>
  if (!key && !enabled) return <small>{supportsTaskPush() ? 'Desktop notifications are not configured. Task alerts still appear in Primary.' : 'Desktop notifications are not available in this browser. Task alerts still appear in Primary.'}</small>
  return <span className="task-push-controls">
    <button type="button" className="task-push-control" disabled={busy} onClick={() => void toggle()}>
      {enabled ? <BellOff size={16} aria-hidden="true"/> : <Bell size={16} aria-hidden="true"/>}
      {enabled ? 'Disable desktop notifications' : 'Enable desktop notifications'}
    </button>
    {notice && <small role="status">{notice}</small>}
  </span>
}
