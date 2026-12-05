import axios, { type InternalAxiosRequestConfig } from 'axios'
import { clearTokens, getAccessToken, getRefreshToken, hasRememberedSession, setAccessToken, setRefreshToken } from './tokenStore'

export const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:8000/api/v1'
export const http = axios.create({ baseURL: API_BASE_URL, timeout: 12000, headers: { 'Content-Type': 'application/json' } })

type RetriableRequest = InternalAxiosRequestConfig & { _authRetried?: boolean }
let refreshing: Promise<string> | null = null

export async function refreshAccessToken(): Promise<string> {
  const refresh = getRefreshToken()
  if (!refresh) throw new Error('No refresh token is available.')
  if (!refreshing) {
    refreshing = axios.post(`${API_BASE_URL}/auth/token/refresh/`, { refresh }, { timeout: 12000 })
      .then(({ data }: { data: { access: string; refresh?: string } }) => {
        setAccessToken(data.access)
        if (data.refresh) setRefreshToken(data.refresh, hasRememberedSession())
        return data.access
      })
      .catch((error: unknown) => {
        clearTokens()
        window.dispatchEvent(new Event('auth:expired'))
        throw error
      })
      .finally(() => { refreshing = null })
  }
  return refreshing
}

http.interceptors.request.use((config) => {
  const token = getAccessToken()
  if (token) config.headers.Authorization = `Bearer ${token}`
  const workspaceId = localStorage.getItem('active-workspace-id')
  if (workspaceId && !config.headers['X-Workspace-ID']) config.headers['X-Workspace-ID'] = workspaceId
  return config
})

http.interceptors.response.use(
  (response) => response,
  async (error: unknown) => {
    if (!axios.isAxiosError(error) || error.response?.status !== 401) return Promise.reject(error)
    const request = error.config as RetriableRequest | undefined
    if (!request || request._authRetried || request.url?.includes('/auth/token/refresh/')) return Promise.reject(error)
    request._authRetried = true
    try {
      const token = await refreshAccessToken()
      request.headers.Authorization = `Bearer ${token}`
      return http(request)
    } catch {
      return Promise.reject(error)
    }
  },
)

export function getApiError(error: unknown, fallback = 'Something went wrong. Please try again.') {
  if (!axios.isAxiosError(error)) return fallback
  if (!error.response) return 'We could not reach the server. Check your connection and try again.'
  const data = error.response.data as { detail?: string; [key: string]: unknown } | undefined
  if (data?.detail) return data.detail
  for (const [field, value] of Object.entries(data ?? {})) {
    const message = Array.isArray(value) ? value[0] : value
    if (typeof message === 'string') return field === 'non_field_errors' ? message : `${field.replaceAll('_', ' ')}: ${message}`
  }
  return fallback
}
