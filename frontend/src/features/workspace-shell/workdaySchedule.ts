type Calendar = {work_days?: number[]; workday_start?: string; workday_end?: string; holidays?: string[]}
const defaultDays = [0, 1, 2, 3, 4]
const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

export function workdayPreview(start: string, count: number, calendar?: Calendar) {
  const days = calendar?.work_days ?? defaultDays
  const offDays = weekdays.filter((_, i) => !days.includes(i))
  const clockMinutes = (clock: string) => {
    const [hours, minutes] = clock.split(':').map(Number)
    return hours * 60 + minutes
  }
  const minutesPerDay = clockMinutes(calendar?.workday_end ?? '17:00') - clockMinutes(calendar?.workday_start ?? '09:00')
  const d = new Date(start + 'T00:00:00Z')
  let due = ''
  if (Number.isInteger(count) && count >= 1 && count <= 365 && days.length && minutesPerDay > 0 && Number.isFinite(+d)) {
    let remaining = count
    const holidays = new Set(calendar?.holidays ?? [])
    while (remaining) {
      const date = d.toISOString().slice(0,10)
      if (days.includes((d.getUTCDay() + 6) % 7) && !holidays.has(date) && --remaining === 0) {
        due = date
      } else {
        d.setUTCDate(d.getUTCDate() + 1)
      }
    }
  }
  return {due, hours: due ? count * minutesPerDay / 60 : null, offDays}
}
