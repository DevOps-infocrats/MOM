import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { hierarchyApi, type StatusOption } from './hierarchyService'

type Scope = 'spaces' | 'lists'
type Category = StatusOption['category']
const categories: { key: Category; title: string }[] = [
  { key: 'NOT_STARTED', title: 'Not started' }, { key: 'ACTIVE', title: 'Active' },
  { key: 'DONE', title: 'Done' }, { key: 'CLOSED', title: 'Closed' },
]
type Draft = Omit<StatusOption, 'position'>
const templates: Record<string, Draft[]> = {
  Normal: [
    { code: 'TODO', name: 'TO DO', category: 'NOT_STARTED', color: '#87909E' },
    { code: 'IN_PROGRESS', name: 'IN PROGRESS', category: 'ACTIVE', color: '#3086E8' },
    { code: 'DONE', name: 'DONE', category: 'DONE', color: '#32A86D' },
    { code: 'COMPLETE', name: 'COMPLETE', category: 'CLOSED', color: '#269765' },
  ],
  Kanban: [
    { code: 'OPEN', name: 'OPEN', category: 'NOT_STARTED', color: '#87909E' },
    { code: 'IN_PROGRESS', name: 'IN PROGRESS', category: 'ACTIVE', color: '#3086E8' },
    { code: 'REVIEW', name: 'REVIEW', category: 'ACTIVE', color: '#6853E8' },
    { code: 'CLOSED', name: 'CLOSED', category: 'CLOSED', color: '#269765' },
  ],
  Scrum: [
    { code: 'BACKLOG', name: 'BACKLOG', category: 'NOT_STARTED', color: '#87909E' },
    { code: 'SPRINT_READY', name: 'SPRINT READY', category: 'NOT_STARTED', color: '#A18AE5' },
    { code: 'IN_PROGRESS', name: 'IN PROGRESS', category: 'ACTIVE', color: '#3086E8' },
    { code: 'IN_REVIEW', name: 'IN REVIEW', category: 'ACTIVE', color: '#6853E8' },
    { code: 'DONE', name: 'DONE', category: 'DONE', color: '#32A86D' },
    { code: 'CLOSED', name: 'CLOSED', category: 'CLOSED', color: '#269765' },
  ],
  Content: [
    { code: 'IDEA', name: 'IDEA', category: 'NOT_STARTED', color: '#87909E' },
    { code: 'DRAFTING', name: 'DRAFTING', category: 'ACTIVE', color: '#3086E8' },
    { code: 'IN_REVIEW', name: 'IN REVIEW', category: 'ACTIVE', color: '#6853E8' },
    { code: 'PUBLISHED', name: 'PUBLISHED', category: 'CLOSED', color: '#269765' },
  ],
  Marketing: [
    { code: 'PLANNED', name: 'PLANNED', category: 'NOT_STARTED', color: '#87909E' },
    { code: 'CREATING', name: 'CREATING', category: 'ACTIVE', color: '#3086E8' },
    { code: 'APPROVAL', name: 'APPROVAL', category: 'ACTIVE', color: '#E69B38' },
    { code: 'SCHEDULED', name: 'SCHEDULED', category: 'DONE', color: '#32A86D' },
    { code: 'LIVE', name: 'LIVE', category: 'CLOSED', color: '#269765' },
  ],
}

