import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Download, Eye, Paperclip, X } from 'lucide-react'
import { getApiError, http } from '../../../core/api/http'
import './TaskAttachments.css'

const MAX_FILE = 10 * 1024 * 1024
const MAX_TOTAL = 25 * 1024 * 1024
const types = '.pdf,.docx,.xlsx,.pptx,.txt,.csv,.png,.jpg,.jpeg,.webp,.gif'
const sizeLabel = (size: number) => size >= 1024 * 1024
  ? (size / (1024 * 1024)).toFixed(1) + ' MB'
  : Math.max(1, Math.round(size / 1024)) + ' KB'

export function TaskAttachmentPicker({ files, onChange }: { files: File[]; onChange: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  return <section className="task-create-wide task-attachment-picker" aria-label="Task attachments">
    <div className="task-attachment-toolbar">
      <strong>Attachments <small>Optional</small></strong>
      <input ref={input} hidden type="file" multiple accept={types} aria-label="Choose task attachments"
        onChange={event => {
          const chosen = Array.from(event.currentTarget.files || [])
          event.currentTarget.value = ''
          if (!chosen.length) return
          if (chosen.some(file => !types.split(',').includes(file.name.slice(file.name.lastIndexOf('.')).toLowerCase()) || !file.size || file.size > MAX_FILE)) {
            setError('Choose supported, nonempty files up to 10 MB each.')
            return
          }
          const next = [...files, ...chosen]
          if (next.length > 5 || next.reduce((sum, file) => sum + file.size, 0) > MAX_TOTAL) {
            setError('Choose up to 5 files, totaling at most 25 MB.')
            return
          }
          setError('')
          onChange(next)
        }}/>
      <button type="button" className="task-attachment-button" onClick={() => input.current?.click()}>
        <Paperclip size={15} aria-hidden="true"/> Attach files
      </button>
    </div>
    <small>PDF, Office, text, CSV and images · 10 MB per file</small>
    {!!files.length && <ul className="task-attachment-list">{files.map((file, index) => <li key={index}>
      <span>{file.name} <small>{sizeLabel(file.size)}</small></span>
      <button type="button" className="task-attachment-button" aria-label={'Remove ' + file.name}
        onClick={() => { setError(''); onChange(files.filter((_, i) => i !== index)) }}><X size={14} aria-hidden="true"/></button>
    </li>)}</ul>}
    {error && <p role="alert">{error}</p>}
  </section>
}

type Attachment = { id: number; name: string; size: number }

export function TaskTitleAttachments({ taskId, workspaceId, title, uploadRequest = 0 }: { taskId: string; workspaceId: string; title: string; uploadRequest?: number }) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState<Attachment>()
  const previewTrigger = useRef<HTMLButtonElement | null>(null)
  const [showUpload, setShowUpload] = useState(false)
  const [queuedFiles, setQueuedFiles] = useState<File[]>([])
  const uploadArea = useRef<HTMLDivElement>(null)
  const shownRequest = useRef(0)
  const qc = useQueryClient()
  useLayoutEffect(() => {
    if (!uploadRequest || shownRequest.current === uploadRequest) return
    shownRequest.current = uploadRequest
    setOpen(true); setShowUpload(true)
  }, [uploadRequest])
  useLayoutEffect(() => {
    if (open && showUpload) {
      const button = uploadArea.current?.querySelector<HTMLButtonElement>('button')
      button?.scrollIntoView?.({block:'nearest'})
      button?.focus({preventScroll:true})
    }
  }, [open, showUpload, uploadRequest])
  const [downloading, setDownloading] = useState<number>()
  const [error, setError] = useState('')
  const endpoint = '/home/tasks/' + taskId + '/attachments/'
  const headers = { 'X-Workspace-ID': workspaceId }
  const files = useQuery({
    queryKey: ['task-attachments', workspaceId, taskId],
    queryFn: async () => (await http.get<Attachment[]>(endpoint, { headers })).data,
    enabled: open && Boolean(workspaceId),
    retry: false,
  })

  const upload = useMutation({
    mutationFn: async () => {
      const data = new FormData()
      queuedFiles.forEach(file => data.append('attachments', file))
      return http.post(endpoint, data, {headers: {...headers, 'Content-Type':'multipart/form-data'}, timeout:60000})
    },
    onSuccess: async () => {
      setQueuedFiles([]); setShowUpload(false); setError('')
      await Promise.all([
        qc.invalidateQueries({queryKey:['task-attachments', workspaceId, taskId]}),
        qc.invalidateQueries({queryKey:['docs-library']}),
        qc.invalidateQueries({queryKey:['task-popup-activity', workspaceId, taskId]}),
      ])
    },
    onError: error => setError(getApiError(error, 'Could not attach the files. Please try again.')),
  })

  async function download(file: Attachment) {
    setError('')
    setDownloading(file.id)
    try {
      const response = await http.get<Blob>(endpoint + file.id + '/download/', { headers, responseType: 'blob' })
      const url = URL.createObjectURL(response.data)
      const link = document.createElement('a')
      link.href = url
      link.download = file.name
      document.body.append(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch {
      setError('Could not download the attachment. Please try again.')
    } finally {
      setDownloading(undefined)
    }
  }

  return <div className="task-title-attachments">
    <div className="task-title-attachment-row">
      <h1>{title}</h1>
      <button type="button" className="task-attachment-button" aria-label="Task attachments"
        aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}>
        <Paperclip size={16} aria-hidden="true"/> Attachments
      </button>
    </div>
    <section id={id} aria-label="Attached files" hidden={!open}>
      {open && (files.isPending ? <p role="status">Loading attachments…</p> : files.isError
        ? <p role="alert">Could not load attachments. <button type="button" className="task-attachment-button" onClick={() => void files.refetch()}>Retry</button></p>
        : files.data?.length ? <ul className="task-attachment-list">{files.data.map(file => <li key={file.id}>
          <span>{file.name} <small>{sizeLabel(file.size)}</small></span>
          <div className="task-attachment-actions">
            <button type="button" className="task-attachment-button task-attachment-icon" title="Preview file"
              aria-label={'Preview ' + file.name} onClick={event => { previewTrigger.current = event.currentTarget; setError(''); setSelected(file) }}><Eye size={16} aria-hidden="true"/></button>
            <button type="button" className="task-attachment-button task-attachment-icon" title="Download"
              aria-label={'Download ' + file.name} disabled={downloading !== undefined}
              onClick={() => void download(file)}><Download size={16} aria-hidden="true"/></button>
          </div>
        </li>)}</ul> : <p>No attachments yet.</p>)}
      {open && showUpload && <div className="task-popup-upload" ref={uploadArea}>
        <TaskAttachmentPicker files={queuedFiles} onChange={setQueuedFiles}/>
        <div className="task-attachment-actions">
          <button type="button" className="task-attachment-button" disabled={!queuedFiles.length || upload.isPending}
            onClick={() => {setError('');upload.mutate()}}>{upload.isPending ? 'Uploading…' : 'Upload to task'}</button>
          <button type="button" className="task-attachment-button" disabled={upload.isPending}
            onClick={() => {setQueuedFiles([]);setShowUpload(false);setError('')}}>Cancel</button>
        </div>
      </div>}
      {error && <p role="alert">{error}</p>}
    </section>
    {selected && <AttachmentPreview key={selected.id} file={selected} endpoint={endpoint} workspaceId={workspaceId}
      trigger={previewTrigger.current} downloadError={error} onClose={() => setSelected(undefined)} onDownload={() => void download(selected)} downloading={downloading !== undefined}/>}
  </div>
}

type Preview = { kind: 'image' | 'pdf'; url: string } | { kind: 'text'; text: string; truncated: boolean } | { kind: 'unsupported' | 'error' }

const imageTypes: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
}

