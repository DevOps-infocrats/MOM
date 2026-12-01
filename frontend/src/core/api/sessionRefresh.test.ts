import axios from 'axios'
import MockAdapter from 'axios-mock-adapter'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { API_BASE_URL, http } from './http'
import { clearTokens, getAccessToken, getRefreshToken, hasRememberedSession, setAccessToken, setRefreshToken } from './tokenStore'

const adapter = new MockAdapter(http)

describe('shared API session handling', () => {
  beforeEach(() => {
    clearTokens()
    adapter.reset()
  })

  afterEach(() => {
    clearTokens()
    adapter.reset()
    vi.restoreAllMocks()
  })

  it('refreshes an expired access token, retries the request, and rotates the refresh token', async () => {
    setAccessToken('expired-access')
    setRefreshToken('old-refresh', false)
    const refreshRequest = vi.spyOn(axios, 'post').mockResolvedValue({ data: { access: 'fresh-access', refresh: 'fresh-refresh' } } as never)
    adapter.onGet('/protected').reply((config) => config.headers?.Authorization === 'Bearer fresh-access' ? [200, { ok: true }] : [401, { detail: 'Expired' }])

    const response = await http.get('/protected')

    expect(response.data).toEqual({ ok: true })
    expect(refreshRequest).toHaveBeenCalledWith(`${API_BASE_URL}/auth/token/refresh/`, { refresh: 'old-refresh' }, { timeout: 12000 })
    expect(getAccessToken()).toBe('fresh-access')
    expect(getRefreshToken()).toBe('fresh-refresh')
    expect(hasRememberedSession()).toBe(false)
  })

  it('clears tokens and signals auth expiry when refresh fails', async () => {
    setAccessToken('expired-access')
    setRefreshToken('stale-refresh', true)
    vi.spyOn(axios, 'post').mockRejectedValue(new Error('Refresh rejected'))
    adapter.onGet('/protected').reply(401, { detail: 'Expired' })
    const expired = vi.fn()
    window.addEventListener('auth:expired', expired)

    await expect(http.get('/protected')).rejects.toBeTruthy()

    expect(getAccessToken()).toBeNull()
    expect(getRefreshToken()).toBeNull()
    expect(expired).toHaveBeenCalledOnce()
    window.removeEventListener('auth:expired', expired)
  })

  it('keeps remembered and tab-only refresh tokens in their respective storage', () => {
    setRefreshToken('tab-refresh', false)
    expect(sessionStorage.getItem('workboard.auth.refresh')).toBe('tab-refresh')
    expect(localStorage.getItem('workboard.auth.refresh')).toBeNull()
    setRefreshToken('remembered-refresh', true)
    expect(localStorage.getItem('workboard.auth.refresh')).toBe('remembered-refresh')
    expect(sessionStorage.getItem('workboard.auth.refresh')).toBeNull()
    expect(hasRememberedSession()).toBe(true)
  })
})
