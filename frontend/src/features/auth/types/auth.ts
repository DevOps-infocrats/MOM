export type UserProfile = {
  id: string
  email: string
  full_name: string
  first_name?: string
  last_name?: string
  phone_number?: string
  verified_login_phone?: string | null
  role: 'ADMIN' | 'MEMBER'
  avatar_url: string
  permissions: string[]
  created_at: string
}

export type AuthTokens = { access: string; refresh: string; user: UserProfile }
