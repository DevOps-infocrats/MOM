import { useEffect, useRef, useState } from 'react'
import type { Task } from '../../home/homeService'
import { statusOptionColor } from '../../home/taskStatusColors'

type Option = NonNullable<Task['available_statuses']>[number]
const categories = [
  ['NOT_STARTED', 'Not started'],
  ['ACTIVE', 'Active'],
  ['DONE', 'Done'],
  ['CLOSED', 'Closed'],
] as const

export function TaskStatusPicker({ value, options, onChange, onEditStatuses, blocked = false, disabled = false, label = 'Task status' }: {
  value: string
  options: Option[]
  onChange: (value: string) => void
  onEditStatuses?: () => void
  blocked?: boolean
  disabled?: boolean
  label?: string
}) {
  const [search, setSearch] = useState('')
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const current = options.find(option => option.code === value)
  useEffect(() => {
    if (!open) return
    const closeOutside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false) }
    const closeEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('keydown', closeEscape)
    return () => { document.removeEventListener('pointerdown', closeOutside); document.removeEventListener('keydown', closeEscape) }
  }, [open])
  return <div className="task-status-picker" ref={root}>
    <button type="button" className="task-status-trigger" aria-label={label} aria-expanded={open} disabled={disabled} onClick={() => { setOpen(!open); setSearch('') }}>
      <i style={{ backgroundColor: current ? statusOptionColor(current) : '#87909e' }}/><span>{current?.name || value}</span><span aria-hidden="true">⌄</span>
    </button>
    {open && <div className="task-status-popover">
      <input autoFocus aria-label="Search statuses" placeholder="Search statuses" value={search} onChange={event => setSearch(event.target.value)}/>
      <div className="task-status-options">{categories.map(([category, title]) => {
        const matches = options.filter(option => option.category === category && option.name.toLowerCase().includes(search.trim().toLowerCase()))
        return matches.length ? <section key={category}><h3>{title}</h3>{matches.map(option => {
          const waitingState = /block|wait|hold/i.test(`${option.code} ${option.name}`)
          const blockedOption = blocked && category === 'ACTIVE' && !waitingState && option.code !== value
          return <button type="button" key={option.code} disabled={disabled||blockedOption} aria-current={option.code === value ? 'true' : undefined} title={blockedOption ? 'Complete dependencies and buffer before starting this task' : undefined} onClick={() => { onChange(option.code); setOpen(false) }}>
            <i style={{ backgroundColor: statusOptionColor(option) }}/><span>{option.name}</span>{option.code === value && <b>✓</b>}
          </button>
        })}</section> : null
      })}</div>
      {onEditStatuses && <button type="button" className="task-status-edit" onClick={() => { setOpen(false); onEditStatuses() }}>Edit statuses</button>}
    </div>}
  </div>
}
