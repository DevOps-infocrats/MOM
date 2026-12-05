import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Activity, CalendarDays, Check, CheckCircle2, Cloud, Code2, FileText, Heart, Mail, MessageSquare, Search, ShieldCheck, Sparkles, Unplug, Video, X } from 'lucide-react'
import { toast } from 'sonner'
import { homeApi } from '../../home/homeService'
import './ConnectorsPage.css'

type AppItem={id:string;name:string;category:string;description:string;kind:'figma'|'teams'|'zoom'|'google'|'outlook'|'github'|'slack'|'drive'|'gmail';status:'ready'|'soon'}
const appItems:AppItem[]=[
  {id:'dropbox',name:'Dropbox',category:'Cloud Storage',description:'Attach files to tasks and search them.',kind:'drive',status:'soon'},
  {id:'figma',name:'Figma',category:'Design & Video',description:'Verify your Figma account. Workboard does not import designs.',kind:'figma',status:'ready'},
  {id:'github',name:'GitHub',category:'Development',description:'Connect and verify your GitHub account. No repositories are imported.',kind:'github',status:'ready'},
  {id:'gmail',name:'Gmail',category:'Email',description:'Connect and verify Gmail. Workboard does not import messages.',kind:'gmail',status:'ready'},
  {id:'google-calendar',name:'Google Calendar',category:'Calendars',description:'Sync calendar events and Google Meet links to your workspace.',kind:'google',status:'ready'},
  {id:'google-drive',name:'Google Drive',category:'Cloud Storage',description:'Attach, create, and search files.',kind:'drive',status:'soon'},
  {id:'teams',name:'Microsoft Teams',category:'Communication',description:'Sync your calendar and import or schedule Teams meetings.',kind:'teams',status:'ready'},
  {id:'outlook-calendar',name:'Outlook Calendar',category:'Calendars',description:'Verify your Outlook calendar connection without importing events.',kind:'outlook',status:'ready'},
  {id:'outlook-mail',name:'Outlook Mail',category:'Email',description:'Verify your Outlook mailbox connection without importing emails.',kind:'outlook',status:'ready'},
  {id:'salesforce',name:'Salesforce',category:'CRM & Sales',description:'Bring customer records and sales activity into view.',kind:'github',status:'soon'},
  {id:'slack',name:'Slack',category:'Communication',description:'Turn messages and conversations into actions.',kind:'slack',status:'soon'},
  {id:'zoom',name:'Zoom',category:'Communication',description:'Import scheduled Zoom meetings and add join links to MOM records.',kind:'zoom',status:'ready'},
]
const categories=[['Featured',Heart],['Analytics',Activity],['Calendars',CalendarDays],['Cloud Storage',Cloud],['Communication',MessageSquare],['CRM & Sales',Activity],['Customer Support',MessageSquare],['Design & Video',Video],['Development',Code2],['Email',Mail],['Knowledge Base',FileText],['Notetakers',FileText],['Social Media & Marketing',Sparkles],['Time Tracking',Activity]] as const

