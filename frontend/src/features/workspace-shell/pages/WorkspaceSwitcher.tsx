import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Check, ChevronDown, Plus } from 'lucide-react'
import './WorkspaceSwitcher.css'

type WorkspaceOption = { id: string; name: string }
type Props = {
  workspaces: WorkspaceOption[]
  activeId: string
  navigationKey?: string
  onSelect: (id: string) => void
  onAdd?: () => void
}

const workspaceInitial = (name: string) => Array.from(name.trim())[0]?.toUpperCase() || 'W'

export default function WorkspaceSwitcher({ workspaces, activeId, navigationKey, onSelect, onAdd }: Props) {
  const active = workspaces.find(item => item.id === activeId)
  const [open, setOpen] = useState(false)
  const id = useId()
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLElement>(null)
  const entryFocus = useRef<'current' | 'first' | 'last'>('current')
  const actions = () => Array.from(panel.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])
  const close = (restoreFocus = false) => {
    setOpen(false)
    if (restoreFocus) trigger.current?.focus()
  }

  useEffect(() => { setOpen(false) }, [activeId, navigationKey])
  useLayoutEffect(() => {
    if (!open) return
    const items = actions()
    const target = entryFocus.current === 'first' ? items[0] : entryFocus.current === 'last'
      ? items.at(-1) : items.find(item => item.getAttribute('aria-current') === 'true') || items[0]
    target?.focus()
  }, [open])
  useEffect(() => {
    if (!open) return
    const dismissOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', dismissOutside)
    return () => document.removeEventListener('pointerdown', dismissOutside)
  }, [open])

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' && open) {
      event.preventDefault()
      event.stopPropagation()
      close(true)
      return
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    if (!open) {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
      event.preventDefault()
      entryFocus.current = event.key === 'ArrowDown' ? 'first' : 'last'
      setOpen(true)
      return
    }
    const items = actions()
    if (!items.length) return
    event.preventDefault()
    const index = items.indexOf(document.activeElement as HTMLButtonElement)
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : event.key === 'ArrowDown' ? (index + 1) % items.length
      : index <= 0 ? items.length - 1 : index - 1
    items[next]?.focus()
  }

  return <div ref={root} className="workspace-switcher" onKeyDown={onKeyDown}
    onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) close() }}>
    <button ref={trigger} type="button" className="workspace-switcher-trigger"
      aria-label={'Workspace selector: ' + (active?.name || 'No workspace')}
      aria-expanded={open} aria-controls={open ? id : undefined} disabled={!workspaces.length && !onAdd}
      title={active?.name}
      onClick={() => { if (open) close(true); else { entryFocus.current = 'current'; setOpen(true) } }}>
      <span className="workspace-switcher-mark" aria-hidden="true">{workspaceInitial(active?.name || '')}</span>
      <span className="workspace-switcher-label">{active?.name || (workspaces.length ? 'Select workspace' : 'No workspace')}</span>
      <ChevronDown size={15} className="workspace-switcher-chevron" aria-hidden="true"/>
    </button>
    {open && <section ref={panel} id={id} className="workspace-switcher-panel" aria-label="Available workspaces">
      <h2>Workspaces</h2>
      {workspaces.length ? <ul>{workspaces.map(item => {
        const current = item.id === activeId
        return <li key={item.id}><button type="button" className="workspace-switcher-option" aria-current={current ? 'true' : undefined}
          title={item.name} onClick={() => { close(true); if (!current) onSelect(item.id) }}>
          <span className="workspace-switcher-mark" aria-hidden="true">{workspaceInitial(item.name)}</span>
          <span className="workspace-switcher-label">{item.name}</span>
          {current && <Check size={16} className="workspace-switcher-check" aria-hidden="true"/>}
        </button></li>
      })}</ul> : <p className="workspace-switcher-empty">No workspaces yet.</p>}
      {onAdd && <div className="workspace-switcher-footer">
        <button type="button" className="workspace-switcher-add" aria-haspopup="dialog" onClick={() => { close(true); onAdd() }}>
          <Plus size={17} aria-hidden="true"/> Add workspace
        </button>
      </div>}
    </section>}
  </div>
}
