const REFRESH_KEY = 'workboard.auth.refresh'
let accessToken: string | null = null

export function getAccessToken() { return accessToken }
export function setAccessToken(token: string | null) { accessToken = token }

export function getRefreshToken(): string | null {
  return localStorage.getItem(REFRESH_KEY) ?? sessionStorage.getItem(REFRESH_KEY)
}

export function hasRememberedSession(): boolean {
  return localStorage.getItem(REFRESH_KEY) !== null
}

export function setRefreshToken(token: string, remember: boolean) {
  localStorage.removeItem(REFRESH_KEY)
  sessionStorage.removeItem(REFRESH_KEY)
  ;(remember ? localStorage : sessionStorage).setItem(REFRESH_KEY, token)
}

export function clearTokens() {
  accessToken = null
  localStorage.removeItem(REFRESH_KEY)
  sessionStorage.removeItem(REFRESH_KEY)
}
