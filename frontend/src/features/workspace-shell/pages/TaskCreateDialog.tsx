import { useLayoutEffect, useRef, type FormEventHandler, type ReactNode } from 'react'
import { ListTodo, X } from 'lucide-react'
import './TaskCreateDialog.css'

type Props = {
  workspace: string
  portfolio?: string
  project?: string
  parentTitle?: string
  busy: boolean
  canSubmit: boolean
  onClose: () => void
  onSubmit: FormEventHandler<HTMLFormElement>
  feedback?: ReactNode
  children: ReactNode
}

export function TaskCreateDialog({ workspace, portfolio, project, parentTitle, busy, canSubmit, onClose, onSubmit, feedback, children }: Props) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    const trigger = document.activeElement
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    dialog.showModal()
    dialog.querySelector<HTMLInputElement>('[data-task-autofocus]')?.focus()
    return () => {
      dialog.close()
      document.body.style.overflow = overflow
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [])

  return (
    <dialog ref={ref} className="task-create-dialog" aria-labelledby="new-task-heading" aria-describedby="new-task-context"
      onCancel={event => { event.preventDefault(); if (!busy) onClose() }}
      onMouseDown={event => {
        if (busy || event.target!==event.currentTarget) return
        const bounds=event.currentTarget.getBoundingClientRect()
        if(event.clientX<bounds.left||event.clientX>bounds.right||event.clientY<bounds.top||event.clientY>bounds.bottom)onClose()
      }}>
      <form onSubmit={onSubmit} aria-busy={busy}>
        <header className="task-create-heading">
          <div className="task-create-mark"><ListTodo size={21} aria-hidden="true" /></div>
          <div className="task-create-heading-copy">
            <h2 id="new-task-heading">{parentTitle?'Create a subtask':'Create a task'}</h2>
            <p id="new-task-context">{parentTitle?<>Parent task: <strong>{parentTitle}</strong></>:<>Workspace: <strong>{workspace}</strong>{project&&<> / Project: <strong>{project}</strong></>}{portfolio&&<> / Portfolio: <strong>{portfolio}</strong></>}</>}</p>
          </div>
          <button type="button" className="task-create-close" aria-label="Close new task" onClick={onClose} disabled={busy}><X size={20} aria-hidden="true" /></button>
        </header>
        <div className="task-create-body">
          <fieldset className="task-create-fields" disabled={busy}>{children}</fieldset>
        </div>
        <footer className="task-create-footer">
          {feedback}
          <div className="task-create-footer-row">
            <span><span aria-hidden="true">*</span> Task name is required</span>
            <div className="task-create-actions">
              <button type="button" className="task-create-cancel" onClick={onClose} disabled={busy}>Cancel</button>
              <button type="submit" className="task-create-submit" disabled={!canSubmit}>{busy ? 'Creating…' : parentTitle?'Create subtask':'Create task'}</button>
            </div>
          </div>
        </footer>
      </form>
    </dialog>
  )
}
