import { describe, expect, it } from 'vitest'
import { visibleTaskProgress } from './taskProgress'

const work = { status:'QA', progress_percent:35 }
const custom = { code:'FINAL', name:'Signed off', category:'CLOSED' as const, color:'#333', position:3 }

describe('visibleTaskProgress', () => {
  it('renders completed and custom terminal statuses as full progress', () => {
    expect(visibleTaskProgress({...work,status:'DONE',progress_percent:0})).toBe(100)
    expect(visibleTaskProgress({...work,status:'FINAL',available_statuses:[custom]})).toBe(100)
  })
  it('shows recorded progress again when reopened without guessing percentages from intermediate statuses', () => {
    expect(visibleTaskProgress(work)).toBe(35)
    expect(visibleTaskProgress({...work,status:'IN_PROGRESS',progress_percent:0})).toBe(0)
  })
  it('trusts configured status categories over names or old completion timestamps', () => {
    const testing = {...custom,code:'DONE',category:'ACTIVE' as const}
    expect(visibleTaskProgress({...work,status:'DONE',available_statuses:[testing],completed_at:'2026-12-07T10:00:00Z'})).toBe(35)
  })
  it('shares progress equally across direct subtasks and checkpoints without rounding each level', () => {
    const leaf = { status: 'IN_PROGRESS', progress_percent: 33 }
    const middle = { status: 'IN_PROGRESS', subtasks: [leaf] }
    const sibling = { status: 'IN_PROGRESS', progress_percent: 0 }
    const root = { status: 'IN_PROGRESS', subtasks: [middle, sibling], progress_breakdown: { checkpoints: 1, completed_checkpoints: 1 } }
    expect(visibleTaskProgress(middle)).toBe(33)
    expect(visibleTaskProgress(root)).toBe(44)
    expect(visibleTaskProgress({ ...root, subtasks: [middle, { ...sibling, status: 'DONE' }] })).toBe(78)
    expect(visibleTaskProgress({ ...root, subtasks: [middle] })).toBe(67)
  })
})
