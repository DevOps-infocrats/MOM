import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Braces, Copy, Download, KeyRound, Play, Search, Terminal } from 'lucide-react'
import { API_BASE_URL, getApiError, http } from '../../../core/api/http'
import './ApiDocsPage.css'

type Param = { name: string; in: string; type: string; description: string; required?: boolean }
type Endpoint = { path: string; method: string; group: string; auth: string; title: string; description?: string; params: Param[]; scope?: string; example?: unknown }
type Key = { id: number; label: string; prefix: string; scopes: string[]; created_by: string; created_at: string; expires_at: string; last_used_at: string | null; state: string; can_rotate?: boolean }
type Reference = { workspace_id: string; endpoints: Endpoint[] }
const scopeOptions = [['workspace:read', 'Workspace info'], ['tasks:read', 'Tasks']] as const
const format = (value: string | null) => value ? new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'Never'
const endpointId = (row: Endpoint) => row.method + ':' + row.path
const origin = API_BASE_URL.replace(/\/api\/v1\/?$/, '').replace(/\/$/, '')
const root = origin + '/api/v1'
const makeUrl = (row: Endpoint) => origin + row.path
const maxOutput = 24000

export default function ApiDocsPage({ workspaceId, workspaceName, userId }: { workspaceId: string; workspaceName: string; userId: string }) {
  const qc = useQueryClient()
  const headers = { 'X-Workspace-ID': workspaceId }
  const [tab, setTab] = useState<'reference' | 'keys'>('reference')
  const [search, setSearch] = useState('')
  const [method, setMethod] = useState('')
  const [group, setGroup] = useState('')
  const [integrationOnly, setIntegrationOnly] = useState(false)
  const [selection, setSelection] = useState('')
  const [creating, setCreating] = useState(false)
  const [label, setLabel] = useState('')
  const [days, setDays] = useState(30)
  const [scopes, setScopes] = useState<string[]>(['tasks:read'])
  const [secret, setSecret] = useState('')
  const [ask, setAsk] = useState<{ key: Key; operation: 'revoke' | 'rotate' }>()
  const [feedback, setFeedback] = useState('')
  const [problem, setProblem] = useState('')
  const referenceKey = ['api-reference', userId, workspaceId]
  const keyList = ['integration-keys', userId, workspaceId]

  const reference = useQuery({
    queryKey: referenceKey, retry: false,
    queryFn: async ({signal}) => (await http.get<Reference>('/api-docs/', { headers, signal })).data,
  })
  const keys = useQuery({
    queryKey: keyList, enabled: tab === 'keys', retry: false,
    queryFn: async ({signal}) => (await http.get<{keys: Key[]}>('/api-docs/keys/', { headers, signal })).data.keys,
  })
  const mutation = useMutation({
    mutationFn: async (input: { id?: number; operation?: string }) => (
      await http.post<{ key: Key; secret?: string }>(input.id ? '/api-docs/keys/' + input.id + '/' + input.operation + '/' : '/api-docs/keys/',
        input.id ? {} : { label: label.trim(), scopes, days }, { headers })
    ).data,
    onSuccess: (result, input) => {
      setSecret(result.secret ?? ''); setAsk(undefined); setCreating(false); setLabel('')
      setFeedback(input.operation === 'revoke' ? 'Key revoked.' : result.secret ? 'Save the new key now.' : 'Key updated.')
      void qc.invalidateQueries({ queryKey: keyList })
    },
    onError: error => setProblem(getApiError(error, 'Could not update the API key.')),
  })
  const all = reference.data?.endpoints ?? []
  const groups = [...new Set(all.map(row => row.group))].sort()
  const term = search.trim().toLowerCase()
  const endpoints = all.filter(row => (!method || row.method === method) && (!group || row.group === group) &&
    (!integrationOnly || row.auth === 'API key') &&
    (!term || [row.path, row.method, row.group, row.title, row.scope, row.description].join(' ').toLowerCase().includes(term)))
  const active = endpoints.find(row => endpointId(row) === selection) ?? endpoints[0]

  function switchTab(value: 'reference' | 'keys') {
    if (mutation.isPending) return
    setTab(value); setSecret(''); setFeedback(''); setProblem(''); setAsk(undefined); setCreating(false)
  }

  async function copy(value: string, what: string) {
    try { await navigator.clipboard.writeText(value); setFeedback(what + ' copied.'); setProblem('') }
    catch { setProblem('Clipboard unavailable. Select the text and copy it manually.') }
  }

  function exportCatalog() {
    const url = URL.createObjectURL(new Blob([JSON.stringify({ base_url: root, endpoints: all }, null, 2)], { type:'application/json' }))
    const link = document.createElement('a')
    link.href = url; link.download = 'workday-api-catalog.json'; link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  function submit(event: FormEvent) {
    event.preventDefault(); setProblem(''); setFeedback('')
    if (!mutation.isPending && scopes.length && label.trim()) mutation.mutate({})
  }

  return <section className="api-center" aria-labelledby="api-center-title">
    <header className="api-heading">
      <div className="api-heading-name"><span className="api-heading-icon"><Terminal size={21}/></span><div><small>MORE / DEVELOPERS</small><h1 id="api-center-title">API Docs</h1></div></div>
      <span className="api-workspace">{workspaceName}</span>
    </header>
    <div className="api-topbar">
      <div className="api-tabs" role="group" aria-label="Developer tools">
        <button type="button" aria-pressed={tab === 'reference'} onClick={() => switchTab('reference')}><Braces size={16}/> API reference</button>
        <button type="button" aria-pressed={tab === 'keys'} onClick={() => switchTab('keys')}><KeyRound size={16}/> API keys</button>
      </div>
      <div className="api-base"><small>BASE URL</small><code>{root}</code><button type="button" aria-label="Copy base URL" onClick={() => void copy(root, 'Base URL')}><Copy size={15}/></button></div>
    </div>
    {feedback && <p className="api-notice" role="status">{feedback}</p>}
    {problem && <p className="api-notice api-error" role="alert">{problem}</p>}
    {tab === 'reference' ? reference.isPending ? <p role="status" className="api-empty">Loading the API reference…</p> : reference.isError ?
      <div className="api-empty" role="alert">{getApiError(reference.error, 'Could not load the API reference.')} <button type="button" onClick={() => void reference.refetch()}>Retry</button></div>
      : <div className="api-layout">
        <aside className="api-catalog" aria-label="Endpoint catalog">
          <header><h2>Endpoints <small>{endpoints.length} of {all.length}</small></h2><button type="button" onClick={exportCatalog} aria-label="Download endpoint catalog" title="Download endpoint catalog"><Download size={17}/></button></header>
          <div className="api-filter">
            <label className="api-search"><Search size={15}/><input type="search" aria-label="Search endpoints" placeholder="Search endpoints" value={search} onChange={event => setSearch(event.target.value)}/></label>
            <div className="api-filter-row"><select aria-label="Module" value={group} onChange={event => setGroup(event.target.value)}><option value="">All modules</option>{groups.map(value => <option key={value}>{value}</option>)}</select>
              <select aria-label="HTTP method" value={method} onChange={event => setMethod(event.target.value)}><option value="">Any method</option>{['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map(value => <option key={value}>{value}</option>)}</select></div>
            <label className="api-check"><input type="checkbox" checked={integrationOnly} onChange={event => setIntegrationOnly(event.target.checked)}/> API key endpoints only</label>
          </div>
          <nav className="api-endpoints" aria-label="Endpoints">
            {endpoints.map(row => <button key={endpointId(row)} aria-current={active && endpointId(active) === endpointId(row) ? 'true' : undefined}
              onClick={() => setSelection(endpointId(row))} type="button"><span className={'api-method ' + row.method.toLowerCase()}>{row.method}</span>
              <span><b>{row.title}</b><code>{row.path.replace('/api/v1', '')}</code></span></button>)}
            {!endpoints.length && <p className="api-empty">No matching endpoints.</p>}
          </nav>
        </aside>
        {active ? <EndpointDetails key={endpointId(active)} row={active} copy={copy}/> : <section className="api-empty">Clear the filters to see more endpoints.</section>}
      </div> :
      <section className="api-key-panel" aria-label="API key management">
        <header><div><h2>Workspace keys</h2><p>Use <code>X-API-Key</code> with the integration endpoints. Keys expire and cannot manage accounts or write data.</p></div>
          <button type="button" className="api-primary" disabled={mutation.isPending || !!secret} onClick={() => { setCreating(!creating); setAsk(undefined); setProblem(''); setFeedback('') }}>{creating ? 'Cancel' : 'Create API key'}</button></header>
        {secret && <div className="api-secret" role="region" aria-label="New key">
          <div><b>Copy this key now.</b><p>It won’t be shown again. Store it in a secret manager.</p></div>
          <input aria-label="New API key value" value={secret} readOnly autoComplete="off" spellCheck={false}/>
          <div><button type="button" onClick={() => void copy(secret, 'API key')}>Copy key</button> <button type="button" onClick={() => {setSecret('');setFeedback('')}}>Done</button></div>
        </div>}
        {creating && <form className="api-key-form" onSubmit={submit}>
          <label>Key name<input value={label} onChange={event => setLabel(event.target.value)} placeholder="e.g. Reporting integration" required maxLength={100}/></label>
          <label>Expires in<select value={days} onChange={event => setDays(Number(event.target.value))}>{[7,30,90].map(day => <option key={day} value={day}>{day} days</option>)}</select></label>
          <fieldset><legend>Read permissions</legend>{scopeOptions.map(([scope, title]) => <label key={scope} className="api-check">
            <input type="checkbox" checked={scopes.includes(scope)} onChange={event => setScopes(event.target.checked ? [...scopes, scope] : scopes.filter(value => value !== scope))}/>{title}</label>)}</fieldset>
          <button type="submit" className="api-primary" disabled={!scopes.length || !label.trim() || mutation.isPending}>{mutation.isPending ? 'Creating…' : 'Create key'}</button>
        </form>}
        {ask && <div className="api-confirm" role="region" aria-label="Confirm key change"><b>{ask.operation === 'rotate' ? 'Rotate' : 'Revoke'} {ask.key.label}?</b>
          <p>The current key will stop working immediately.{ask.operation === 'rotate' ? ' Update your integration with the replacement.' : ''}</p>
          <button className="api-danger" disabled={mutation.isPending} type="button" onClick={() => {setProblem(''); mutation.mutate({ id: ask.key.id, operation: ask.operation })}}>Confirm {ask.operation}</button>{' '}
          <button type="button" disabled={mutation.isPending} onClick={() => setAsk(undefined)}>Cancel</button>
        </div>}
        {keys.isPending ? <p role="status" className="api-empty">Loading keys…</p> : keys.isError ?
          <p role="alert" className="api-empty">{getApiError(keys.error, 'Could not load API keys.')} <button type="button" onClick={() => void keys.refetch()}>Retry</button></p>
          : keys.data?.length ? <div className="api-table-wrap"><table><thead><tr><th scope="col">Name</th><th scope="col">Scopes</th><th scope="col">Status</th><th scope="col">Expires</th><th scope="col">Last used</th><th scope="col">Actions</th></tr></thead>
            <tbody>{keys.data.map(key => <tr key={key.id}>
              <td><b>{key.label}</b><code>{key.prefix}…</code><small>{key.created_by}</small></td><td>{key.scopes.map(scope => <code key={scope}>{scope}</code>)}</td>
              <td><span className={'api-state ' + key.state.toLowerCase()}>{key.state}</span></td><td>{format(key.expires_at)}</td><td>{format(key.last_used_at)}</td>
              <td className="api-key-actions">{key.state === 'Active' && key.can_rotate && <button type="button" disabled={!!secret || mutation.isPending} onClick={() => setAsk({key, operation:'rotate'})}>Rotate</button>}
                {['Active','Disabled'].includes(key.state) && <button type="button" disabled={!!secret || mutation.isPending} onClick={() => setAsk({key, operation:'revoke'})}>Revoke</button>}</td>
            </tr>)}</tbody></table></div> : <div className="api-empty"><b>No API keys yet</b><p>Create a key and choose what it can read.</p></div>}
      </section>}
  </section>
}

function EndpointDetails({ row, copy }: { row: Endpoint; copy: (value: string, label: string) => Promise<void> }) {
  const url = makeUrl(row)
  const auth = row.auth === 'API key' ? " -H 'X-API-Key: YOUR_API_KEY'" : row.auth === 'Session bearer' ? " -H 'Authorization: Bearer YOUR_ACCESS_TOKEN'" : ''
  const curl = "curl -X " + row.method + " '" + url + "'" + auth
  return <article className="api-detail" aria-label="Endpoint details">
    <header><div><span className={'api-method ' + row.method.toLowerCase()}>{row.method}</span><h2>{row.title}</h2></div><span className="api-auth">{row.scope ?? row.auth}</span></header>
    <div className="api-path"><code>{url}</code><button type="button" onClick={() => void copy(url, 'Endpoint URL')}>Copy URL</button></div>
    <p>{row.description ?? (row.auth === 'Public' ? 'Public route. Endpoint-specific rules still apply.' : 'Workday application route. Sign-in and endpoint permissions apply; integration keys do not work here.')}</p>
    {row.params.length > 0 && <section><h3>Parameters</h3><div className="api-table-wrap"><table><thead><tr><th scope="col">Name</th><th scope="col">Location</th><th scope="col">Type</th><th scope="col">Details</th></tr></thead>
      <tbody>{row.params.map(param => <tr key={param.in + param.name}><td><code>{param.name}</code></td><td>{param.in}</td><td>{param.type}</td><td>{param.description}{param.required ? ' · Required' : ''}</td></tr>)}</tbody></table></div></section>}
    <section><div className="api-code-title"><h3>Request example</h3><button type="button" onClick={() => void copy(curl, 'cURL')}>Copy cURL</button></div><pre>{curl}</pre></section>
    {row.example !== undefined && <section><h3>Response example</h3><pre>{JSON.stringify(row.example, null, 2)}</pre></section>}
    {row.auth === 'API key' && row.method === 'GET' && <Tester row={row}/>}
  </article>
}

function Tester({ row }: { row: Endpoint }) {
  const [key, setKey] = useState('')
  const [params, setParams] = useState<Record<string,string>>({})
  const [result, setResult] = useState('')
  const [busy, setBusy] = useState(false)
  const active = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => active.current?.abort(), [])
  async function run(event: FormEvent) {
    event.preventDefault()
    if (!key.trim() || busy) return
    const controller = new AbortController()
    active.current = controller
    setBusy(true); setResult('')
    const query = new URLSearchParams()
    let path = row.path
    for (const param of row.params) {
      const value = params[param.name]?.trim()
      if (!value) continue
      if (param.in === 'path') {
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
          setResult('Enter a valid task UUID.'); setBusy(false); return
        }
        path = path.replace('{' + param.name + '}', encodeURIComponent(value))
      } else query.set(param.name, value)
    }
    const timeout = window.setTimeout(() => controller.abort(), 12000)
    try {
      const response = await fetch(origin + path + (query.size ? '?' + query : ''), {
        method: 'GET', headers: { 'X-API-Key': key.trim(), Accept: 'application/json' },
        cache: 'no-store', credentials: 'omit', redirect: 'error', signal: controller.signal,
      })
      const output = await response.text()
      setResult('HTTP ' + response.status + '\n\n' + output.slice(0, maxOutput) + (output.length > maxOutput ? '\n… Response truncated' : ''))
    } catch { if (active.current === controller) setResult('The request did not complete. Check the API URL and try again.') }
    finally { window.clearTimeout(timeout); setBusy(false) }
  }
  return <details className="api-test"><summary><Play size={15}/> Try a read-only request</summary>
    <form onSubmit={event => void run(event)}>
      <label>API key<input type="password" autoComplete="off" value={key} onChange={event => setKey(event.target.value)} required maxLength={100} /></label>
      {row.params.map(param => <label key={param.name}>{param.name}<input value={params[param.name] ?? ''} required={param.required}
        placeholder={param.type} maxLength={120} onChange={event => setParams({...params, [param.name]:event.target.value})}/></label>)}
      <button type="submit" className="api-primary" disabled={busy}>{busy ? 'Running…' : 'Run GET'}</button>
    </form>
    {result && <pre role="status">{result}</pre>}
  </details>
}
