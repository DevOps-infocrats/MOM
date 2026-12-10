import { useEffect, useId, useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Download, FileText, Search, Upload, X } from 'lucide-react'
import { Link } from 'react-router-dom'
import { getApiError, http } from '../../../core/api/http'
import { homeApi, type Task } from '../../home/homeService'
import { TaskAttachmentPicker } from './TaskAttachments'
import './DocsPage.css'

const views = [['all', 'All files'], ['task', 'Task'], ['portfolio', 'Portfolio'], ['workspace', 'Workspace'], ['chat', 'Chat']] as const
type Scope = typeof views[number][0]
type Portfolio = { id: string; name: string; can_upload?: boolean }
type FileRecord = {
  kind: 'attachment' | 'brd' | 'task-chat' | 'portfolio' | 'workspace' | 'chat'
  file_id: string
  filename: string
  bytes: number
  uploaded: string | null
  uploader: string | null
  task_ref: string | null
  context: string | null
  portfolios: Portfolio[]
  version_number: number
}
type Library = { files: FileRecord[]; portfolios: Portfolio[]; has_more: boolean; can_upload_workspace: boolean }
const formatDate = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
const sizes = (bytes: number) => bytes < 1024 ? bytes + ' B' : bytes < 1048576 ? Math.round(bytes / 1024) + ' KB' : (bytes / 1048576).toFixed(1) + ' MB'
const label = (row: FileRecord) => row.kind === 'brd' ? 'BRD · v' + row.version_number
  : ({ attachment: 'Task attachment', 'task-chat': 'Task chat', portfolio: 'Portfolio file', workspace: 'Workspace file', chat: 'Chat attachment' })[row.kind]

