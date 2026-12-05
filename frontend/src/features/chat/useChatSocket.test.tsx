import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { chatApi } from './chatService'
import { useChatSocket } from './useChatSocket'

vi.mock('./chatService', () => ({
  chatApi: { socketTicket: vi.fn() },
  chatSocketUrl: () => 'ws://localhost/ws/chat/',
}))

class FakeWebSocket {
  static OPEN = 1
  static instances: FakeWebSocket[] = []
  readyState = 0
  sent: string[] = []
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onerror: (() => void) | null = null
  onclose: (() => void) | null = null

  constructor(_url: string) {
    FakeWebSocket.instances.push(this)
    queueMicrotask(() => { this.readyState = FakeWebSocket.OPEN; this.onopen?.() })
  }

  send(payload: string) { this.sent.push(payload) }
  close() { this.readyState = 3; this.onclose?.() }
}

describe('workspace chat socket lifecycle', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    FakeWebSocket.instances = []
  })

  it('keeps one authenticated socket and switches room subscriptions without requesting another ticket', async () => {
    vi.stubGlobal('WebSocket', FakeWebSocket)
    vi.mocked(chatApi.socketTicket).mockResolvedValue({ ticket: 'single-use-ticket', expires_in: 60 })
    const onEvent = vi.fn()
    const { result, rerender } = renderHook(
      ({ roomId }) => useChatSocket('workspace-1', [{ kind: 'room', id: roomId }], onEvent),
      { initialProps: { roomId: 'room-one' } },
    )

    await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1))
    const connection = FakeWebSocket.instances[0]
    await waitFor(() => expect(connection.sent.some(item => JSON.parse(item).type === 'auth')).toBe(true))
    act(() => connection.onmessage?.({ data: JSON.stringify({ type: 'authenticated' }) }))
    await waitFor(() => expect(result.current.connected).toBe(true))
    expect(connection.sent.map(item => JSON.parse(item))).toContainEqual({ type: 'subscribe', kind: 'room', id: 'room-one' })

    rerender({ roomId: 'room-two' })
    await waitFor(() => expect(connection.sent.map(item => JSON.parse(item))).toContainEqual({ type: 'subscribe', kind: 'room', id: 'room-two' }))

    expect(connection.sent.map(item => JSON.parse(item))).toContainEqual({ type: 'unsubscribe', kind: 'room', id: 'room-one' })
    expect(chatApi.socketTicket).toHaveBeenCalledTimes(1)
    expect(FakeWebSocket.instances).toHaveLength(1)
  })
})
