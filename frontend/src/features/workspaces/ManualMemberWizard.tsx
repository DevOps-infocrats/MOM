import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, ArrowRight, GitBranch, ShieldCheck, UserRound, X } from 'lucide-react'
import { toast } from 'sonner'
import { getApiError } from '../../core/api/http'
import { DesignationField } from './DesignationMaster'
import { hierarchyApi } from '../hierarchy/hierarchyService'
import type { MemberAccessScope } from './workspaceService'
import { workspaceApi, type ManualWorkspaceMemberPayload, type Workspace, type WorkspaceMember, type WorkspaceRole, type WorkspaceTeam } from './workspaceService'
import './ManualMemberWizard.css'

const steps = ['Basic info', 'Role & designation', 'Reporting']
type Props = {
  workspace: Workspace
  teams: WorkspaceTeam[]
  targetTeam?: WorkspaceTeam
  member?: WorkspaceMember
  people: WorkspaceMember[]
  roles: WorkspaceRole[]
  canManageRoles: boolean
  onClose: () => void
}
type Draft = ManualWorkspaceMemberPayload & { custom_role_id?: string | null }
type Changes = Parameters<typeof workspaceApi.updateMember>[2]
const managerOf = (member: WorkspaceMember) => member.manager_agent_id ? 'agent:' + member.manager_agent_id : member.manager_id || ''
const nameOf = (person: WorkspaceMember) => person.directory_name || person.full_name || person.email