export default function DocsPage({ workspaceId, workspaceName, userId, canUseChat, canUseSpaces, onOpenTask }: {
  workspaceId: string; workspaceName: string; userId: string; canUseChat: boolean; canUseSpaces: boolean; onOpenTask: (task: Task) => void
}) {
  const qc = useQueryClient()
  const region = useId()
  const [scope, setScope] = useState<Scope>('all')
  const [portfolio, setPortfolio] = useState('')
  const [search, setSearch] = useState('')
  const [term, setTerm] = useState('')
  const [page, setPage] = useState(1)
  const [showUpload, setShowUpload] = useState(false)
  const [destination, setDestination] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [busy, setBusy] = useState('')
  const [uploading, setUploading] = useState(false)
  const [notice, setNotice] = useState('')
  const [actionError, setActionError] = useState('')
  const headers = { 'X-Workspace-ID': workspaceId }

  useEffect(() => {
    const id = window.setTimeout(() => { setTerm(search.trim()); setPage(1) }, 250)
    return () => window.clearTimeout(id)
  }, [search])

  const library = useQuery({
    queryKey: ['docs-library', userId, workspaceId, scope, portfolio, term, page],
    queryFn: async ({ signal }) => (await http.get<Library>('/home/docs/', {
      signal, headers, params: { scope, page, q: term, portfolio: scope === 'portfolio' && portfolio ? portfolio : undefined },
    })).data,
    retry: false,
  })
  const data = library.data
  const portfolios = data?.portfolios ?? []
  const uploadPortfolios = portfolios.filter(item => item.can_upload)
  const canUpload = Boolean(data?.can_upload_workspace || uploadPortfolios.length)

  function changeScope(value: Scope) {
    setScope(value); setPortfolio(''); setPage(1); setActionError('')
  }

  async function upload(event: FormEvent) {
    event.preventDefault()
    if (!files.length || uploading) return
    setActionError(''); setNotice(''); setUploading(true)
    const form = new FormData()
    files.forEach(file => form.append('attachments', file))
    if (destination) form.append('portfolio', destination)
    try {
      const result = await http.post<{ uploaded: number }>('/home/docs/', form, {
        headers: { ...headers, 'Content-Type': 'multipart/form-data' }, timeout: 60000,
      })
      setFiles([]); setShowUpload(false); setSearch(''); setTerm('')
      changeScope(destination ? 'portfolio' : 'workspace')
      setPortfolio(destination)
      setNotice(result.data.uploaded === 1 ? 'File uploaded.' : result.data.uploaded + ' files uploaded.')
      void qc.invalidateQueries({ queryKey: ['docs-library', userId, workspaceId] })
    } catch (error) {
      setActionError(getApiError(error, 'Could not upload files. Please try again.'))
    } finally {
      setUploading(false)
    }
  }

  async function download(row: FileRecord) {
    setBusy(row.kind + row.file_id); setActionError('')
    try {
      const { data: blob } = await http.get<Blob>('/home/docs/' + row.kind + '/' + encodeURIComponent(row.file_id) + '/download/', {
        headers, responseType: 'blob', timeout: 60000,
      })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url; link.download = row.filename
      document.body.append(link); link.click(); link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch {
      setActionError('Could not download this file. It may have been removed or your access changed.')
    } finally {
      setBusy('')
    }
  }

  async function openTask(id: string) {
    setBusy(id); setActionError('')
    try { onOpenTask(await homeApi.taskForWorkspace(id, workspaceId)) }
    catch { setActionError('Could not open this task. It may have moved or your access changed.') }
    finally { setBusy('') }
  }

  return <main className="docs-library" aria-labelledby={region}>
    <header className="docs-heading">
      <div><span className="docs-eyebrow">{workspaceName}</span><h1 id={region}>Docs</h1>
        </div>
      {canUpload && <button type="button" className={showUpload ? 'docs-control' : 'home-primary'} aria-expanded={showUpload}
        onClick={() => { setDestination(scope === 'portfolio' && uploadPortfolios.some(item => item.id === portfolio)
          ? portfolio : data?.can_upload_workspace ? '' : uploadPortfolios[0]?.id ?? ''); setShowUpload(!showUpload); setActionError('') }}>
        {showUpload ? <X size={16}/> : <Upload size={16}/>} {showUpload ? 'Cancel' : 'Upload files'}
      </button>}
    </header>

    {showUpload && <form className="docs-upload" onSubmit={event => void upload(event)}>
      <label>Save to<select value={destination} onChange={event => setDestination(event.target.value)} disabled={uploading}>
        {data?.can_upload_workspace && <option value="">Workspace files</option>}
        {uploadPortfolios.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
      <TaskAttachmentPicker files={files} onChange={setFiles}/>
      <button type="submit" className="home-primary" disabled={!files.length || uploading}>{uploading ? 'Uploading…' : 'Upload'}</button>
    </form>}

    <section className="docs-panel" aria-label="Workspace files">
      <div className="docs-toolbar">
        <div className="docs-views" aria-label="File scope" role="group">
          {views.filter(([value]) => (value !== 'chat' || canUseChat) && (value !== 'portfolio' || canUseSpaces)).map(([value, title]) => <button key={value} type="button"
            aria-pressed={scope === value} onClick={() => changeScope(value)}>{title}</button>)}
        </div>
        <div className="docs-filters">
          {scope === 'portfolio' && <select aria-label="Filter by portfolio" value={portfolio} onChange={event => { setPortfolio(event.target.value); setPage(1) }}>
            <option value="">All portfolios</option>
            {portfolios.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>}
          <div className="docs-search"><Search size={16} aria-hidden="true"/>
            <input type="search" aria-label="Search files" placeholder="Search files or tasks…" value={search} maxLength={240}
              onChange={event => setSearch(event.target.value)}/></div>
        </div>
      </div>
      {notice && <p className="docs-feedback" role="status">{notice}</p>}
      {actionError && <p className="docs-feedback docs-error" role="alert">{actionError}</p>}
      {library.isPending ? <p role="status" className="docs-empty">Loading files…</p> : library.isError ?
        <p className="docs-empty" role="alert">{getApiError(library.error, 'Could not load files.')} <button type="button" className="docs-control" onClick={() => void library.refetch()}>Retry</button></p>
        : data?.files.length ? <div className="docs-table-wrap">
          <table><thead><tr><th scope="col">File</th><th scope="col">Location</th><th scope="col">Uploaded</th><th scope="col"><span className="docs-sr-only">Actions</span></th></tr></thead>
            <tbody>{data.files.map(row => <tr key={row.kind + row.file_id}>
              <td><div className="docs-file"><span className="docs-file-icon"><FileText size={18} aria-hidden="true"/></span>
                <div><strong>{row.filename}</strong><small>{label(row)} · {sizes(row.bytes)}</small></div></div></td>
              <td>
                {row.task_ref ? <button className="docs-link" type="button" disabled={Boolean(busy)} onClick={() => void openTask(row.task_ref!)}>{row.context}</button>
                  : <span>{row.kind === 'chat' ? row.context || 'Private conversation' : row.kind === 'workspace' ? 'Workspace files' : ''}</span>}
                {row.portfolios.length > 0 && <div className="docs-portfolio-links">{row.portfolios.map(item => <Link key={item.id}
                  to={'/workspace/spaces?' + new URLSearchParams({ workspace: workspaceId, portfolio: item.id }).toString()}>{item.name}</Link>)}</div>}
              </td>
              <td>{row.uploaded ? <time dateTime={row.uploaded}>{formatDate.format(new Date(row.uploaded))}</time> : 'Date not recorded'}
                {row.uploader && <small>{row.uploader}</small>}</td>
              <td><button className="docs-control docs-download" title="Download" aria-label={'Download ' + row.filename} type="button"
                disabled={Boolean(busy)} onClick={() => void download(row)}><Download size={17}/></button></td>
            </tr>)}</tbody>
          </table>
        </div> : <div className="docs-empty"><FileText size={25} aria-hidden="true"/><b>{term || portfolio ? 'No matching files' : 'No files here yet'}</b>
          <p>{term || portfolio ? 'Try a different search or portfolio.' : 'Uploads appear here as soon as they are added.'}</p>
          {(term || portfolio) && <button type="button" className="docs-control" onClick={() => { setSearch(''); setTerm(''); setPortfolio(''); setPage(1) }}>Clear filters</button>}
        </div>}
      {(page > 1 || data?.has_more) && <div className="docs-pagination" aria-label="File pages">
        <button className="docs-control" type="button" disabled={page === 1 || library.isPending} onClick={() => setPage(p => p - 1)}>Previous</button>
        <span>Page {page}</span>
        <button className="docs-control" type="button" disabled={!data?.has_more} onClick={() => setPage(p => p + 1)}>Next</button>
      </div>}
    </section>
  </main>
}
