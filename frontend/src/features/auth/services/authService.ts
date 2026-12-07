import { http, refreshAccessToken } from '../../../core/api/http'
import { clearTokens, getRefreshToken, setAccessToken, setRefreshToken } from '../../../core/api/tokenStore'
import type { AuthTokens, UserProfile } from '../types/auth'

export async function signIn(email: string, password: string, remember: boolean) {
  const { data } = await http.post<AuthTokens>('/auth/login/', { email, password })
  setAccessToken(data.access)
  setRefreshToken(data.refresh, remember)
  return data.user
}

export async function signUp(email: string, full_name: string, password: string, password_confirm: string) {
  await http.post('/auth/register/', { email, full_name, password, password_confirm })
  return signIn(email, password, false)
}

export async function restoreUser(): Promise<UserProfile> {
  await refreshAccessToken()
  const { data } = await http.get<UserProfile>('/auth/me/')
  return data
}

export async function updateDisplayName(full_name: string) {
  const { data } = await http.patch<UserProfile>('/auth/me/', { full_name })
  return data
}

export async function signOut() {
  const refresh = getRefreshToken()
  try {
    if (refresh) {
      await refreshAccessToken()
      const currentRefresh = getRefreshToken()
      if (currentRefresh) await http.post('/auth/logout/', { refresh: currentRefresh })
    }
  } finally {
    clearTokens()
  }
}

export async function requestPasswordReset(email: string) {
  const { data } = await http.post<{ detail: string }>('/auth/password-reset/', { email })
  return data.detail
}

export async function confirmPasswordReset(uid: string, token: string, password: string, password_confirm: string) {
  const { data } = await http.post<{ detail: string }>('/auth/password-reset/confirm/', { uid, token, password, password_confirm })
  return data.detail
}

export async function completeAccountSetup(input: { email:string; temporary_password:string; first_name:string; last_name:string; phone_number:string; password:string; password_confirm:string }) {
  const { data } = await http.post<{ detail:string }>('/auth/account-setup/', input)
  return data.detail
}
