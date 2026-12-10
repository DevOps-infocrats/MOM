import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { homeApi, type Task } from '../home/homeService'
import { workspaceApi, type Workspace } from './workspaceService'
import './DeveloperTeams.css'
import WatchersPanel from './WatchersPanel'

export default function DeveloperTeams({workspace,onOpenTask}:{workspace:Workspace;onOpenTask?:(task:Task)=>void}){
  const [showWatching,setShowWatching]=useState(false)
  const [teamId,setTeamId]=useState('')
  const teams=useQuery({queryKey:['developer-teams',workspace.id],queryFn:()=>workspaceApi.teams(workspace.id)})
  const active=teams.data?.find(team=>team.id===teamId)||teams.data?.[0]
  const roster=useQuery({
    queryKey:['developer-team-roster',workspace.id,active?.id],
    queryFn:()=>workspaceApi.teamMembers(workspace.id,active!.id),
    enabled:Boolean(active)
  })
  const tasks=useQuery({queryKey:['developer-team-tasks',workspace.id],queryFn:()=>homeApi.tasksForWorkspace(workspace.id),enabled:Boolean(active)})
  const related=tasks.data?.filter(task=>task.team_id===active?.id||task.visible_collaboration_team_ids?.includes(active?.id||''))||[]
  return <div className="developer-teams">
    <header><small>{workspace.name}</small><h1>My teams</h1><p>View the teams you belong to and work they own or collaborate on.</p></header>
    <button className="teams-button" aria-expanded={showWatching} onClick={()=>setShowWatching(value=>!value)}>Watching</button>
    {showWatching&&<WatchersPanel key={workspace.id} workspaceId={workspace.id}/>}
    {!showWatching&&(teams.isPending?<p role="status">Loading your teams.</p>:teams.isError?<p role="alert">Teams could not be loaded. <button type="button" onClick={()=>void teams.refetch()}>Retry</button></p>:!active?<p>You are not assigned to a team. Directly assigned or shared work remains available in Overview.</p>:<>
      <nav aria-label="My teams">{teams.data.map(team=><button type="button" key={team.id} aria-pressed={active.id===team.id} onClick={()=>setTeamId(team.id)}>{team.name}</button>)}</nav>
      <section className="teams-panel"><header><h2>{active.name}</h2><p>{active.description||'Team members and related work.'}</p></header>
        <div className="developer-team-columns">
          <div><h3>Members</h3>{roster.isPending?<p role="status">Loading members.</p>:roster.isError?<p role="alert">Members could not be loaded. <button type="button" onClick={()=>void roster.refetch()}>Retry</button></p>:roster.data.length?<ul>{roster.data.map(person=><li key={person.id}><strong>{person.full_name||person.email}</strong><small>{person.job_title||person.role}</small></li>)}</ul>:<p>No members to show.</p>}</div>
          <div><h3>Related tasks</h3>{tasks.isPending?<p role="status">Loading related tasks.</p>:tasks.isError?<p role="alert">Tasks could not be loaded. <button type="button" onClick={()=>void tasks.refetch()}>Retry</button></p>:related.length?<ul>{related.map(task=><li key={task.id}><span>{onOpenTask?<button type="button" className="developer-team-task" onClick={()=>onOpenTask(task)}>{task.title}</button>:<strong>{task.title}</strong>}<small>{(task.team_id!==active.id?'Shared · ':'')+task.status.replaceAll('_',' ')}</small></span></li>)}</ul>:<p>No related tasks to show.</p>}</div>
        </div>
      </section>
    </>)}
  </div>
}
