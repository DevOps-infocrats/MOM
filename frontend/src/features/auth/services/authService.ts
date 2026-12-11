import { http, refreshAccessToken } from '../../../core/api/http'
import { detachTaskPushDevice } from '../../home/taskPushDevice'
import { clearTokens, getRefreshToken, setAccessToken, setRefreshToken } from '../../../core/api/tokenStore'
import type { AuthTokens, UserProfile } from '../types/auth'

export async function signIn(identifier: string, password: string, remember: boolean) {
  const { data } = await http.post<AuthTokens>('/auth/login/', { identifier, password })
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

export async function updateProfilePhone(phone_number: string) {
  const { data } = await http.patch<UserProfile>('/auth/me/', { phone_number })
  return data
}

export async function signOut() {
  const refresh = getRefreshToken()
  try {
    if (refresh) {
      try { await refreshAccessToken() } finally { await detachTaskPushDevice() }
      const currentRefresh = getRefreshToken()
      if (currentRefresh) await http.post('/auth/logout/', { refresh: currentRefresh })
    } else await detachTaskPushDevice()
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

export async function requestSmsCode(phone: string, password?: string, enrolling = false) {
  const { data } = await http.post<{ challenge_id: string; resend_after: number }>(
    enrolling ? '/auth/phone/request/' : '/auth/otp/request/',
    password === undefined ? { phone } : { phone, password },
  )
  return data
}

export async function getLoginPhoneDeliveryStatus(challengeId: string) {
  const { data } = await http.get<{ status: 'pending' | 'accepted' | 'failed' }>(
    '/auth/phone/status/' + encodeURIComponent(challengeId) + '/',
  )
  return data.status
}

export async function verifyLoginPhone(challenge_id: string, code: string) {
  const { data } = await http.post<{ phone: string }>('/auth/phone/verify/', { challenge_id, code })
  return data
}

export async function signInWithOtp(challenge_id: string, code: string) {
  const { data } = await http.post<AuthTokens>('/auth/otp/verify/', { challenge_id, code })
  setAccessToken(data.access)
  setRefreshToken(data.refresh, false)
  return data.user
}

export type RecoveryChannel = 'email' | 'sms'

export async function requestRecoveryCode(channel: RecoveryChannel, destination: string) {
  const { data } = await http.post<{challenge_id:string;resend_after:number}>('/auth/password-reset/code/', {channel,destination})
  return data
}

export async function confirmRecoveryCode(challenge_id: string, code: string, password: string, password_confirm: string) {
  const { data } = await http.post<{detail:string}>('/auth/password-reset/code/confirm/', {challenge_id,code,password,password_confirm})
  return data.detail
}
