import { describe, expect, it } from 'vitest'
import { workdayPreview } from './workdaySchedule'

describe('workdayPreview', () => {
  it('uses configured days, shift hours, and holidays', () => {
    const result = workdayPreview('2026-12-02', 4, {
      work_days: [0, 1, 2, 4, 5], workday_start:'09:00', workday_end:'16:30', holidays:['2026-12-05'],
    })
    expect(result).toEqual({due:'2026-12-08',hours:30,offDays:['Thu','Sun']})
  })
  it('starts counting on the first eligible workday and bounds durations', () => {
    expect(workdayPreview('2026-12-06',1).due).toBe('2026-12-07')
    expect(workdayPreview('2026-12-06',0)).toMatchObject({due:'',hours:null})
    expect(workdayPreview('2026-12-06',1.5)).toMatchObject({due:'',hours:null})
  })
})
