import {renderHook} from '@testing-library/react'
import {beforeEach, describe, expect, it, vi} from 'vitest'
import {toast} from 'sonner'
import {markTaskAlertSeen, taskAlertKey, useTaskInboxAlerts} from './taskInboxAlerts'
import type {InboxItem} from './homeService'

vi.mock('sonner', () => ({toast: vi.fn()}))

const key = taskAlertKey('user-1', 'workspace-1')
const item = (id: string, patch: Partial<InboxItem> = {}): InboxItem => ({
  id, task_id: id, kind:'TASK_CREATED', title:'Task created', summary:'Documentation',
  state:'PRIMARY', is_read:false, created_at:new Date(Date.now() + 1000).toISOString(), ...patch,
})

describe('task creation alerts', () => {
  beforeEach(() => {vi.clearAllMocks(); localStorage.clear()})

  it('does not replay old notices; shows new primary unread tasks once in bottom-right', () => {
    const open = vi.fn()
    const old = item('old', {created_at:'2024-01-01T12:00:00Z'})
    const {rerender} = renderHook(({rows}) => useTaskInboxAlerts(rows, key, open), {initialProps:{rows:[old]}})
    expect(toast).not.toHaveBeenCalled()
    const recent = item('recent')
    rerender({rows:[recent, old, item('cleared', {state:'CLEARED'}), item('read', {is_read:true}), item('general', {kind:'GENERAL'})]})
    expect(toast).toHaveBeenCalledTimes(1)
    expect(toast).toHaveBeenCalledWith('Task created', expect.objectContaining({position:'bottom-right', description:'Documentation'}))
    const [, args] = vi.mocked(toast).mock.calls[0]
    const action = args?.action
    if (action && typeof action === 'object' && 'onClick' in action) {
      action.onClick({} as Parameters<typeof action.onClick>[0])
    }
    expect(open).toHaveBeenCalledWith(recent)
    rerender({rows:[recent]})
    expect(toast).toHaveBeenCalledTimes(1)
  })

  it('does not repeat the immediate success toast from task creation', () => {
    markTaskAlertSeen(key, 'self-task')
    renderHook(() => useTaskInboxAlerts([item('self-task')], key, vi.fn()))
    expect(toast).not.toHaveBeenCalled()
  })
})
