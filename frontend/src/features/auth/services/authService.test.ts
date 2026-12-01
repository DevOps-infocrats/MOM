import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearTokens, getRefreshToken, setAccessToken, setRefreshToken } from '../../../core/api/tokenStore'

vi.mock('../../../core/api/http', () => ({
  http: { post: vi.fn().mockResolvedValue({ data: {} }) },
  refreshAccessToken: vi.fn(),
}))

import { http, refreshAccessToken } from '../../../core/api/http'
import { signOut } from './authService'

describe('logout refresh rotation', () => {
  beforeEach(() => {
    clearTokens()
    vi.clearAllMocks()
    setRefreshToken('old-refresh', true)
    vi.mocked(refreshAccessToken).mockImplementation(async () => {
      setAccessToken('new-access')
      setRefreshToken('rotated-refresh', true)
      return 'new-access'
    })
  })

  it('blacklists the rotated refresh token before clearing the client session', async () => {
    await signOut()
    expect(refreshAccessToken).toHaveBeenCalledOnce()
    expect(http.post).toHaveBeenCalledWith('/auth/logout/', { refresh: 'rotated-refresh' })
    expect(getRefreshToken()).toBeNull()
  })
})
