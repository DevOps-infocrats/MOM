/* Keep notifications generic on shared desktops and lock screens. */
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const inbox = workspace => '/workspace/inbox?state=PRIMARY' + (uuid.test(workspace) ? '&workspace=' + workspace : '')

function foregroundAcknowledged(client, device, workspace) {
  return new Promise(resolve => {
    const channel = new MessageChannel()
    const timer = setTimeout(() => { channel.port1.close(); resolve(false) }, 250)
    channel.port1.onmessage = event => {
      clearTimeout(timer)
      channel.port1.close()
      resolve(event.data === true)
    }
    try { client.postMessage({type:'workday-task-push-probe', device, workspace}, [channel.port2]) }
    catch { clearTimeout(timer); channel.port1.close(); resolve(false) }
  })
}

self.addEventListener('push', event => {
  event.waitUntil((async () => {
    let payload
    try { payload = event.data?.json() } catch { return }
    if (!payload || !uuid.test(payload.id) || !uuid.test(payload.device)) return
    const tabs = await self.clients.matchAll({type:'window', includeUncontrolled:true})
    const visible = tabs.filter(client => client.visibilityState === 'visible' && client.focused)
    const hasForeground = (await Promise.all(visible.map(client => foregroundAcknowledged(client, payload.device, payload.workspace)))).some(Boolean)
    if (hasForeground) return
    await self.registration.showNotification('Workday', {
      body:'A new task update is in your Primary Inbox.',
      tag:'workday-task-' + payload.id,
      data:{workspace:payload.workspace},
    })
  })())
})

self.addEventListener('notificationclick', event => {
  event.notification.close()
  event.waitUntil((async () => {
    const path = inbox(event.notification.data?.workspace)
    const target = new URL(path, self.location.origin).href
    const tabs = await self.clients.matchAll({type:'window', includeUncontrolled:true})
    const exact = tabs.find(tab => tab.url === target)
    if (exact) return exact.focus()
    return self.clients.openWindow(target)
  })())
})
