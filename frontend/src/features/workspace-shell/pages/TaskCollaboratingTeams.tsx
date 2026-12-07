import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { http, getApiError } from '../../../core/api/http'
import type { WorkspaceTeam } from '../../workspaces/workspaceService'
import './TaskCollaboratingTeams.css'

type Team = Pick<WorkspaceTeam, 'id' | 'name'>
type Props = {
  taskId: string
  workspaceId: string
  ownTeamId?: string | null
  teams: WorkspaceTeam[]
}

export default function TaskCollaboratingTeams({ taskId, workspaceId, ownTeamId, teams }: Props) {
  const [open, setOpen] = useState(false)
  const key = ['task-collaborating-teams', workspaceId, taskId]
  const url = '/home/tasks/' + taskId + '/collaborating-teams/'
  const headers = { 'X-Workspace-ID': workspaceId }
  const query = useQuery({ queryKey: key, enabled: open, queryFn: async () => (await http.get<Team[]>(url, { headers })).data })
  const client = useQueryClient()
  const save = useMutation({
    mutationFn: async (team_ids: string[]) => (await http.put<Team[]>(url, { team_ids }, { headers })).data,
    onSuccess: next => {
      client.setQueryData(key, next)
      void client.invalidateQueries({ queryKey: ['home-overview-all-tasks'] })
      void client.invalidateQueries({ queryKey: ['home-tasks', workspaceId] })
    },
  })
  return <details className="task-team-share" open={open} onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary>Collaborating teams{query.data ? ' (' + query.data.length + ')' : ''}</summary>
    {open&&<div className="task-team-share-content">
      <p>Share just this task. Private list and project permissions still apply.</p>
      {query.isPending ? <p role="status">Loading collaborating teams.</p>
        : query.isError ? <p role="alert">Could not load collaborating teams. <button type="button" onClick={()=>void query.refetch()}>Retry</button></p>
        : <TeamChecklist saved={query.data} teams={teams.filter(t=>t.id!==ownTeamId)} busy={save.isPending} savedMessage={save.isSuccess}
                         error={save.error ? getApiError(save.error, 'Could not save collaborating teams.') : ''}
                         onSave={ids=>save.mutate(ids)} onChange={save.reset}/>}
    </div>}
  </details>
}

function TeamChecklist({saved,teams,busy,savedMessage,error,onSave,onChange}:{saved:Team[];teams:Team[];busy:boolean;savedMessage:boolean;error:string;onSave:(ids:string[])=>void;onChange:()=>void}){
  const savedIds=saved.map(team=>team.id)
  const [draft,setDraft]=useState<string[]|null>(null)
  const selected=draft??savedIds
  const dirty=selected.length!==savedIds.length||selected.some(id=>!savedIds.includes(id))
  return <form onSubmit={event=>{event.preventDefault();if(dirty&&!busy)onSave(selected)}}>
    <fieldset disabled={busy}>
      <legend>Choose teams</legend>
      {teams.length?teams.map(team=><label key={team.id}><input type="checkbox" checked={selected.includes(team.id)} onChange={event=>{
        onChange()
        setDraft(event.target.checked?[...selected,team.id]:selected.filter(id=>id!==team.id))
      }}/>{team.name}</label>):<p>No additional teams in this workspace.</p>}
    </fieldset>
    {error&&<p role="alert">{error}</p>}
    {savedMessage&&!dirty&&<p role="status">Collaborating teams saved.</p>}
    <button className="task-secondary-button" type="submit" disabled={!dirty||busy}>{busy?'Saving…':'Save collaborating teams'}</button>
  </form>
}
