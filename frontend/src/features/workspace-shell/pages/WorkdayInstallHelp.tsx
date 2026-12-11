import type { Ref } from 'react'
import './WorkdayInstallHelp.css'

export function WorkdayInstallHelp({ dialogRef }: { dialogRef: Ref<HTMLDialogElement> }) {
  return <dialog className="workday-install-help" ref={dialogRef} aria-labelledby="workday-install-title">
    <img src="/workday-icon.svg" alt="" width={40} height={40} />
    <h2 id="workday-install-title">Install Workday</h2>
    <p>Open Workday from your desktop or home screen. Your login and data stay the same.</p>
    <dl>
      <dt>Windows</dt>
      <dd>Use the install icon in Chrome or Edge’s address bar. In Edge you can also open
        <b> More tools → Apps → Install this site as an app</b>.</dd>
      <dt>Android</dt>
      <dd>In Chrome, open the menu and choose <b>Install app</b> or <b>Add to Home screen</b>.</dd>
      <dt>iPhone or iPad</dt>
      <dd>In Safari, choose <b>Share → Add to Home Screen</b>.</dd>
    </dl>
    {!window.isSecureContext && <p>Use your secure Workday (HTTPS) address if the install option is missing.</p>}
    <form method="dialog"><button type="submit" className="home-primary">Done</button></form>
  </dialog>
}
