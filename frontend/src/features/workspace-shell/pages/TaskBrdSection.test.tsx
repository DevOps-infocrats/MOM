import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { http } from '../../../core/api/http'
import TaskBrdSection from './TaskBrdSection'

vi.mock('../../../core/api/http', () => ({ http: { get: vi.fn(), post: vi.fn() }, getApiError: () => 'Upload failed' }))

function show() {
  return render(<QueryClientProvider client={new QueryClient()}><TaskBrdSection taskId="task-a" workspaceId="ws-a"/></QueryClientProvider>)
}

describe('task BRD', () => {
  beforeEach(() => vi.resetAllMocks())

  it('attaches a document, then shows the saved filename and download action', async () => {
    vi.mocked(http.get).mockResolvedValue({ data: { document: null, can_upload: true } })
    const file = new File(['%PDF-1.7'], 'requirements.pdf', { type: 'application/pdf' })
    vi.mocked(http.post).mockResolvedValue({ data: { document: { version: 1, name: file.name, size: file.size, uploaded_at: '2026-12-08' }, can_upload: true } })
    show()
    fireEvent.change(await screen.findByLabelText('Attach BRD'), { target: { files: [file] } })
    fireEvent.click(screen.getByRole('button', { name: 'Upload BRD' }))
    expect(await screen.findByRole('button', { name: 'Download BRD' })).toBeVisible()
    expect(screen.getByText(file.name)).toBeVisible()
    const [url, data, config] = vi.mocked(http.post).mock.calls[0]
    expect(url).toBe('/home/tasks/task-a/brd/')
    expect((data as FormData).get('file')).toBe(file)
    expect(config?.headers?.['X-Workspace-ID']).toBe('ws-a')
  })

  it('uploads the next version only after confirmation and shows the previous version', async () => {
    const old = { version: 1, name: 'original.docx', size: 2048, uploaded_at: '2026-12-08' }
    const file = new File(['%PDF-1.7'], 'revised.pdf', { type: 'application/pdf' })
    vi.mocked(http.get).mockResolvedValue({ data: { document: old, can_upload: true } })
    vi.mocked(http.post).mockResolvedValue({ data: { document: { ...old, version: 2, name: file.name }, versions: [{ ...old, version: 2, name: file.name }, old], can_upload: true } })
    show()
    const picker = await screen.findByLabelText('Upload new version')
    fireEvent.change(picker, { target: { files: [file] } })
    expect(screen.getByText(old.name)).toBeVisible()
    expect(screen.getByText(file.name)).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByText(file.name)).not.toBeInTheDocument()
    expect(http.post).not.toHaveBeenCalled()
    fireEvent.change(picker, { target: { files: [file] } })
    fireEvent.click(screen.getByRole('button', { name: 'Save Version 2' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Version 2 saved.')
    expect(screen.getByText(file.name)).toBeVisible()
    expect(screen.getByText('Version 2 (current)', { exact: false })).toBeVisible()
    fireEvent.click(screen.getByText('Version history (1 earlier)'))
    expect(screen.getByText(old.name)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Download Version 1' })).toBeVisible()
  })

  it('rejects invalid files without uploading', async () => {
    vi.mocked(http.get).mockResolvedValue({ data: { document: null, can_upload: true } })
    show()
    const file = new File(['Text'], 'requirements.txt', { type: 'text/plain' })
    fireEvent.change(await screen.findByLabelText('Attach BRD'), { target: { files: [file] } })
    expect(screen.getByRole('alert')).toHaveTextContent('Choose a nonempty PDF or DOCX up to 10 MB.')
    expect(screen.queryByRole('button', { name: 'Upload BRD' })).not.toBeInTheDocument()
    expect(http.post).not.toHaveBeenCalled()
  })

  it('shows a document but not an upload control to a read-only user', async () => {
    vi.mocked(http.get).mockResolvedValue({ data: { document: { version: 1, name: 'requirements.docx' }, can_upload: false } })
    show()
    expect(await screen.findByText('requirements.docx')).toBeVisible()
    expect(screen.queryByLabelText('Attach BRD')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Upload new version' })).not.toBeInTheDocument()
  })
})
