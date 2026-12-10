import { http } from '../../core/api/http'

export function taskPushErrorMessage(error: unknown) {
  const response = (error as {response?: {status?: number; data?: {endpoint?: unknown; keys?: unknown}}} | null)?.response
  if (response?.data?.endpoint) return "This browser uses a push service Workday doesn't support. Try a current Chrome or Edge window."
  if (response?.data?.keys) return "Your browser returned an invalid subscription. Try enabling desktop notifications again."
  if (response?.status === 401 || response?.status === 403) return "Sign in to Workday again, then enable desktop notifications."
  if (response?.status === 409) return "This subscription conflicts with an existing notification device. Disable desktop alerts on the other account or device first."
  if (response?.status === 503) return "Desktop notifications aren't configured on this Workday server."
  if (error instanceof DOMException && error.name === 'NotAllowedError') return "Allow notifications for this site in your browser settings, then try again."
  if (error instanceof DOMException && error.name === 'AbortError') return "Your browser couldn't register with its push service. Check your connection and try again."
  return "Couldn't set up desktop notifications. Task alerts still appear in Primary Inbox."
}

const path = '/task-push/'
const key = 'workday.task-push-device'
type LocalDevice = { id: string; userId: string; saved: number }

export function readTaskPushDevice(): LocalDevice | null {
  try {
    const result = JSON.parse(localStorage.getItem(key) ?? 'null')
    return typeof result?.id === 'string' && typeof result?.userId === 'string' ? result : null
  } catch { return null }
}

function clearDevice() {
  try { localStorage.removeItem(key) } catch { /* blocked storage */ }
}

export function supportsTaskPush() {
  return window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
}

function decode(value: string) {
  const decoded = atob(value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '='))
  return Uint8Array.from(decoded, char => char.charCodeAt(0))
}

async function subscribe(userId: string, publicKey: string) {
  const register = await navigator.serviceWorker.register('/task-push-sw.js', {scope:'/'})
  const ready = register.active ? register : await navigator.serviceWorker.ready
  return registerDevice(userId, (await ready.pushManager.getSubscription())
    ?? await ready.pushManager.subscribe({userVisibleOnly:true, applicationServerKey:decode(publicKey)}))
}

async function registerDevice(userId: string, subscription: PushSubscription) {
  try {
    const {data} = await http.post<{id: string}>(path, subscription.toJSON())
    localStorage.setItem(key, JSON.stringify({id:data.id, userId, saved:Date.now()}))
  } catch (error) {
    await subscription.unsubscribe().catch(() => false)
    clearDevice()
    throw error
  }
}

export async function enableTaskPush(userId: string, publicKey: string) {
  if (typeof Notification === 'undefined') return false
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') return false
  const device = readTaskPushDevice()
  if (device && device.userId !== userId) await detachTaskPushDevice()
  await subscribe(userId, publicKey)
  return true
}

export async function taskPushAvailable(userId: string) {
  const stored = readTaskPushDevice()
  if (!supportsTaskPush() || stored?.userId !== userId || Notification.permission !== 'granted') return false
  const registration = await navigator.serviceWorker.getRegistration('/')
  const subscription = await registration?.pushManager.getSubscription()
  if (!subscription) { clearDevice(); return false }
  if (Date.now() - stored.saved > 7 * 86400_000) await registerDevice(userId, subscription)
  return true
}

export async function detachTaskPushDevice() {
  const stored = readTaskPushDevice()
  if (!stored) return
  clearDevice()
  const cleanup = async () => {
    const registration = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration('/') : null
    const subscription = await registration?.pushManager.getSubscription()
    if (subscription) await subscription.unsubscribe()
  }
  await Promise.allSettled([http.delete(path + stored.id + '/', {timeout:2500}), cleanup()])
}

export async function taskPushPublicKey() {
  return (await http.get<{ public_key: string | null }>(path)).data.public_key
}
