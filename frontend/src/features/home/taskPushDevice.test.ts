import {describe, expect, it} from 'vitest'
import {taskPushErrorMessage} from './taskPushDevice'

describe('desktop notification setup messages', () => {
  it('distinguishes a rejected push endpoint from a browser permission block', () => {
    expect(taskPushErrorMessage({response:{status:400,data:{endpoint:['Rejected']}}})).toContain("push service Workday doesn't support")
    expect(taskPushErrorMessage(new DOMException('Blocked', 'NotAllowedError'))).toContain('browser settings')
  })
  it('does not display a raw upstream response', () => {
    expect(taskPushErrorMessage({response:{status:400,data:{keys:['sensitive upstream details']}}})).not.toContain('sensitive')
  })
})
