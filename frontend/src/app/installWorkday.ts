type BrowserInstallPrompt = Event & {
  prompt(): Promise<unknown>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

let availablePrompt: BrowserInstallPrompt | undefined
let installedInSession = false

// Imported at startup, before the lazy workspace screen, to retain an early prompt.
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault()
  availablePrompt = event as BrowserInstallPrompt
})
window.addEventListener('appinstalled', () => {
  installedInSession = true
  availablePrompt = undefined
})

export async function requestWorkdayInstall(): Promise<'prompted' | 'instructions' | 'installed'> {
  if (installedInSession || window.matchMedia?.('(display-mode: standalone)')?.matches
    || (navigator as Navigator & { standalone?: boolean }).standalone) return 'installed'
  const event = availablePrompt
  if (!event) return 'instructions'
  // The browser event is single-use; call prompt within the user's click.
  availablePrompt = undefined
  try {
    await event.prompt()
    const { outcome } = await event.userChoice
    if (outcome === 'accepted') installedInSession = true
    return 'prompted'
  } catch {
    return 'instructions'
  }
}
