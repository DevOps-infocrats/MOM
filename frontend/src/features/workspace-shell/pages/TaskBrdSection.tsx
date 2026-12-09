import { useId, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Download, FileText, Paperclip, Upload } from 'lucide-react'
import { getApiError, http } from '../../../core/api/http'
import './TaskBrdSection.css'

type Brd = { version: number; name: string; size: number; uploaded_at: string }
type BrdStatus = { document: Brd | null; versions: Brd[]; can_upload: boolean }

export default function TaskBrdSection({ taskId, workspaceId }: { taskId: string; workspaceId: string }) {
  const input = useId()
  const fileInput = useRef<HTMLInputElement>(null)
  const pickerButton = useRef<HTMLButtonElement>(null)
  const queryClient = useQueryClient()
  const [chosen, setChosen] = useState<File | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const endpoint = '/home/tasks/' + taskId + '/brd/'
  const headers = { 'X-Workspace-ID': workspaceId }
  const queryKey = ['task-brd', workspaceId, taskId]
  const details = useQuery({
    queryKey,
    queryFn: async () => (await http.get<BrdStatus>(endpoint, { headers })).data,
    retry: false,
  })
  const upload = useMutation({
    mutationFn: async (file: File) => {
      const body = new FormData()
      body.append('file', file)
      return (await http.post<BrdStatus>(endpoint, body, { headers: { ...headers, 'Content-Type': 'multipart/form-data' } })).data
    },
    onSuccess: async data => {
      await queryClient.cancelQueries({ queryKey })
      queryClient.setQueryData(queryKey, data)
      setChosen(null)
      setError('')
      setNotice('Version ' + data.document?.version + ' saved.')
    },
    onError: value => setError(getApiError(value, 'Could not attach the BRD. Please try again.')),
  })
  const download = useMutation({
    mutationFn: async (file: Brd) => {
      const response = await http.get<Blob>(endpoint + 'download/', { headers, params: { version: file.version }, responseType: 'blob' })
      const url = URL.createObjectURL(response.data)
      const link = document.createElement('a')
      link.href = url
      link.download = file.name
      document.body.append(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    },
    onError: () => setError('Could not download the BRD. Please try again.'),
  })
  const current = details.data?.document
  const nextVersion = (current?.version || 0) + 1
  const previous = (details.data?.versions || []).filter(file => file.version !== current?.version)
  const pickerLabel = current ? 'Upload new version' : 'Attach BRD'
  const fileMeta = (file: { name: string; size: number }) => {
    const format = file.name.toLowerCase().endsWith('.pdf') ? 'PDF' : 'DOCX'
    if (!file.size) return format
    const unit = file.size >= 1024 * 1024 ? 'MB' : 'KB'
    const size = file.size / (unit === 'MB' ? 1024 * 1024 : 1024)
    return format + ' / ' + Math.max(0.1, Number(size.toFixed(1))) + ' ' + unit
  }
  return <section className="task-read-section task-brd-section" aria-labelledby={input + '-heading'}>
    <header><h2 id={input + '-heading'}><Paperclip size={16} aria-hidden="true"/> Business Requirements Document (BRD)</h2></header>
    {details.isPending ? <p className="task-brd-feedback" role="status">Loading BRD.</p> : details.isError ?
      <div className="task-brd-feedback" role="alert">Could not load the BRD. <button type="button" className="task-brd-action" onClick={() => void details.refetch()}>Retry</button></div> :
      <>
        <div className="task-brd-card">
          <span className="task-brd-icon"><FileText size={19} aria-hidden="true"/></span>
          <div className="task-brd-copy">
            <strong>{current ? current.name : 'No BRD attached yet'}</strong>
            <small id={input + '-help'}>{current
              ? 'Version ' + current.version + ' (current) / ' + fileMeta(current)
              : details.data?.can_upload ? 'PDF or DOCX, up to 10 MB.' : 'No requirements document is available for this task.'}</small>
          </div>
          <div className="task-brd-actions">
            {current && <button type="button" className="task-brd-action" disabled={download.isPending}
              onClick={() => { setError(''); download.mutate(current) }}><Download size={15} aria-hidden="true"/> {download.isPending ? 'Downloading...' : 'Download BRD'}</button>}
            {details.data?.can_upload && <span className="task-brd-control">
              <input ref={fileInput} id={input} tabIndex={-1} type="file" accept=".pdf,.docx" className="task-brd-input" disabled={upload.isPending}
                aria-label={pickerLabel} aria-describedby={current ? input + '-replace-help' : input + '-help'}
                onChange={event => {
                  const file = event.currentTarget.files?.[0]
                  event.currentTarget.value = ''
                  if (!file) return
                  setNotice('')
                  setError('')
                  setChosen(null)
                  if (!/\.(pdf|docx)$/i.test(file.name) || !file.size || file.size > 10 * 1024 * 1024) {
                    setError('Choose a nonempty PDF or DOCX up to 10 MB.')
                    return
                  }
                  setChosen(file)
                }}/>
              <button ref={pickerButton} type="button" className="task-brd-action task-brd-primary" disabled={upload.isPending} onClick={() => fileInput.current?.click()}><Upload size={15} aria-hidden="true"/> {pickerLabel}</button>
            </span>}
          </div>
        </div>
        {current && details.data?.can_upload && <small className="task-brd-hint" id={input + '-replace-help'}>PDF or DOCX, up to 10 MB. Previous versions are kept.</small>}
        {chosen && <div className="task-brd-card task-brd-pending">
          <span className="task-brd-icon"><Upload size={19} aria-hidden="true"/></span>
          <div className="task-brd-copy"><strong>{chosen.name}</strong><small>{current ? 'Ready to upload as Version ' + nextVersion + '. The previous version will be kept.' : 'Ready to upload as Version 1.'}</small></div>
          <div className="task-brd-actions">
            <button type="button" className="task-brd-action" disabled={upload.isPending} onClick={() => { setChosen(null); setError(''); pickerButton.current?.focus() }}>Cancel</button>
            <button type="button" className="task-brd-action task-brd-primary" disabled={upload.isPending}
              onClick={() => { setError(''); upload.mutate(chosen) }}>{upload.isPending ? 'Uploading...' : current ? 'Save Version ' + nextVersion : 'Upload BRD'}</button>
          </div>
        </div>}
        {!!previous.length && <details className="task-brd-history">
          <summary>Version history ({previous.length} earlier)</summary>
          <ul>{previous.map(file => <li key={file.version}>
            <div className="task-brd-copy"><strong>{file.name}</strong><small>Version {file.version} / {fileMeta(file)}</small></div>
            <button type="button" className="task-brd-action" disabled={download.isPending}
              onClick={() => { setError(''); download.mutate(file) }}><Download size={15} aria-hidden="true"/> Download Version {file.version}</button>
          </li>)}</ul>
        </details>}
        {notice && <p className="task-brd-feedback task-brd-success" role="status">{notice}</p>}
      </>}
    {error && <p className="task-brd-feedback task-brd-error" role="alert">{error}</p>}
  </section>
}