export default function StatusEditor({ kind, id, name, onClose }: { kind: Scope; id: string; name?: string; onClose: () => void }) {
  const client = useQueryClient()
  const config = useQuery({ queryKey: ['hierarchy-statuses', kind, id], queryFn: () => hierarchyApi.statuses(kind, id) })
  const [inherit, setInherit] = useState(false)
  const [rows, setRows] = useState<StatusOption[]>([])
  const [template, setTemplate] = useState('')
  const [dragged, setDragged] = useState<number | null>(null)
  useEffect(() => { if (config.data) { setInherit(kind === 'lists' && config.data.inherited); setRows(config.data.statuses) } }, [config.data, kind])
  useEffect(() => { const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }; document.addEventListener('keydown', escape); return () => document.removeEventListener('keydown', escape) }, [onClose])
  const save = useMutation({
    mutationFn: () => hierarchyApi.configureStatuses(kind, id, {
      inherit: kind === 'lists' && inherit,
      statuses: rows.map(({ code, name, category, color }) => ({ code: code.trim().toUpperCase(), name: name.trim(), category, color })),
    }),
    onSuccess: () => {
      for (const key of ['hierarchy-statuses', 'hierarchy-tasks', 'home-tasks']) void client.invalidateQueries({ queryKey: [key] })
      toast.success('Statuses saved.')
      onClose()
    },
    onError: () => toast.error('Could not save statuses. Check names and unique codes.'),
  })
  const edit = (index: number, patch: Partial<StatusOption>) => setRows(current => current.map((row, rowIndex) => rowIndex === index ? { ...row, ...patch } : row))
  const add = (category: Category) => setRows(current => {
    const taken = new Set(current.map(row => row.code))
    let number = 1
    while (taken.has(`NEW_${number}`)) number++
    const last = current.reduce((index, row, rowIndex) => row.category === category ? rowIndex : index, -1)
    const next = [...current]
    next.splice(last + 1, 0, { code: `NEW_${number}`, name: `New status ${number}`, category, color: category === 'CLOSED' || category === 'DONE' ? '#32A86D' : '#7B68EE', position: last + 1 })
    return next
  })
  const move = (index: number, offset: number) => setRows(current => {
    const next = [...current]
    const swap = next[index + offset]
    if (!swap || swap.category !== next[index].category) return current
    next[index + offset] = next[index]
    next[index] = swap
    return next
  })
  const chooseTemplate = (value: string) => { setTemplate(value); if (value) { setRows(templates[value].map((row, position) => ({ ...row, position }))); setInherit(false) } }
  const invalid = !inherit && (!rows.length || rows.some(row => !row.name.trim() || !/^[A-Z][A-Z0-9_]{0,31}$/.test(row.code.trim().toUpperCase())) || new Set(rows.map(row => row.code.trim().toUpperCase())).size !== rows.length)
  return createPortal(<div className="hierarchy-status-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <section className="hierarchy-status-editor" role="dialog" aria-modal="true" aria-label={`${kind === 'spaces' ? 'Space' : 'List'} status editor`}>
      <header><h2>Edit <u>{name || (kind === 'spaces' ? 'Space' : 'List')}</u> statuses</h2><button type="button" className="hierarchy-status-close" aria-label="Close status editor" onClick={onClose}>×</button></header>
      {config.isLoading ? <p className="hierarchy-status-loading">Loading statuses…</p> : config.isError ? <p className="hierarchy-status-loading">Could not load statuses.</p> : <div className="hierarchy-status-body">
        <aside className="hierarchy-status-settings">
          <h3>Status type</h3>
          {kind === 'lists' && <label><input type="radio" name={`status-scope-${id}`} checked={inherit} onChange={() => setInherit(true)} /> Inherit from Space</label>}
          <label><input type="radio" name={`status-scope-${id}`} checked={!inherit} onChange={() => setInherit(false)} /> Use custom statuses</label>
          <h3>Status template</h3>
          <select aria-label="Status template" value={template} onChange={event => chooseTemplate(event.target.value)}><option value="">Select a template…</option>{Object.keys(templates).map(item => <option key={item}>{item}</option>)}</select>
          <p>Choosing a template replaces the draft. When you apply it, existing tasks whose status disappears move to a matching status category.</p>
        </aside>
        <div className="hierarchy-status-groups">
          {inherit && <p className="hierarchy-status-hint">These statuses come from the Space. Choose custom statuses to edit this List.</p>}
          {categories.map(({ key, title }) => <section className="hierarchy-status-group" key={key}>
            <div className="hierarchy-status-group-head"><h3>{title}</h3>{!inherit && <button type="button" aria-label={`Add ${title} status`} onClick={() => add(key)}>＋</button>}</div>
            {rows.map((row, index) => row.category !== key ? null : <div className="hierarchy-status-row" key={`${row.code}-${index}`} onDragOver={event => { if (dragged !== null && rows[dragged]?.category === key) event.preventDefault() }} onDrop={event => { event.preventDefault(); if (dragged === null || rows[dragged]?.category !== key || dragged === index) return; setRows(current => { const next = [...current]; const [item] = next.splice(dragged, 1); next.splice(index, 0, item); return next }); setDragged(null) }}>
              <span className="hierarchy-status-grip" draggable={!inherit} onDragStart={event => { event.dataTransfer.effectAllowed = 'move'; setDragged(index) }} onDragEnd={() => setDragged(null)} title="Drag to reorder" aria-hidden="true">⠿</span><input type="color" aria-label={`Color for ${row.name}`} value={row.color} disabled={inherit} onChange={event => edit(index, { color: event.target.value })}/>
              <input aria-label={`Status ${index + 1} name`} value={row.name} disabled={inherit} maxLength={32} onChange={event => edit(index, { name: event.target.value })}/>
              {!inherit && <details className="hierarchy-status-actions"><summary aria-label={`Actions for ${row.name}`}>⋯</summary><div><label>Code<input aria-label={`Status ${index + 1} code`} value={row.code} maxLength={32} onChange={event => edit(index, { code: event.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '') })}/></label><label>Lifecycle<select aria-label={`Lifecycle for ${row.name}`} value={row.category} onChange={event => edit(index, { category: event.target.value as Category })}>{categories.map(group => <option key={group.key} value={group.key}>{group.title}</option>)}</select></label><button type="button" onClick={() => move(index, -1)}>Move up</button><button type="button" onClick={() => move(index, 1)}>Move down</button><button type="button" onClick={() => setRows(current => current.filter((_, rowIndex) => rowIndex !== index))}>Remove</button></div></details>}
            </div>)}
            {!inherit && <button type="button" className="hierarchy-status-add" onClick={() => add(key)}>＋ Add status</button>}
          </section>)}
        </div>
      </div>}
      <footer><span>{kind === 'lists' && inherit ? 'This List follows its Space workflow.' : `${rows.length} statuses configured`}</span><button type="button" className="hierarchy-status-cancel" onClick={onClose}>Cancel</button><button type="button" className="hierarchy-status-apply" disabled={save.isPending || config.isLoading || invalid} onClick={() => save.mutate()}>{save.isPending ? 'Applying…' : 'Apply changes'}</button></footer>
    </section>
  </div>, document.querySelector('.workboard-app') || document.body)
}
