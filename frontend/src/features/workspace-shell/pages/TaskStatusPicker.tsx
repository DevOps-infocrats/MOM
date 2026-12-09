import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import type { Task } from '../../home/homeService'
import { statusOptionColor } from '../../home/taskStatusColors'

type Option = NonNullable<Task['available_statuses']>[number]
const categories = [
  ['NOT_STARTED', 'Not started'],
  ['ACTIVE', 'Active'],
  ['DONE', 'Done'],
  ['CLOSED', 'Closed'],
] as const

export function TaskStatusPicker({ value, options, onChange, onEditStatuses, blocked = false, disabled = false, requiresAssignee = false, label = 'Task status', floating = false }: {
  value: string
  options: Option[]
  onChange: (value: string) => void
  onEditStatuses?: () => void
  blocked?: boolean
  disabled?: boolean
  requiresAssignee?: boolean
  label?: string
  floating?: boolean
}) {
  const [search, setSearch] = useState('')
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const [placement, setPlacement] = useState<{ style: CSSProperties; dark: boolean } | null>(null)
  useLayoutEffect(() => {
    if (!open || !floating) return
    const position = () => {
      if (!trigger.current) return
      const anchor = trigger.current.getBoundingClientRect()
      const scroller = trigger.current.closest('.overview-task-table-scroll, .task-list-group, .hierarchy-table-scroll')?.getBoundingClientRect()
      if (scroller?.height && (anchor.bottom <= scroller.top || anchor.top >= scroller.bottom ||
        anchor.right <= scroller.left || anchor.left >= scroller.right)) {
        setOpen(false)
        return
      }
      const width = Math.min(320, window.innerWidth - 16)
      const below = window.innerHeight - anchor.bottom - 14
      const above = anchor.top - 14
      const flip = below < 390 && above > below
      setPlacement({
        style: {
          width,
          left: Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8)),
          ...(flip ? { bottom: window.innerHeight - anchor.top + 6 } : { top: anchor.bottom + 6 }),
          maxHeight: Math.max(0, Math.min(390, flip ? above : below)),
        },
        dark: Boolean(trigger.current.closest('.workboard-app.dark')),
      })
    }
    position()
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && menu.current?.contains(event.target)) return
      position()
    }
    window.addEventListener('resize', position)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('resize', position)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [open, floating])
  useEffect(() => { if (requiresAssignee) setOpen(false) }, [requiresAssignee])
  const current = options.find(option => option.code === value)
  useEffect(() => {
    if (!open) return
    const closeOutside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node) && !menu.current?.contains(event.target as Node)) setOpen(false) }
    const closeEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') { setOpen(false); trigger.current?.focus({preventScroll:true}) } }
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('keydown', closeEscape)
    return () => { document.removeEventListener('pointerdown', closeOutside); document.removeEventListener('keydown', closeEscape) }
  }, [open])
  const popover = open && <div ref={menu} className={'task-status-popover'+(floating?' task-status-floating':'')+(floating&&placement?.dark?' task-status-floating-dark':'')} style={floating?placement?.style:undefined}>
      <input autoFocus aria-label="Search statuses" placeholder="Search statuses" value={search} onChange={event => setSearch(event.target.value)}/>
      <div className="task-status-options">{categories.map(([category, title]) => {
        const matches = options.filter(option => option.category === category && option.name.toLowerCase().includes(search.trim().toLowerCase()))
        return matches.length ? <section key={category}><h3>{title}</h3>{matches.map(option => {
          const waitingState = /block|wait|hold/i.test(`${option.code} ${option.name}`)
          const blockedOption = blocked && category === 'ACTIVE' && !waitingState && option.code !== value
          return <button type="button" key={option.code} disabled={disabled||requiresAssignee||blockedOption} aria-current={option.code === value ? 'true' : undefined} title={blockedOption ? 'Complete dependencies and buffer before starting this task' : undefined} onClick={() => { onChange(option.code); setOpen(false) }}>
            <i style={{ backgroundColor: statusOptionColor(option) }}/><span>{option.name}</span>{option.code === value && <b>✓</b>}
          </button>
        })}</section> : null
      })}</div>
      {onEditStatuses && <button type="button" className="task-status-edit" onClick={() => { setOpen(false); onEditStatuses() }}>Edit statuses</button>}
    </div>
  return <div className="task-status-picker" ref={root}>
    <button ref={trigger} type="button" className="task-status-trigger" aria-label={label} aria-expanded={open && !requiresAssignee} disabled={disabled || requiresAssignee} title={requiresAssignee ? "Assign a person before changing the task status." : undefined} onClick={() => { setOpen(!open); setSearch('') }}>
      <i style={{ backgroundColor: current ? statusOptionColor(current) : '#87909e' }}/><span>{current?.name || value}</span><span hidden={requiresAssignee} aria-hidden="true">⌄</span>
    </button>
    {floating ? (open && placement && createPortal(popover, document.body)) : popover}
  </div>
}
