import { describe, expect, it } from 'vitest'
import { formatWorkspaceDate, isTaskOverdueByWorkspaceDate, taskScheduleWindow, workspaceDateKey } from './teamDateUtils'

describe('team schedule dates', () => {
  it('keeps date-only task fields as calendar dates and converts timestamps to the workspace zone', () => {
    expect(workspaceDateKey('2026-11-30', 'Asia/Kolkata')).toBe('2026-11-30')
    expect(workspaceDateKey('2026-11-29T20:00:00Z', 'Asia/Kolkata')).toBe('2026-11-30')
    expect(workspaceDateKey('2026-11-29T20:00:00Z', 'America/Los_Angeles')).toBe('2026-11-29')
  })

  it('uses workspace calendar dates for team workload and member calendars', () => {
    expect(taskScheduleWindow({
      planned_start_date: '2026-11-30',
      forecast_start_at: '2026-11-29T20:00:00Z',
      due_at: '2026-12-09T20:00:00Z',
    }, 'Asia/Kolkata')).toEqual({ start: '2026-11-30', end: '2026-12-10' })
  })

  it('marks overdue tasks by workspace-local day and formats date-only fields without timezone drift', () => {
    const now = new Date('2026-11-30T20:00:00Z') // Dec 1 in Kolkata, Nov 30 in Los Angeles.
    expect(isTaskOverdueByWorkspaceDate('2026-11-30', false, 'Asia/Kolkata', now)).toBe(true)
    expect(isTaskOverdueByWorkspaceDate('2026-11-30', false, 'America/Los_Angeles', now)).toBe(false)
    expect(isTaskOverdueByWorkspaceDate('2026-11-30', true, 'Asia/Kolkata', now)).toBe(false)
    expect(formatWorkspaceDate('2026-11-30', 'America/Los_Angeles')).toBe(new Date('2026-11-30T12:00:00Z').toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' }))
  })
})
