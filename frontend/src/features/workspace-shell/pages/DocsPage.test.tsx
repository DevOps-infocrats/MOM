import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import { http } from '../../../core/api/http'
import { homeApi } from '../../home/homeService'
import DocsPage from './DocsPage'

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const onOpenTask = vi.fn()
  render(<QueryClientProvider client={client}><MemoryRouter><DocsPage workspaceId="w1" workspaceName="Product"
    userId="u1" canUseChat canUseSpaces onOpenTask={onOpenTask}/></MemoryRouter></QueryClientProvider>)
  return onOpenTask
}
const file = { kind: 'attachment', file_id: '1', filename: 'Spec.txt', bytes: 123, uploaded: null, uploader: null,
  task_ref: 't1', context: 'Plan release', portfolios: [{ id: 'p1', name: 'Release' }], version_number: 0 }
const payload = { files: [file], portfolios: [{ id: 'p1', name: 'Release', can_upload: true }], has_more: false, can_upload_workspace: true }

it('searches, scopes files by portfolio, and opens the source task', async () => {
  const request = vi.spyOn(http, 'get').mockResolvedValue({ data: payload })
  const task = { id: 't1', title: 'Plan release' } as Awaited<ReturnType<typeof homeApi.taskForWorkspace>>
  const detail = vi.spyOn(homeApi, 'taskForWorkspace').mockResolvedValue(task)
  try {
    const opened = mount()
    expect(await screen.findByText('Spec.txt')).toBeVisible()
    expect(screen.getByText('Date not recorded')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Plan release' }))
    await waitFor(() => expect(opened).toHaveBeenCalledWith(task))
    fireEvent.click(screen.getByRole('button', { name: 'Portfolio' }))
    await screen.findByText('Spec.txt')
    fireEvent.change(screen.getByRole('combobox', { name: 'Filter by portfolio' }), { target: { value: 'p1' } })
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search files' }), { target: { value: 'release' } })
    await waitFor(() => expect(request).toHaveBeenLastCalledWith('/home/docs/', expect.objectContaining({
      headers: { 'X-Workspace-ID': 'w1' }, params: { scope: 'portfolio', portfolio: 'p1', page: 1, q: 'release' },
    })))
  } finally { request.mockRestore(); detail.mockRestore() }
})

it('uploads to the selected portfolio and shows the destination', async () => {
  const request = vi.spyOn(http, 'get').mockResolvedValue({ data: payload })
  const upload = vi.spyOn(http, 'post').mockResolvedValue({ data: { uploaded: 1 } })
  try {
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Upload files' }))
    fireEvent.change(screen.getByLabelText('Save to'), { target: { value: 'p1' } })
    fireEvent.change(screen.getByLabelText('Choose task attachments'), { target: { files: [new File(['a'], 'report.txt')] } })
    fireEvent.click(screen.getByRole('button', { name: /^Upload$/ }))
    await screen.findByText('File uploaded.')
    expect(upload.mock.calls[0]?.[1]).toBeInstanceOf(FormData)
    expect((upload.mock.calls[0]?.[1] as FormData).get('portfolio')).toBe('p1')
    expect(screen.getByRole('button', { name: 'Portfolio' })).toHaveAttribute('aria-pressed', 'true')
  } finally { request.mockRestore(); upload.mockRestore() }
})