export default function ConnectorsPage({workspaceId,onClose}:{workspaceId:string;onClose:()=>void}) {
  const qc=useQueryClient(), [tab,setTab]=useState<'all'|'disconnected'|'connected'>('all'),[category,setCategory]=useState('Featured'),[search,setSearch]=useState(''),[selected,setSelected]=useState<string|null>(null),[confirmDisconnect,setConfirmDisconnect]=useState<string|null>(null)
  const status=useQuery({queryKey:['teams-status',workspaceId],queryFn:homeApi.teamsStatus,enabled:!!workspaceId})
  const zoomStatus=useQuery({queryKey:['zoom-status',workspaceId],queryFn:homeApi.zoomStatus,enabled:!!workspaceId})
  const googleStatus=useQuery({queryKey:['google-calendar-status',workspaceId],queryFn:homeApi.googleCalendarStatus,enabled:!!workspaceId})
  const gmailStatus=useQuery({queryKey:['gmail-status',workspaceId],queryFn:()=>homeApi.connectorAccountStatus('gmail'),enabled:!!workspaceId})
  const githubStatus=useQuery({queryKey:['github-status',workspaceId],queryFn:()=>homeApi.connectorAccountStatus('github'),enabled:!!workspaceId})
  const figmaStatus=useQuery({queryKey:['figma-status',workspaceId],queryFn:()=>homeApi.connectorAccountStatus('figma'),enabled:!!workspaceId})
  const outlookCalendarStatus=useQuery({queryKey:['outlook-calendar-status',workspaceId],queryFn:()=>homeApi.connectorAccountStatus('outlook-calendar'),enabled:!!workspaceId})
  const outlookMailStatus=useQuery({queryKey:['outlook-mail-status',workspaceId],queryFn:()=>homeApi.connectorAccountStatus('outlook-mail'),enabled:!!workspaceId})
  const connectAccount=useMutation({mutationFn:(provider:'gmail'|'github'|'figma'|'outlook-calendar'|'outlook-mail')=>homeApi.connectConnectorAccount(provider),onSuccess:result=>window.location.assign(result.authorization_url),onError:()=>toast.error('Could not start sign-in. Recheck the app configuration or try again.')})
  const checkAccount=useMutation({mutationFn:(provider:'gmail'|'github'|'figma'|'outlook-calendar'|'outlook-mail')=>homeApi.checkConnectorAccount(provider),onSuccess:result=>{if(result.verified)toast.success('Connection verified. No content was imported.')},onError:()=>toast.error('Could not verify the connection. Check the provider permissions or reconnect.')})
  const disconnectAccount=useMutation({mutationFn:(provider:'gmail'|'github'|'figma'|'outlook-calendar'|'outlook-mail')=>homeApi.disconnectConnectorAccount(provider),onSuccess:async(_,id)=>{await qc.invalidateQueries({queryKey:[id+'-status',workspaceId]});setSelected(null);setConfirmDisconnect(null);toast.success('Account disconnected from Workboard.')},onError:()=>toast.error('Could not disconnect the account.')})
  const sync=useMutation({mutationFn:()=>{const now=new Date();return homeApi.syncTeamsCalendar(new Date(now.getTime()-30*86400000).toISOString(),new Date(now.getTime()+150*86400000).toISOString())},onSuccess:async result=>{await Promise.all([status.refetch(),qc.invalidateQueries({queryKey:['home-meetings',workspaceId]}),qc.invalidateQueries({queryKey:['home-overview',workspaceId]})]);toast.success(`Teams calendar synced · ${result.imported} imported, ${result.updated} updated`)},onError:()=>toast.error('Calendar sync failed. Reconnect Teams or check the granted calendar permissions.')})
  const connect=useMutation({mutationFn:homeApi.startTeamsConnect,onSuccess:result=>window.location.assign(result.authorization_url),onError:()=>toast.error('Teams is not configured yet. Add the Microsoft Entra app settings to the backend.')})
  const disconnect=useMutation({mutationFn:homeApi.disconnectTeams,onSuccess:async()=>{await status.refetch();setSelected(null);setConfirmDisconnect(null);toast.success('Microsoft Teams disconnected. Imported meeting records are kept.')},onError:()=>toast.error('Could not disconnect Microsoft Teams.')})
  const syncZoom=useMutation({mutationFn:homeApi.syncZoomMeetings,onSuccess:async result=>{await Promise.all([zoomStatus.refetch(),qc.invalidateQueries({queryKey:['home-meetings',workspaceId]}),qc.invalidateQueries({queryKey:['home-overview',workspaceId]})]);toast.success(`Zoom meetings synced · ${result.imported} imported, ${result.updated} updated`)},onError:()=>toast.error('Zoom sync failed. Reconnect your account or check its meeting access.')})
  const connectZoom=useMutation({mutationFn:homeApi.startZoomConnect,onSuccess:result=>window.location.assign(result.authorization_url),onError:()=>toast.error('Zoom is not configured yet. Add the Zoom Marketplace app settings to the backend.')})
  const disconnectZoom=useMutation({mutationFn:homeApi.disconnectZoom,onSuccess:async()=>{await zoomStatus.refetch();setSelected(null);setConfirmDisconnect(null);toast.success('Zoom disconnected. Imported meeting records are kept.')},onError:()=>toast.error('Could not disconnect Zoom.')})
  const syncGoogle=useMutation({mutationFn:()=>{const now=new Date();return homeApi.syncGoogleCalendar(new Date(now.getTime()-30*86400000).toISOString(),new Date(now.getTime()+150*86400000).toISOString())},onSuccess:async result=>{await Promise.all([googleStatus.refetch(),qc.invalidateQueries({queryKey:['home-meetings',workspaceId]}),qc.invalidateQueries({queryKey:['home-overview',workspaceId]})]);toast.success(`Google Calendar synced · ${result.imported} imported, ${result.updated} updated`)},onError:()=>toast.error('Google Calendar sync failed. Reconnect your account or check the granted Calendar permissions.')})
  const connectGoogle=useMutation({mutationFn:homeApi.startGoogleCalendarConnect,onSuccess:result=>window.location.assign(result.authorization_url),onError:()=>toast.error('Google Calendar is not configured. Check the Google OAuth credentials and authorized callback URL.')})
  const disconnectGoogle=useMutation({mutationFn:homeApi.disconnectGoogleCalendar,onSuccess:async()=>{await googleStatus.refetch();setSelected(null);setConfirmDisconnect(null);toast.success('Google Calendar disconnected. Imported meeting records are kept.')},onError:()=>toast.error('Could not disconnect Google Calendar.')})

  useEffect(()=>{
    const params=new URLSearchParams(window.location.search)
    const messages:Record<string,string>={cancelled:'Sign-in was cancelled.',expired:'The sign-in link expired. Start Connect again.',connection_error:'Could not finish sign-in. Check the app credentials, consent, and exact redirect URI.',state_error:'This sign-in could not be verified. Start Connect again in this browser.'}
    let changed=false
    for(const [id,name] of [['teams','Microsoft Teams'],['zoom','Zoom'],['google-calendar','Google Calendar'],['gmail','Gmail'],['github','GitHub'],['figma','Figma'],['outlook-calendar','Outlook Calendar'],['outlook-mail','Outlook Mail']]){
      const result=params.get(id)
      if(!result)continue
      changed=true
      params.delete(id)
      setSelected(id)
      if(result==='connected'){toast.success(`${name} connected.${['gmail','github','figma','outlook-calendar','outlook-mail'].includes(id)?' You can check its connection.':' Choose Sync now to import.'}`);void qc.invalidateQueries({queryKey:[id+'-status',workspaceId]})}
      else toast.error(messages[result]||`${name} connection failed.`)
    }
    if(changed){const query=params.toString();window.history.replaceState(window.history.state,'',`${window.location.pathname}${query?`?${query}`:''}${window.location.hash}`)}
  },[qc,workspaceId])
  useEffect(()=>{const close=(event:KeyboardEvent)=>{if(event.key==='Escape')onClose()};window.addEventListener('keydown',close);return()=>window.removeEventListener('keydown',close)},[onClose])


  const providers:Record<string, { query:typeof status; connect:()=>void; disconnect:()=>void; sync:()=>void; syncing:boolean; office:string; configuration:string; callback:string; guide:string; access:string; syncNote:string; checkOnly?:boolean }> = {
    'figma':{query:figmaStatus,connect:()=>connectAccount.mutate('figma'),disconnect:()=>disconnectAccount.mutate('figma'),sync:()=>checkAccount.mutate('figma'),syncing:checkAccount.isPending,checkOnly:true,office:'Figma Developer Settings',configuration:'FIGMA_CLIENT_ID, FIGMA_CLIENT_SECRET, FIGMA_REDIRECT_URI, CONNECTOR_TOKEN_ENCRYPTION_KEY',callback:'/api/v1/home/figma/callback/',guide:'https://developers.figma.com/docs/rest-api/oauth-apps/',access:'Figma profile only; no design files or comments',syncNote:'Use a regular browser to authorize Figma. Check connection verifies your profile without importing designs.'},
    'outlook-calendar':{query:outlookCalendarStatus,connect:()=>connectAccount.mutate('outlook-calendar'),disconnect:()=>disconnectAccount.mutate('outlook-calendar'),sync:()=>checkAccount.mutate('outlook-calendar'),syncing:checkAccount.isPending,checkOnly:true,office:'Microsoft Entra',configuration:'OUTLOOK_CALENDAR_CLIENT_ID, OUTLOOK_CALENDAR_CLIENT_SECRET, OUTLOOK_CALENDAR_REDIRECT_URI, CONNECTOR_TOKEN_ENCRYPTION_KEY',callback:'/api/v1/home/outlook-calendar/callback/',guide:'https://learn.microsoft.com/en-us/graph/auth-register-app-v2',access:'Calendar event basics only; no event changes',syncNote:'Check connection verifies calendar access without reading or importing events.'},
    'outlook-mail':{query:outlookMailStatus,connect:()=>connectAccount.mutate('outlook-mail'),disconnect:()=>disconnectAccount.mutate('outlook-mail'),sync:()=>checkAccount.mutate('outlook-mail'),syncing:checkAccount.isPending,checkOnly:true,office:'Microsoft Entra',configuration:'OUTLOOK_MAIL_CLIENT_ID, OUTLOOK_MAIL_CLIENT_SECRET, OUTLOOK_MAIL_REDIRECT_URI, CONNECTOR_TOKEN_ENCRYPTION_KEY',callback:'/api/v1/home/outlook-mail/callback/',guide:'https://learn.microsoft.com/en-us/graph/auth-register-app-v2',access:'Basic mailbox access; no sending or message bodies',syncNote:'Check connection verifies the mailbox without reading or importing messages.'},
    gmail:{query:gmailStatus,connect:()=>connectAccount.mutate('gmail'),disconnect:()=>disconnectAccount.mutate('gmail'),sync:()=>checkAccount.mutate('gmail'),syncing:checkAccount.isPending,checkOnly:true,office:'Google Cloud',configuration:'GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REDIRECT_URI, CONNECTOR_TOKEN_ENCRYPTION_KEY',callback:'/api/v1/home/gmail/callback/',guide:'https://developers.google.com/workspace/gmail/api/auth/scopes',access:'Gmail metadata permission; no email bodies or sending',syncNote:'Check connection verifies Gmail account access. Workboard does not import messages or attachments.'},
    github:{query:githubStatus,connect:()=>connectAccount.mutate('github'),disconnect:()=>disconnectAccount.mutate('github'),sync:()=>checkAccount.mutate('github'),syncing:checkAccount.isPending,checkOnly:true,office:'GitHub Developer Settings',configuration:'GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET, GITHUB_REDIRECT_URI, CONNECTOR_TOKEN_ENCRYPTION_KEY',callback:'/api/v1/home/github/callback/',guide:'https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app',access:'GitHub account identity; no repository import',syncNote:'Check connection verifies the signed-in account. To revoke authorization at GitHub too, remove the app in GitHub Settings.'},
    teams:{query:status,connect:()=>connect.mutate(),disconnect:()=>disconnect.mutate(),sync:()=>sync.mutate(),syncing:sync.isPending,office:'Microsoft Entra',configuration:'MICROSOFT_CLIENT_ID, MICROSOFT_CLIENT_SECRET, MICROSOFT_TENANT_ID, MICROSOFT_REDIRECT_URI, CONNECTOR_TOKEN_ENCRYPTION_KEY',callback:'/api/v1/home/teams/callback/',guide:'https://learn.microsoft.com/en-us/graph/auth-register-app-v2',access:'Read and write calendar events for Teams scheduling',syncNote:'Sync imports calendar events from the past 30 days through the next 150 days. Imported events become Workboard meeting records.'},
    'google-calendar':{query:googleStatus,connect:()=>connectGoogle.mutate(),disconnect:()=>disconnectGoogle.mutate(),sync:()=>syncGoogle.mutate(),syncing:syncGoogle.isPending,office:'Google Cloud',configuration:'GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REDIRECT_URI, CONNECTOR_TOKEN_ENCRYPTION_KEY',callback:'/api/v1/home/google/callback/',guide:'https://developers.google.com/identity/protocols/oauth2/web-server',access:'Read-only access to calendar events',syncNote:'Sync imports events and Meet links from your primary calendar, from the past 30 days through the next 150 days. Workboard does not edit Google Calendar.'},
    zoom:{query:zoomStatus,connect:()=>connectZoom.mutate(),disconnect:()=>disconnectZoom.mutate(),sync:()=>syncZoom.mutate(),syncing:syncZoom.isPending,office:'Zoom Marketplace',configuration:'ZOOM_CLIENT_ID, ZOOM_CLIENT_SECRET, ZOOM_REDIRECT_URI, CONNECTOR_TOKEN_ENCRYPTION_KEY',callback:'/api/v1/home/zoom/callback/',guide:'https://developers.zoom.us/docs/integrations/oauth/',access:'Read your scheduled Zoom meetings',syncNote:'Sync imports Zoom meetings and their join links into this workspace.'},
  }
  const connectedCount=Object.values(providers).filter(provider=>provider.query.data?.connected).length
  const visible=appItems.filter(app=>{
    const account=providers[app.id]?.query.data
    const searchMatches=`${app.name} ${app.description} ${app.category}`.toLowerCase().includes(search.trim().toLowerCase())
    return (category==='Featured'||app.category===category)&&searchMatches&&
      (tab==='all'||(tab==='connected'?account?.connected===true:account?.connected===false))
  })
  const busy=connectAccount.isPending||checkAccount.isPending||disconnectAccount.isPending||sync.isPending||connect.isPending||disconnect.isPending||syncZoom.isPending||connectZoom.isPending||disconnectZoom.isPending||syncGoogle.isPending||connectGoogle.isPending||disconnectGoogle.isPending

  return <div className="app-center-backdrop" role="presentation" onMouseDown={event=>{if(event.target===event.currentTarget)onClose()}}><section className="app-center" role="dialog" aria-modal="true" aria-labelledby="app-center-title">
    <aside className="app-center-sidebar"><div className="app-center-brand"><span className="app-center-brand-icon"><Sparkles size={19}/></span><h1 id="app-center-title">App Center</h1></div><span className="app-center-section-label">INTEGRATIONS</span><nav className="app-center-categories" aria-label="Integration categories">{categories.map(([label,Icon])=><button key={label} className={category===label?'active':''} onClick={()=>setCategory(label)}><Icon size={17}/><span>{label}</span></button>)}</nav><div className="app-center-custom"><button onClick={()=>toast('Custom connector setup will be available in a later release.')}><Code2 size={17}/><span>Add Custom MCP</span></button></div></aside>
    <main className="app-center-main"><header className="app-center-toolbar"><nav className="app-center-tabs" aria-label="Apps filter"><button className={tab==='all'?'active':''} onClick={()=>setTab('all')}>All Apps</button><button className={tab==='disconnected'?'active':''} onClick={()=>setTab('disconnected')}>Disconnected</button><button className={tab==='connected'?'active':''} onClick={()=>setTab('connected')}>Connected <span className="connected-count">{connectedCount}</span></button></nav><label className="app-center-search"><Search size={17}/><input aria-label="Search apps" placeholder="Search connectors" value={search} onChange={event=>setSearch(event.target.value)}/></label><button className="app-center-close" aria-label="Close App Center" onClick={onClose}><X size={19}/></button></header>
      <div className="app-center-scroll">
        <section className="app-center-list-section" aria-label="Connectors">
          <div className="connector-section-heading">
            <div><h2>{category==='Featured'?'Connectors':category}</h2><p>Connect your own accounts to this workspace. Calendar and meeting events are imported only when you choose Sync now.</p></div>
          </div>
          <div className="app-center-app-grid">{visible.map(app=>{
            const provider=providers[app.id], query=provider?.query, account=query?.data
            const active=selected===app.id, connectedNow=Boolean(account?.connected), failed=query?.isError&&!account
            const actionLabel=query?.isPending?'Checking…':failed?'Retry status':connectedNow?'Manage':account?.configured?'Connect':'Setup required'
            return <article className={`app-center-app ${active?'selected':''}`} key={app.id} aria-label={app.name}>
              <span className={`app-brand-icon brand-${app.kind}`} aria-hidden="true">{brandMark(app.kind)}</span>
              <div className="app-center-app-copy"><h3>{app.name}{connectedNow&&<span className="app-connected-badge"><Check size={12}/>Connected</span>}</h3><p>{app.description}</p></div>
              {provider&&query?<button className={`app-action ${connectedNow?'manage':''}`} onClick={()=>{
                if(failed){void query.refetch();return}
                if(connectedNow||!account?.configured){setSelected(active?null:app.id);setConfirmDisconnect(null);return}
                provider.connect()
              }} disabled={busy||query.isPending}>{actionLabel}</button>:<button className="app-action soon" disabled>Coming soon</button>}
              {failed&&<div className="app-setup-panel" role="status">Could not check this connection. Retry to see its current status.</div>}
              {active&&!connectedNow&&provider&&account&&!account.configured&&<div className="app-setup-panel">
                <b>One-time setup by your app administrator</b>
                <p>Register a web app with {provider.office}, add the exact redirect address below, then configure the backend and restart it. Keep secrets out of chat and the browser.</p>
                <small>Backend settings</small><code>{provider.configuration}</code>
                <small>Authorized redirect URI</small><code>{account.redirect_uri||provider.callback}</code>
                <small><a href={provider.guide} target="_blank" rel="noreferrer">Open provider setup instructions</a></small>
                <div className="manage-actions"><button onClick={()=>void query?.refetch()} disabled={query?.isFetching}>Recheck setup</button></div>
              </div>}
              {active&&connectedNow&&provider&&<div className="app-manage-panel">
                <div className="manage-account"><CheckCircle2 size={16}/><span><b>{account?.account?.name||app.name}</b><small>{account?.account?.email||'Connected account'}</small></span></div>
                <div className="manage-details">{!provider.checkOnly&&<><span>Last sync</span><b>{account?.last_synced_at?new Date(account.last_synced_at).toLocaleString():'Not synced yet'}</b></>}<span>Access</span><b>{provider.access}</b></div>
                <p className="connector-sync-note">{provider.syncNote}</p>
                {confirmDisconnect===app.id?<div className="connector-disconnect-confirm">
                  <p>Disconnect {app.name}? {provider.checkOnly?'This removes the saved account connection.':'This stops new imports to this workspace. Existing imported meetings are kept.'}</p>
                  <div className="manage-actions"><button disabled={busy} onClick={()=>setConfirmDisconnect(null)}>Cancel</button><button disabled={busy} onClick={provider.disconnect}>Confirm disconnect</button></div>
                </div>:<div className="manage-actions">
                  <button onClick={provider.sync} disabled={busy||!account?.configured}><CalendarDays size={14}/>{provider.checkOnly?(provider.syncing?'Checking…':'Check connection'):provider.syncing?'Syncing…':'Sync now'}</button>
                  <button onClick={()=>setConfirmDisconnect(app.id)} disabled={busy}><Unplug size={14}/>Disconnect</button>
                </div>}
                {!account?.configured&&<p className="connector-sync-note" role="status">Ask your app administrator to restore the server configuration before syncing again.</p>}
              </div>}
            </article>
          })}</div>
          {!visible.length&&<div className="app-center-empty"><Search size={24}/><b>{tab==='connected'&&!search?'No connected apps found':'No connectors match these filters'}</b><span>Try another category or filter.</span><button onClick={()=>{setTab('all');setCategory('Featured');setSearch('')}}>Clear filters</button></div>}
        </section>
        <div className="app-center-security"><ShieldCheck size={17}/><span>Connect securely through each provider’s sign-in page. Workboard never sees your provider password.</span></div>
      </div>
    </main>
  </section></div>
}

function brandMark(kind:AppItem['kind']) {switch(kind){case'teams':return <span className="teams-mark">T</span>;case'zoom':return <span className="zoom-mark">zm</span>;case'google':return <span className="google-calendar-mark">31</span>;case'outlook':return <Mail size={21}/>;case'figma':return <span aria-hidden="true">F</span>;case'github':return <Code2 size={21}/>;case'slack':return <MessageSquare size={20}/>;case'drive':return <Cloud size={21}/>;case'gmail':return <Mail size={21}/>}}
