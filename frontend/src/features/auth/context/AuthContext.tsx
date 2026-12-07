import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { clearTokens } from '../../../core/api/tokenStore'
import { restoreUser, signIn, signOut, signUp, updateDisplayName } from '../services/authService'
import type { UserProfile } from '../types/auth'

type AuthContextValue = {
  user: UserProfile | null
  loading: boolean
  login: (email: string, password: string, remember: boolean) => Promise<void>
  register: (email: string, name: string, password: string, confirmation: string) => Promise<void>
  logout: () => Promise<void>
  saveDisplayName: (name: string) => Promise<void>
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let mounted = true
    const expire = () => { clearTokens(); if (mounted) setUser(null) }
    window.addEventListener('auth:expired', expire)
    restoreUser().then((profile) => { if (mounted) setUser(profile) }).catch(() => { clearTokens() }).finally(() => { if (mounted) setLoading(false) })
    return () => { mounted = false; window.removeEventListener('auth:expired', expire) }
  }, [])

  const login = useCallback(async (email: string, password: string, remember: boolean) => {
    setUser(await signIn(email, password, remember))
  }, [])

  const register = useCallback(async (email: string, name: string, password: string, confirmation: string) => {
    setUser(await signUp(email, name, password, confirmation))
  }, [])

  const logout = useCallback(async () => {
    try { await signOut() } finally { setUser(null) }
  }, [])

  const saveDisplayName = useCallback(async (name: string) => {
    const updated = await updateDisplayName(name)
    setUser(current => current?.id === updated.id ? updated : current)
  }, [])

  const value = useMemo(() => ({ user, loading, login, register, logout, saveDisplayName }), [user, loading, login, register, logout, saveDisplayName])
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth() {
  const value = useContext(AuthContext)
  if (!value) throw new Error('useAuth must be used within AuthProvider.')
  return value
}
