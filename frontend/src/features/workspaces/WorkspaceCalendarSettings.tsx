import { useEffect, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { workspaceApi, type Workspace } from './workspaceService'
import './WorkspaceCalendarSettings.css'

const week = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

export default function WorkspaceCalendarSettings({ workspace }: { workspace: Workspace }) {
  const canManage = workspace.effective_permissions?.manage_workspace ?? (workspace.role !== 'MEMBER')
  const client = useQueryClient()
  const initialCalendar = {
    time_zone: workspace.time_zone || 'UTC',
    work_days: workspace.work_days || [0, 1, 2, 3, 4],
    workday_start: workspace.workday_start || '09:00:00',
    workday_end: workspace.workday_end || '17:00:00',
    holidays: workspace.holidays || [],
  }
  const [calendar, setCalendar] = useState(initialCalendar)
  const [holidaysText, setHolidaysText] = useState(initialCalendar.holidays.join(', '))
  useEffect(() => {
    const current = { time_zone: workspace.time_zone || 'UTC', work_days: workspace.work_days || [0, 1, 2, 3, 4], workday_start: workspace.workday_start || '09:00:00', workday_end: workspace.workday_end || '17:00:00', holidays: workspace.holidays || [] }
    setCalendar(current)
    setHolidaysText(current.holidays.join(', '))
  }, [workspace])
  const save = useMutation({
    mutationFn: () => workspaceApi.update(workspace.id, { ...calendar, holidays: holidaysText.split(',').map(value => value.trim()).filter(Boolean) }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['workspaces'] })
      await client.invalidateQueries({ queryKey: ['home-tasks'] })
      toast.success('Work calendar saved')
    },
    onError: () => toast.error('Could not save the work calendar. Check the timezone, hours, and holidays.'),
  })
  const toggleDay = (day: number) => setCalendar(current => ({ ...current, work_days: current.work_days.includes(day) ? current.work_days.filter(value => value !== day) : [...current.work_days, day].sort() }))

  return <form className="workspace-calendar-settings" onSubmit={event => { event.preventDefault(); save.mutate() }}>
    <div><h3>Work calendar</h3><p>Schedule estimates and dependency buffers use these local work hours.</p></div>
    <label>Time zone<input aria-label="Workspace time zone" value={calendar.time_zone} disabled={save.isPending} placeholder="Asia/Kolkata" onChange={event => setCalendar(current => ({ ...current, time_zone: event.target.value }))}/></label>
    <div className="workspace-workday-times"><label>Start<input aria-label="Workday starts" type="time" value={calendar.workday_start.slice(0, 5)} disabled={save.isPending} onChange={event => setCalendar(current => ({ ...current, workday_start: event.target.value }))}/></label><label>End<input aria-label="Workday ends" type="time" value={calendar.workday_end.slice(0, 5)} disabled={save.isPending} onChange={event => setCalendar(current => ({ ...current, workday_end: event.target.value }))}/></label></div>
    <fieldset><legend>Working days</legend>{week.map((day, index) => <label key={day}><input type="checkbox" checked={calendar.work_days.includes(index)} disabled={save.isPending || (calendar.work_days.length === 1 && calendar.work_days.includes(index))} onChange={() => toggleDay(index)}/>{day.slice(0, 3)}</label>)}</fieldset>
    <label>Holidays<input aria-label="Workspace holidays" value={holidaysText} placeholder="YYYY-MM-DD, YYYY-MM-DD" disabled={save.isPending} onChange={event => setHolidaysText(event.target.value)} onBlur={() => setCalendar(current => ({ ...current, holidays: holidaysText.split(',').map(value => value.trim()).filter(Boolean) }))}/><small>Comma-separated dates in YYYY-MM-DD format</small></label>
    {canManage && <button className="home-primary" type="submit" disabled={save.isPending || calendar.work_days.length === 0}>{save.isPending ? 'Saving calendar…' : 'Save calendar'}</button>}
    {!canManage && <small>You need permission to manage this workspace’s calendar.</small>}
  </form>
}
