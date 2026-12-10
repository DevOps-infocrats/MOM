import {describe, expect, it, vi} from 'vitest'
import workerSource from '../../../public/task-push-sw.js?raw'

const id = '11111111-1111-1111-1111-111111111111'
const device = '22222222-2222-2222-2222-222222222222'
const workspace = '33333333-3333-3333-3333-333333333333'

function loadWorker() {
  const listeners: Record<string, (event: unknown) => void> = {}
  const showNotification = vi.fn()
  const matchAll = vi.fn().mockResolvedValue([])
  const openWindow = vi.fn()
  const scope = {
    addEventListener: (name: string, fn: (event: unknown) => void) => {listeners[name] = fn},
    skipWaiting: vi.fn(),
    location: {origin:'https://workday.example.test'},
    registration: {showNotification},
    clients: {matchAll, openWindow, claim:vi.fn()},
  }
  new Function('self','MessageChannel',workerSource)(scope,MessageChannel)
  async function trigger(name: string, props: object) {
    let result
    listeners[name]({...props, waitUntil:(work: Promise<unknown>) => {result=work}})
    await result
  }
  return {showNotification, matchAll, openWindow, trigger}
}

describe('Task desktop notification worker', () => {
  it('shows a generic desktop notification with all portal tabs closed', async () => {
    const worker = loadWorker()
    await worker.trigger('push',{data:{json:()=>({id, device, workspace, title:'private'})}})
    expect(worker.showNotification).toHaveBeenCalledWith('Workday', {
      body:'A new task update is in your Primary Inbox.', tag:'workday-task-'+id, data:{workspace},
    })
  })

  it('uses the in-app alert when a foreground client acknowledges the relevant workspace and device', async () => {
    const worker = loadWorker()
    const postMessage = vi.fn((_, ports: MessagePort[]) => {ports[0].postMessage(true); ports[0].close()})
    worker.matchAll.mockResolvedValue([{visibilityState:'visible',focused:true,postMessage}])
    await worker.trigger('push',{data:{json:()=>({id, device, workspace})}})
    expect(postMessage.mock.calls[0][0]).toEqual({type:'workday-task-push-probe',device,workspace})
    expect(worker.showNotification).not.toHaveBeenCalled()
  })

  it('opens only the expected same-origin Primary Inbox URL', async () => {
    const worker = loadWorker()
    const close = vi.fn()
    await worker.trigger('notificationclick',{notification:{close,data:{workspace}}})
    expect(close).toHaveBeenCalled()
    expect(worker.openWindow).toHaveBeenCalledWith('https://workday.example.test/workspace/inbox?state=PRIMARY&workspace='+workspace)
    await worker.trigger('notificationclick',{notification:{close,data:{workspace:'https://external.example.test'}}})
    expect(worker.openWindow).toHaveBeenLastCalledWith('https://workday.example.test/workspace/inbox?state=PRIMARY')
  })
})
