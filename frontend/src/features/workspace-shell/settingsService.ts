import { http } from '../../core/api/http'

export type PortalConfigSource = 'ENVIRONMENT'|'PORTAL'
export type PortalEmailConfiguration = {
  host: string; port: number; username: string; use_tls: boolean; use_ssl: boolean
  from_email: string; source: PortalConfigSource; configured: boolean; has_password: boolean; encryption_ready: boolean
}
export type OAuthProvider = 'microsoft'|'google-calendar'|'zoom'
export type PortalOAuthConfiguration = {
  provider: OAuthProvider; client_id: string; tenant_id: string; redirect_uri: string
  source: PortalConfigSource; configured: boolean; has_secret: boolean; encryption_ready: boolean
}
export type EmailConfigurationInput = Pick<PortalEmailConfiguration,'host'|'port'|'username'|'use_tls'|'use_ssl'|'from_email'> & {password?:string}
export type OAuthConfigurationInput = {client_id:string;client_secret?:string;tenant_id?:string}

export const portalSettingsApi = {
  email: async () => (await http.get('/portal-settings/email/')).data as PortalEmailConfiguration,
  saveEmail: async (value:EmailConfigurationInput) => (await http.put('/portal-settings/email/',value)).data as PortalEmailConfiguration,
  testEmail: async (value:EmailConfigurationInput) => (await http.post('/portal-settings/email/test/',value)).data as {sent:boolean;recipient:string},
  resetEmail: async () => (await http.delete('/portal-settings/email/')).data as PortalEmailConfiguration,
  oauth: async (provider:OAuthProvider) => (await http.get(`/portal-settings/oauth/${provider}/`)).data as PortalOAuthConfiguration,
  saveOAuth: async (provider:OAuthProvider,value:OAuthConfigurationInput) => (await http.put(`/portal-settings/oauth/${provider}/`,value)).data as PortalOAuthConfiguration,
  resetOAuth: async (provider:OAuthProvider) => (await http.delete(`/portal-settings/oauth/${provider}/`)).data as PortalOAuthConfiguration,
}