function AttachmentPreview({ file, endpoint, workspaceId, trigger, downloadError, onClose, onDownload, downloading }: {
  file: Attachment; endpoint: string; workspaceId: string; trigger: HTMLButtonElement | null; downloadError: string; onClose: () => void; onDownload: () => void; downloading: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const headingId = useId()
  const [preview, setPreview] = useState<Preview>()
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    dialog.querySelector<HTMLButtonElement>('[data-close-preview]')?.focus()
    return () => {
      dialog.close()
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [trigger])

  useEffect(() => {
    const ext = file.name.split('.').pop()?.toLowerCase() || ''
    if (!(ext in imageTypes) && !['pdf', 'csv', 'txt'].includes(ext)) {
      setPreview({ kind: 'unsupported' })
      return
    }
    const controller = new AbortController()
    let url: string | undefined
    void (async () => {
      try {
        const { data } = await http.get<Blob>(endpoint + file.id + '/download/', {
          headers: { 'X-Workspace-ID': workspaceId }, responseType: 'blob', signal: controller.signal,
        })
        if (ext === 'txt' || ext === 'csv') {
          const text = await data.slice(0, 250_000).text()
          if (!controller.signal.aborted) setPreview({ kind: 'text', text, truncated: data.size > 250_000 })
          return
        }
        if (ext === 'pdf' && await data.slice(0, 5).text() !== '%PDF-') throw new Error('Invalid PDF')
        if (controller.signal.aborted) return
        url = URL.createObjectURL(new Blob([data], { type: imageTypes[ext] || 'application/pdf' }))
        setPreview({ kind: ext === 'pdf' ? 'pdf' : 'image', url })
      } catch {
        if (!controller.signal.aborted) setPreview({ kind: 'error' })
      }
    })()
    return () => { controller.abort(); if (url) URL.revokeObjectURL(url) }
  }, [file, endpoint, workspaceId])

  return <dialog ref={ref} className="task-attachment-preview" aria-labelledby={headingId}
    onCancel={event => { event.preventDefault(); event.stopPropagation(); onClose() }}
    onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation() }}
    onClick={event => { if (event.target === event.currentTarget) onClose() }}>
    <div className="task-attachment-preview-card">
      <header>
        <h2 id={headingId}>{file.name}</h2>
        <div className="task-attachment-actions">
          <button type="button" className="task-attachment-button task-attachment-icon" title="Download"
            aria-label={'Download ' + file.name} disabled={downloading} onClick={onDownload}><Download size={17} aria-hidden="true"/></button>
          <button type="button" data-close-preview className="task-attachment-button task-attachment-icon" title="Close preview"
            aria-label="Close preview" onClick={onClose}><X size={18} aria-hidden="true"/></button>
        </div>
      </header>
      <div className="task-attachment-preview-body">
        {downloadError && <p role="alert">{downloadError}</p>}
        {!preview ? <p role="status">Loading preview...</p> :
          preview.kind === 'image' ? <img src={preview.url} alt={file.name} onError={() => setPreview({ kind: 'error' })}/> :
          preview.kind === 'pdf' ? <><iframe src={preview.url} title={file.name} sandbox="allow-scripts"/><p>Use the download icon if your browser cannot display the PDF.</p></> :
          preview.kind === 'text' ? <><pre>{preview.text}</pre>{preview.truncated && <p>Preview shortened. Download the file to read the rest.</p>}</> :
          preview.kind === 'error' ? <p role="alert">Could not preview this file. You can still download it.</p> :
          <p>No preview is available for this file type. Use the download icon to open it on your device.</p>}
      </div>
    </div>
  </dialog>
}
