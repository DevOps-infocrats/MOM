import { useEffect, useId, useRef } from 'react'
import { Building2, Plus, X } from 'lucide-react'
import './CreateWorkspaceDialog.css'

type Props = { name: string; dark: boolean; pending: boolean; error?: string; onChange: (name: string) => void; onClose: () => void; onCreate: () => void }

export default function CreateWorkspaceDialog({ name, dark, pending, error, onChange, onClose, onCreate }: Props) {
  const id = useId()
  const ref = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const dialog = ref.current
    const previous = document.activeElement
    if (!dialog) return
    if (typeof dialog.showModal === 'function') dialog.showModal()
    else dialog.setAttribute('open', '')
    input.current?.focus()
    return () => {
      if (typeof dialog.close === 'function') dialog.close()
      else dialog.removeAttribute('open')
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true })
    }
  }, [])
  useEffect(() => { if (error) input.current?.focus() }, [error])
  const close = () => { if (!pending) onClose() }

  return <dialog ref={ref} className={'create-workspace-dialog' + (dark ? ' is-dark' : '')} aria-modal="true" aria-labelledby={id + '-title'} aria-describedby={id + '-purpose'}
    onCancel={event => { event.preventDefault(); close() }}
    onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() } }}
    onClick={event => { if (event.target === event.currentTarget) { const rect = event.currentTarget.getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close() } }}>
    <form aria-busy={pending} onSubmit={event => { event.preventDefault(); if (!pending && name.trim()) onCreate() }}>
      <header className="create-workspace-header">
        <span className="create-workspace-icon"><Building2 size={22} aria-hidden="true"/></span>
        <button type="button" className="create-workspace-close" aria-label="Close create workspace" onClick={close} disabled={pending}><X size={20} aria-hidden="true"/></button>
        <h2 id={id + '-title'}>Create workspace</h2>
        <p id={id + '-purpose'}>Keep a team's people, projects, and tasks together in one place.</p>
      </header>
      <div className="create-workspace-fields">
        <label htmlFor={id + '-name'}>Workspace name</label>
        <input ref={input} id={id + '-name'} value={name} onChange={event => onChange(event.target.value)} readOnly={pending} required maxLength={120}
          placeholder="e.g. Product Design" aria-describedby={id + '-hint' + (error ? ' ' + id + '-error' : '')}/>
        <small id={id + '-hint'}>Choose a name your team will recognize.</small>
        {error && <p id={id + '-error'} role="alert">{error}</p>}
      </div>
      <footer className="create-workspace-footer">
        <button type="button" onClick={close} disabled={pending}>Cancel</button>
        <button className="create-workspace-submit" type="submit" disabled={pending || !name.trim()}>
          {!pending && <Plus size={16} aria-hidden="true"/>}{pending ? 'Creating workspace...' : 'Create workspace'}
        </button>
      </footer>
    </form>
  </dialog>
}
