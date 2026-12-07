import { useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { Plus, Settings, X } from 'lucide-react'
import { toast } from 'sonner'
import { homeApi, type TaskStatus } from '../../home/homeService'
import './TaskStatusManager.css'

type Category = NonNullable<TaskStatus['category']>
const groups: { category: Category; title: string }[] = [
  { category: 'NOT_STARTED', title: 'Not started' },
  { category: 'ACTIVE', title: 'Active' },
  { category: 'DONE', title: 'Done' },
  { category: 'CLOSED', title: 'Closed' },
]
const builtIn = [
  { name: 'Assigned', category: 'NOT_STARTED', color: '#87909E' },
  { name: 'In Progress', category: 'ACTIVE', color: '#3086E8' },
  { name: 'Deployed', category: 'ACTIVE', color: '#8B5CF6' },
  { name: 'Testing', category: 'ACTIVE', color: '#E6A32E' },
  { name: 'Done', category: 'DONE', color: '#32A86D' },
  { name: 'Blocked', category: 'ACTIVE', color: '#E57E2A' },
] as const

export function TaskStatusManager({ statuses, canManage, onChanged }: {
  statuses: TaskStatus[]
  canManage: boolean
  onChanged: () => Promise<unknown>
}) {
  const [newCategory, setNewCategory] = useState<Category>('ACTIVE')
  const [newName, setNewName] = useState('')
  const [newColor, setNewColor] = useState('#6654D9')
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(false)
  const headingId=useId(), descriptionId=useId()
  const dialog=useRef<HTMLDialogElement>(null)
  const trigger=useRef<HTMLButtonElement>(null)
  const closeButton=useRef<HTMLButtonElement>(null)
  const createInput=useRef<HTMLInputElement>(null)
  useLayoutEffect(()=>{
    if(!open||!dialog.current)return
    const modal=dialog.current
    const opener=trigger.current
    modal.showModal()
    closeButton.current?.focus()
    return ()=>{
      if(modal.open)modal.close()
      if(opener?.isConnected)opener.focus({preventScroll:true})
    }
  },[open])
  const close=()=>{if(!busy)setOpen(false)}
  const addIn=(category:Category)=>{
    setNewCategory(category)
    requestAnimationFrame(()=>createInput.current?.focus())
  }
  const refresh = async () => { await onChanged() }
  const create = async (event: FormEvent) => {
    event.preventDefault()
    if (!newName.trim() || busy) return
    setBusy(true)
    try {
      await homeApi.addStatus({ name: newName.trim(), category: newCategory, color: newColor, position: statuses.length })
      setNewName('')
      toast.success(`Status added to ${groups.find(group => group.category === newCategory)?.title}`)
      await refresh()
    } catch { toast.error('Could not add status. Choose a unique name and try again.') }
    finally { setBusy(false) }
  }
  const edit = async (id: string, change: Partial<Pick<TaskStatus, 'name'|'category'|'color'|'position'>>) => {
    if (busy) return
    setBusy(true)
    try { await homeApi.updateStatus(id, change); await refresh() }
    catch { toast.error('Could not update this status. Move tasks first if changing its lifecycle category.') }
    finally { setBusy(false) }
  }
  const remove = async (item: TaskStatus) => {
    if (busy) return
    setBusy(true)
    try { await homeApi.deleteStatus(item.id); await refresh(); toast.success('Status removed') }
    catch { toast.error('Move active tasks to another status before removing it.') }
    finally { setBusy(false) }
  }
  const move = async (items: TaskStatus[], index: number, direction: -1|1) => {
    if (!items[index + direction] || busy) return
    setBusy(true)
    try {
      const reordered = [...items]
      ;[reordered[index], reordered[index + direction]] = [reordered[index + direction], reordered[index]]
      await homeApi.reorderStatuses(reordered.map(item => item.id))
      await refresh()
    } catch { toast.error('Could not reorder statuses. Refresh and try again.') }
    finally { setBusy(false) }
  }
  return <div className="task-status-manager">
    <button ref={trigger} type="button" className="task-status-manager-trigger" aria-haspopup="dialog" onClick={()=>setOpen(true)}><Settings size={15} aria-hidden="true"/> Manage columns <span>{statuses.length} custom</span></button>
    {open&&<dialog ref={dialog} className="task-status-manager-dialog" aria-labelledby={headingId} aria-describedby={descriptionId} onCancel={event=>{event.preventDefault();close()}}>
      <header className="task-status-manager-head"><div><span>Workspace workflow</span><h2 id={headingId}>Manage board columns</h2></div><button ref={closeButton} type="button" aria-label="Close status manager" disabled={busy} onClick={close}><X size={18} aria-hidden="true"/></button></header>
      <div className="task-status-manager-body">
      <p id={descriptionId}>Create and organize the columns used by workspace tasks. Lists can define their own workflow.</p>
      <div className="task-status-groups">{groups.map(group => {
        const items = statuses.filter(item => (item.category || 'ACTIVE') === group.category).sort((a,b) => a.position - b.position || a.name.localeCompare(b.name))
        return <section className="task-status-group" key={group.category}>
          <header><h3>{group.title}</h3>{canManage && <button type="button" aria-label={`Add ${group.title} status`} disabled={busy} onClick={() => addIn(group.category)}><Plus size={16}/></button>}</header>
          {builtIn.filter(item => item.category === group.category).map(item => <div className="task-status-built-in" key={item.name}><i style={{background:item.color}}/>{item.name}<small>Built in</small></div>)}
          {items.map((item,index) => <div className="task-status-setting" key={item.id}>
            <input aria-label={`Status name ${item.name}`} key={`${item.id}-${item.name}`} defaultValue={item.name} disabled={!canManage || busy} onBlur={event => { const name = event.target.value.trim(); if (name && name !== item.name) void edit(item.id,{name}) }}/>
            <select aria-label={`Status category ${item.name}`} value={item.category || 'ACTIVE'} disabled={!canManage || busy} onChange={event => void edit(item.id,{category:event.target.value as Category})}>{groups.map(option => <option key={option.category} value={option.category}>{option.title}</option>)}</select>
            <input aria-label={`Status color ${item.name}`} type="color" value={item.color} disabled={!canManage || busy} onChange={event => void edit(item.id,{color:event.target.value})}/>
            {canManage && <div className="task-status-row-actions"><button type="button" aria-label={`Move ${item.name} up`} disabled={busy || index === 0} onClick={() => void move(items,index,-1)}>↑</button><button type="button" aria-label={`Move ${item.name} down`} disabled={busy || index === items.length-1} onClick={() => void move(items,index,1)}>↓</button><button type="button" disabled={busy} onClick={() => void remove(item)}>Remove</button></div>}
          </div>)}
          {canManage && newCategory === group.category && <form className="task-status-create" onSubmit={event => void create(event)}><input ref={createInput} aria-label="New task status" maxLength={80} disabled={busy} placeholder={`Add ${group.title.toLowerCase()} status`} value={newName} onChange={event => setNewName(event.target.value)}/><input aria-label="New status color" type="color" disabled={busy} value={newColor} onChange={event => setNewColor(event.target.value)}/><button type="submit" disabled={busy || !newName.trim()}><Plus size={15}/> Add status</button></form>}
        </section>
      })}</div>
      {!canManage && <p>You need permission to change shared statuses.</p>}
      </div>
      <footer className="task-status-manager-footer"><span>{statuses.length} custom {statuses.length===1?'status':'statuses'}</span><button type="button" className="home-primary" disabled={busy} onClick={close}>Done</button></footer>
    </dialog>}
  </div>
}