export default function ManualMemberWizard({ workspace, teams, targetTeam, member, people, roles, canManageRoles, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const body = useRef<HTMLFieldSetElement>(null)
  const client = useQueryClient()
  const [step, setStep] = useState(0)
  const [draft, setDraft] = useState<Draft>({
    full_name: member ? nameOf(member) : '', email: member?.contact_email || member?.email || '', phone_number: member?.phone_number || '',
    employee_id: member?.employee_id || '', department: member?.department || '', job_title: member?.job_title || '',
    location: member?.location || '', employment_type: member?.employment_type || '', start_date: member?.start_date || null,
    role: member?.role ?? 'MEMBER', team_id: targetTeam?.id || null,
    manager_user_id: member ? managerOf(member) : null,
  })
  const [scope, setScope] = useState<MemberAccessScope>('WORKSPACE')
  const [scopeId, setScopeId] = useState('')
  const restrictedScope = scope !== 'WORKSPACE'
  const canChooseScope = !member && !targetTeam && ((workspace.role === 'OWNER' || workspace.portal_admin) || workspace.role === 'ADMIN' || workspace.effective_permissions?.manage_project_access)
  const folders = useQuery({ queryKey: ['hierarchy-folders', workspace.id], queryFn: () => hierarchyApi.folders(), enabled: Boolean(canChooseScope && restrictedScope) })
  const portfolios = useQuery({ queryKey: ['hierarchy-lists', workspace.id], queryFn: () => hierarchyApi.lists(), enabled: Boolean(canChooseScope && scope === 'PORTFOLIO') })
  const spaces = useQuery({ queryKey: ['hierarchy-spaces', workspace.id], queryFn: () => hierarchyApi.spaces(), enabled: Boolean(canChooseScope && restrictedScope) })
  const targets = scope === 'SUBSPACE' ? folders : portfolios
  // Project is the display label for the existing SUBSPACE grant; keep stored scope keys unchanged.
  const targetLabel = scope === 'SUBSPACE' ? 'Project' : 'Portfolio'
  const [search, setSearch] = useState('')
  const [error, setError] = useState('')
  const patch = (value: Partial<Draft>) => setDraft(current => ({ ...current, ...value }))

  useEffect(() => {
    const el = dialog.current
    const trigger = document.activeElement
    if (!el) return
    if (typeof el.showModal === 'function') el.showModal()
    else el.setAttribute('open', '')
    el.querySelector<HTMLElement>('[data-initial-focus]')?.focus()
    return () => {
      if (typeof el.close === 'function') el.close()
      else el.removeAttribute('open')
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [])

  useEffect(() => { if (body.current) body.current.scrollTop = 0 }, [step])

  const active = people.filter(person => person.state === 'ACTIVE' && person.user_id !== member?.user_id)
  const oldManager = member ? managerOf(member) : ''
  const existingManagerUnavailable = Boolean(oldManager && !active.some(person => person.user_id === oldManager))
  const canEditBaseRole = (workspace.role === 'OWNER' || workspace.portal_admin) && member?.role !== 'OWNER'
  const changes: Changes = {}
  if (member) {
    const name = draft.full_name.trim()
    if (name !== nameOf(member)) changes.directory_name = name === member.full_name ? '' : name
    const contactEmail = draft.email.trim()
    if (contactEmail !== (member.contact_email || member.email)) changes.contact_email = contactEmail === member.email ? '' : contactEmail
    const location = draft.location?.trim() || ''
    if (location !== (member.location || '')) changes.location = location
    if ((draft.employment_type || '') !== (member.employment_type || '')) changes.employment_type = draft.employment_type || ''
    if ((draft.start_date || null) !== (member.start_date || null)) changes.start_date = draft.start_date || null
    const employeeId = draft.employee_id?.trim() || ''
    if (employeeId !== (member.employee_id || '')) changes.employee_id = employeeId
    const phone = draft.phone_number?.trim() || ''
    if (phone !== (member.phone_number || '')) changes.phone_number = phone
    const department = draft.department?.trim() || ''
    if (department !== (member.department || '')) changes.department = department
    if ((draft.job_title || '') !== (member.job_title || '')) changes.designation_id = draft.designation_id ?? null
    if (canEditBaseRole && !member.access_scope && draft.role !== 'OWNER' && draft.role !== member.role) changes.role = draft.role
    const managerId = draft.manager_user_id || ''
    if (managerId !== oldManager) changes.manager_id = managerId || null
  }
  const hasChanges = Object.keys(changes).length > 0
  const manager = active.find(person => person.user_id === draft.manager_user_id)
  const query = search.trim().toLowerCase()
  const matches = active.filter(person =>
    [person.directory_name, person.contact_email, person.full_name, person.email, person.employee_id, person.job_title]
      .some(value => value?.toLowerCase().includes(query)))
  const managerRows = manager && !matches.includes(manager) ? [manager, ...matches] : matches
  const chooseManager = (id: string) => { patch({ manager_user_id: id || null }); setSearch('') }
  const chain: WorkspaceMember[] = []
  const seen = new Set<string>()
  let supervisor = manager
  while (supervisor && !seen.has(supervisor.user_id)) {
    chain.push(supervisor)
    seen.add(supervisor.user_id)
    supervisor = active.find(person => person.user_id === supervisor?.manager_id)
  }

  const save = useMutation({
    mutationFn: async () => {
      if (member) {
        await workspaceApi.updateMember(workspace.id, member.id, changes)
        return null
      }
      return workspaceApi.addMemberManually(workspace.id, {
        ...draft, team_id: targetTeam?.id ?? draft.team_id,
        ...(restrictedScope ? { access_scope: scope, access_scope_id: scopeId } : {}), full_name: draft.full_name.trim(), email: draft.email.trim(), phone_number: draft.phone_number.trim(),
        employee_id: draft.employee_id.trim(),
      })
    },
    onSuccess: async result => {
      await Promise.all(['workspace-members', 'workspace-teams', 'workspace-team-members'].map(key => client.invalidateQueries({ queryKey: [key, workspace.id] })))
      if (!result) {
        toast.success('Member details updated.')
        onClose()
        return
      }
      if (result.password_setup_email_sent) toast.success('Member added and setup email sent.')
      else if (result.account_created) toast.warning('Member added, but no setup email was sent. Check email delivery or use password reset.')
      else toast.success(targetTeam ? 'Member added to ' + targetTeam.name + '.' : 'Existing account linked to this workspace.')
      onClose()
    },
    onError: failure => setError(getApiError(failure, member ? 'Could not save member details.' : 'Could not add the member. Please check their details.')),
  })

  const basicError = () => {
    if (member) {
      if (draft.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(draft.email.trim()))
        return 'Enter a valid contact email address.'
      const phone = changes.phone_number
      if (phone && (!/^\+?[0-9 ()-]+$/.test(phone) || !/^\d{7,15}$/.test(phone.replace(/\D/g, ''))))
        return 'Enter a valid mobile number with 7 to 15 digits.'
      return ''
    }
    if (restrictedScope && (!scopeId || !targets.data?.some(target => target.id === scopeId && !target.archived_at))) return 'Select an active ' + targetLabel.toLowerCase() + ' before continuing.'
    if (!draft.employee_id.trim()) return 'Enter an employee ID.'
    if (!draft.full_name.trim()) return 'Enter the member’s full name.'
    if (!draft.email.trim()) return 'Enter the member’s email address.'
    if (!draft.phone_number.trim()) return 'Enter the member’s mobile number.'
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(draft.email.trim())) return 'Enter a valid email address.'
    if (!/^\+?[0-9 ()-]+$/.test(draft.phone_number.trim()) || !/^\d{7,15}$/.test(draft.phone_number.replace(/\D/g, '')))
      return 'Enter a valid mobile number with 7 to 15 digits.'
    return ''
  }
  const roleError = () => member || draft.designation_id ? '' : 'Select a designation before continuing.'
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (save.isPending) return
    setError('')
    if (step === 0 || step === 2) {
      const message = basicError()
      if (message) { setStep(0); setError(message); return }
    }
    if (step >= 1) {
      const message = roleError()
      if (message) { setStep(1); setError(message); return }
    }
    if (step < 2) setStep(step + 1)
    else if (!member || hasChanges) save.mutate()
  }

  return <dialog ref={dialog} className="manual-wizard" aria-labelledby="manual-wizard-title" onCancel={event => { event.preventDefault(); if (!save.isPending) onClose() }}>
    <form noValidate onSubmit={submit} aria-busy={save.isPending}>
      <header className="manual-wizard-header">
        <div><UserRound size={20} aria-hidden="true"/><span><h2 id="manual-wizard-title">{member ? 'Edit member' : 'Add member manually'}</h2><p>{member ? 'Update workspace details for ' + nameOf(member) + '.' : targetTeam ? 'This member will be added to ' + targetTeam.name + '.' : 'Create a workspace membership and optionally link a team.'}</p></span></div>
        <button type="button" aria-label={member ? "Close edit member" : "Close manual member form"} disabled={save.isPending} onClick={onClose}><X size={18}/></button>
      </header>
      <ol className="manual-wizard-steps" aria-label={member ? "Edit member steps" : "Add member steps"}>{steps.map((title, index) => {
        const Icon = [UserRound, ShieldCheck, GitBranch][index]
        return <li key={title}><button type="button" disabled={save.isPending} aria-current={index === step ? 'step' : undefined}
          onClick={() => { setError(''); setStep(index) }}><Icon size={16} aria-hidden="true"/>{title}</button></li>
      })}</ol>
      <fieldset ref={body} className="manual-wizard-body" disabled={save.isPending}>
        <legend className="manual-wizard-sr">{steps[step]}</legend>
        {step === 0 && <div className="manual-wizard-grid">
          {canChooseScope && <>
            <label>Access scope<select value={scope} onChange={event => {
              const next = event.currentTarget.value as MemberAccessScope
              setScope(next); setScopeId(''); setError('')
              if (next !== 'WORKSPACE') patch({ team_id: null, role: 'MEMBER', custom_role_id: null })
            }}><option value="WORKSPACE">Workspace</option><option value="PORTFOLIO">Portfolio</option><option value="SUBSPACE">Project</option></select></label>
            {restrictedScope && <>
              <label>{targetLabel}<select required value={scopeId} disabled={targets.isLoading || targets.isError}
                onChange={event => { setScopeId(event.currentTarget.value); setError('') }}>
                <option value="">{targets.isLoading ? 'Loading...' : 'Select a ' + targetLabel.toLowerCase()}</option>
                {(targets.data || []).filter(target => !target.archived_at).map(target => {
                  const spaceName = spaces.data?.find(item => item.id === target.space)?.name
                  const labels = [target.name]
                  const seen = new Set<string>([target.id])
                  let folderId = 'folder' in target ? target.folder : target.parent
                  while (folderId && !seen.has(folderId)) {
                    const folder = folders.data?.find(item => item.id === folderId)
                    if (!folder) break
                    labels.unshift(folder.name)
                    seen.add(folderId)
                    folderId = folder.parent
                  }
                  if (spaceName) labels.unshift(spaceName)
                  return <option key={target.id} value={target.id}>{labels.join(' / ')}</option>
                })}
              </select></label>
              <p className="manual-wizard-hint">This member gets view-only access to the selected destination and its permitted work, not the rest of the workspace.</p>
              {targets.isError && <p role="alert">Could not load destinations. <button type="button" onClick={() => void targets.refetch()}>Retry</button></p>}
            </>}
          </>}
          <label><span className="manual-wizard-field-title">Employee ID {member ? <small>Optional</small> : <small aria-hidden="true">*</small>}</span><input required={!member} data-initial-focus={member ? true : undefined} maxLength={32} placeholder={member ? "No employee ID" : "Enter employee ID"} value={draft.employee_id} onChange={e => patch({ employee_id: e.target.value })}/></label>
          <label><span className="manual-wizard-field-title">Full name{!member&&<small className="manual-wizard-required" aria-hidden="true"/>}</span><input required={!member} data-initial-focus={!member ? true : undefined} maxLength={180} autoComplete="name" value={draft.full_name} onChange={e => patch({ full_name: e.target.value })}/></label>
          <label><span className="manual-wizard-field-title">{member ? 'Contact email address' : 'Email address'}{!member&&<small className="manual-wizard-required" aria-hidden="true"/>}</span><input required={!member} type="email" maxLength={254} autoComplete="email" value={draft.email} onChange={e => patch({ email: e.target.value })}/></label>
          <label><span className="manual-wizard-field-title">Mobile number{!member&&<small className="manual-wizard-required" aria-hidden="true"/>}</span><input required={!member} type="tel" maxLength={25} autoComplete="tel" placeholder="+91 98765 43210" value={draft.phone_number} onChange={e => patch({ phone_number: e.target.value })}/></label>
          {member ? <p className="manual-wizard-hint">Name, email and mobile edits apply to this workspace directory only. They do not change sign-in or password recovery. Clear name or email to show the account value again.</p> : targetTeam ? <label>Team<input value={targetTeam.name} readOnly/></label> : !restrictedScope && <label><span className="manual-wizard-field-title">Team <small>Optional</small></span><select value={draft.team_id || ''} onChange={e => patch({ team_id: e.target.value || null })}>
            <option value="">No team yet</option>{teams.map(team => <option key={team.id} value={team.id}>{team.name}</option>)}</select></label>}
          <label><span className="manual-wizard-field-title">Department <small>Optional</small></span><input maxLength={120} value={draft.department || ''} onChange={e => patch({ department: e.target.value })}/></label>
          {member && <>
            <label>Location<input maxLength={120} value={draft.location || ''} onChange={e => patch({ location: e.target.value })}/></label>
            <label>Employment type<select value={draft.employment_type || ''} onChange={e => patch({ employment_type: e.target.value as Draft['employment_type'] })}>
              <option value="">Not set</option><option value="FULL_TIME">Full time</option><option value="PART_TIME">Part time</option><option value="CONTRACT">Contract</option><option value="INTERN">Intern</option><option value="TEMPORARY">Temporary</option>
            </select></label>
            <label>Start date<input type="date" value={draft.start_date || ''} onChange={e => patch({ start_date: e.target.value || null })}/></label>
          </>}
        </div>}
        {step === 1 && <div className="manual-wizard-grid">
          <label>Workspace role<select disabled={restrictedScope || Boolean(member?.access_scope) || (Boolean(member) && !canEditBaseRole)} value={draft.role} onChange={e => patch({ role: e.target.value as Draft['role'], custom_role_id: null })}>
            <option value="MEMBER">Member</option>{(workspace.role === 'OWNER' || workspace.portal_admin) && <option value="ADMIN">Admin</option>}
            {((workspace.portal_admin && !member) || member?.role === 'OWNER') && <option value="OWNER">Workspace Owner</option>}</select></label>
          {draft.role === 'OWNER' && <p className="manual-wizard-hint">Workspace Owners have full control of this workspace only. They do not get Portal Admin access.</p>}
          <DesignationField workspaceId={workspace.id} value={draft.job_title || ''} onChange={(job_title, designation_id) => patch({ job_title, designation_id })} required={!member}/>
          {member?.custom_role_name && <label>Privilege role<input value={member.custom_role_name} readOnly/></label>}
          {!member && !restrictedScope && canManageRoles && draft.role === 'MEMBER' && <label><span className="manual-wizard-field-title">Privilege role <small>Optional</small></span><select value={draft.custom_role_id || ''} onChange={e => patch({ custom_role_id: e.target.value || null })}>
            <option value="">Default Member privileges</option>
            {roles.filter(role => role.assignable !== false).map(role => <option key={role.id} value={role.id}>{role.name}</option>)}</select></label>}
          <p className="manual-wizard-hint">Roles control access. A designation is a job title and does not grant permissions.</p>
        </div>}
        {step === 2 && <>
          <div className="manual-wizard-grid">
            <div className="manual-wizard-manager-search">
              <label>Find a reporting manager<input type="search" placeholder="Search name, email or employee ID" value={search} onChange={e => setSearch(e.target.value)}/></label>
              {query && (matches.length ? <ul aria-label="Matching reporting managers">
                {matches.map(person => <li key={person.user_id}><button type="button"
                  onClick={() => { const field = dialog.current?.querySelector<HTMLSelectElement>('[data-reporting-manager]'); chooseManager(person.user_id); field?.focus() }}>
                  <strong>{nameOf(person)}</strong><small>{[person.employee_id, person.email].filter(Boolean).join(' / ')}</small>
                </button></li>)}
              </ul> : <p role="status">No active members match this search.</p>)}
            </div>
            <label>Reporting manager<select data-reporting-manager value={draft.manager_user_id || ''} onChange={e => chooseManager(e.target.value)}>
              <option value="">No manager</option>{existingManagerUnavailable && draft.manager_user_id === oldManager && <option value={oldManager}>{member?.manager_name || member?.manager_agent_name || "Current manager"}</option>}{managerRows.map(person => <option key={person.user_id} value={person.user_id}>{nameOf(person)}{person.employee_id ? ' (' + person.employee_id + ')' : ''}</option>)}</select></label>
            <label>Manager designation<input readOnly value={manager?.job_title || ''} placeholder="Filled from their profile"/></label>
            <label>Manager employee ID<input readOnly value={manager?.employee_id || ''} placeholder="Filled from their profile"/></label>
          </div>
          <h3>Reporting line</h3>
          {chain.length ? <ol className="manual-wizard-chain">{chain.map((person, index) => <li key={person.user_id}><b>R{index + 1}</b><span>{nameOf(person)}</span><small>{[person.employee_id, person.job_title].filter(Boolean).join(' · ')}</small></li>)}</ol>
            : existingManagerUnavailable && draft.manager_user_id === oldManager ? <p className="manual-wizard-hint">Current manager: {member?.manager_name || member?.manager_agent_name || "Not in the active directory"}.</p> : <p className="manual-wizard-hint">No manager selected. This member will be at the top of their reporting line.</p>}
        </>}
        {error && <p role="alert" className="manual-member-error">{error}</p>}
      </fieldset>
      <footer className="manual-wizard-footer">
        <small>Step {step + 1} of {steps.length}</small>
        <div><button className="teams-button subtle" type="button" disabled={save.isPending} onClick={onClose}>Cancel</button>
          {step > 0 && <button className="teams-button subtle" type="button" disabled={save.isPending} onClick={() => { setError(''); setStep(step - 1) }}><ArrowLeft size={15}/> Back</button>}
          <button className="teams-button primary" type="submit" disabled={save.isPending || Boolean(member && step === 2 && !hasChanges)}>{step < 2 ? <>Next <ArrowRight size={15}/></> : member ? save.isPending ? 'Saving...' : 'Save changes' : save.isPending ? 'Adding...' : 'Add member'}</button></div>
      </footer>
    </form>
  </dialog>
}
