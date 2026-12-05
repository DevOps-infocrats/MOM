import { AxiosHeaders } from 'axios'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { homeApi, type TeamsConnectionStatus } from '../../home/homeService'
import ConnectorsPage from './ConnectorsPage'

vi.mock('../../home/homeService', () => ({ homeApi: {
  connectorAccountStatus: vi.fn(), connectConnectorAccount: vi.fn(), checkConnectorAccount: vi.fn(), disconnectConnectorAccount: vi.fn(),
  teamsStatus: vi.fn(), googleCalendarStatus: vi.fn(), zoomStatus: vi.fn(),
  startTeamsConnect: vi.fn(), startGoogleCalendarConnect: vi.fn(), startZoomConnect: vi.fn(),
  disconnectTeams: vi.fn(), disconnectGoogleCalendar: vi.fn(), disconnectZoom: vi.fn(),
  syncTeamsCalendar: vi.fn(), syncGoogleCalendar: vi.fn(), syncZoomMeetings: vi.fn(),
} }))

const ready: TeamsConnectionStatus = {
  configured: true, connected: false, account: null, connected_at: null, last_synced_at: null, scopes: [],
}
const connected = {
  ...ready, connected: true, account: { name: 'Calendar Test', email: 'calendar@example.test' },
}

function display() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={qc}><ConnectorsPage workspaceId="workspace-a" onClose={vi.fn()}/></QueryClientProvider>)
}

describe('Connector setup and consent', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    window.history.replaceState(null, '', '/workspace/connectors')
    vi.mocked(homeApi.connectorAccountStatus).mockResolvedValue(ready)
    vi.mocked(homeApi.teamsStatus).mockResolvedValue(ready)
    vi.mocked(homeApi.googleCalendarStatus).mockResolvedValue(ready)
    vi.mocked(homeApi.zoomStatus).mockResolvedValue(ready)
  })

  it('shows Microsoft setup with the registered callback and excludes Coming soon apps from Disconnected', async () => {
    const user = userEvent.setup()
    const callback = 'http://127.0.0.1:8000/api/v1/home/teams/callback/'
    vi.mocked(homeApi.teamsStatus).mockResolvedValue({ ...ready, configured: false, redirect_uri: callback })
    display()
    const teams = within(screen.getByRole('article', { name: 'Microsoft Teams' }))
    await user.click(await teams.findByRole('button', { name: 'Setup required' }))
    expect(teams.getByText(callback)).toBeVisible()
    expect(teams.getByText(/MICROSOFT_CLIENT_ID/)).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Disconnected' }))
    expect(screen.queryByRole('article', { name: 'Slack' })).not.toBeInTheDocument()
    expect(screen.getByRole('article', { name: 'Microsoft Teams' })).toBeVisible()
  })

  it('distinguishes a status failure from missing Google setup and lets the user retry', async () => {
    const user = userEvent.setup()
    vi.mocked(homeApi.googleCalendarStatus).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(ready)
    display()
    const google = within(screen.getByRole('article', { name: 'Google Calendar' }))
    await user.click(await google.findByRole('button', { name: 'Retry status' }))
    expect(await google.findByRole('button', { name: 'Connect' })).toBeEnabled()
    expect(homeApi.startGoogleCalendarConnect).not.toHaveBeenCalled()
  })

  it.each([
    ['google-calendar', 'Google Calendar', homeApi.googleCalendarStatus, homeApi.syncGoogleCalendar],
    ['teams', 'Microsoft Teams', homeApi.teamsStatus, homeApi.syncTeamsCalendar],
  ] as const)('opens %s after sign-in without importing until explicitly requested', async (key, name, status, sync) => {
    const user = userEvent.setup()
    vi.mocked(status).mockResolvedValue(connected)
    vi.mocked(sync).mockResolvedValue({ imported: 1, updated: 0, synced_at: '2026-12-05T10:00:00Z' })
    window.history.replaceState({ keep: true }, '', '/workspace/connectors?'+key+'=connected&keep=yes')
    display()
    const provider = within(screen.getByRole('article', { name }))
    const syncButton = await provider.findByRole('button', { name: 'Sync now' })
    expect(sync).not.toHaveBeenCalled()
    expect(window.location.search).toBe('?keep=yes')
    expect(window.history.state).toEqual({ keep: true })
    await user.click(syncButton)
    await waitFor(() => expect(sync).toHaveBeenCalledTimes(1))
  })


  it.each([['gmail', 'Gmail'], ['github', 'GitHub'], ['figma', 'Figma'], ['outlook-calendar', 'Outlook Calendar'], ['outlook-mail', 'Outlook Mail']] as const)('verifies %s without a Sync now action', async (id, label) => {
    const user = userEvent.setup()
    vi.mocked(homeApi.connectorAccountStatus).mockImplementation(async provider => provider === id ? connected : ready)
    vi.mocked(homeApi.checkConnectorAccount).mockResolvedValue({ verified: true })
    display()
    const item = within(screen.getByRole('article', { name: label }))
    await user.click(await item.findByRole('button', { name: 'Manage' }))
    expect(item.queryByRole('button', { name: 'Sync now' })).not.toBeInTheDocument()
    await user.click(item.getByRole('button', { name: 'Check connection' }))
    await waitFor(() => expect(homeApi.checkConnectorAccount).toHaveBeenCalledWith(id))
  })

  it('confirms disconnect and updates the connected state without another import', async () => {
    const user = userEvent.setup()
    vi.mocked(homeApi.googleCalendarStatus).mockResolvedValueOnce(connected).mockResolvedValue(ready)
    vi.mocked(homeApi.disconnectGoogleCalendar).mockResolvedValue({ data: null, status: 204, statusText: 'No Content', headers: {}, config: { headers: new AxiosHeaders() } })
    display()
    const google = within(screen.getByRole('article', { name: 'Google Calendar' }))
    await user.click(await google.findByRole('button', { name: 'Manage' }))
    await user.click(google.getByRole('button', { name: 'Disconnect' }))
    expect(homeApi.disconnectGoogleCalendar).not.toHaveBeenCalled()
    expect(google.getByText(/Existing imported meetings are kept/)).toBeVisible()
    await user.click(google.getByRole('button', { name: 'Confirm disconnect' }))
    expect(await google.findByRole('button', { name: 'Connect' })).toBeVisible()
    expect(homeApi.disconnectGoogleCalendar).toHaveBeenCalledTimes(1)
    expect(homeApi.syncGoogleCalendar).not.toHaveBeenCalled()
  })
})
