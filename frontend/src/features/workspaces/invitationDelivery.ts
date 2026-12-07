import type { WorkspaceInvitation } from './workspaceService'

export function invitationStatus(invite: WorkspaceInvitation) {
  if (invite.accepted_at) return 'Accepted'
  if (invite.revoked_at) return 'Revoked'
  if (Date.parse(invite.expires_at) <= Date.now()) return 'Expired'
  return 'Pending acceptance'
}

export function invitationDeliveryStatus(invite: WorkspaceInvitation) {
  switch (invite.delivery_state) {
    case 'SENT': return 'Sent to mail server'
    case 'FAILED': return 'Send failed'
    case 'PREVIEW': return 'Preview only'
    case 'URL_REQUIRED': return 'Not sent: invite URL blocked'
    case 'PENDING': return 'Awaiting send'
    default: return 'Delivery not recorded'
  }
}

export function invitationDeliveryMessage(invite: WorkspaceInvitation): string {
  switch(invite.delivery_state) {
    case 'SENT': return 'Invitation submitted to the mail server.'
    case 'PREVIEW': return 'Development preview only. No email was delivered.'
    case 'FAILED': return 'Email could not be sent. Check the mail settings and resend.'
    case 'URL_REQUIRED': return 'Email was not sent. Set FRONTEND_URL to the portal’s public HTTPS address and resend.'
    case 'PENDING': return 'Waiting for email delivery to be attempted.'
    default: return 'Email delivery was not recorded.'
  }
}
