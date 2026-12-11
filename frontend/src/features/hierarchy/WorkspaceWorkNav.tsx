import { BriefcaseBusiness, FolderKanban, ListTodo } from 'lucide-react'
import { Link } from 'react-router-dom'
import { workHubHref } from './workspaceWorkLinks'

export function WorkspaceWorkNav({workspace, projects, tasks = true}: {workspace: string; projects: boolean; tasks?: boolean}) {
  return <nav className="workspace-work-nav" aria-label="Browse workspace work">
    <Link to={workHubHref(workspace,'portfolios')}><BriefcaseBusiness size={15} aria-hidden="true"/> Portfolios</Link>
    {projects&&<Link to={workHubHref(workspace,'projects')}><FolderKanban size={15} aria-hidden="true"/> Projects</Link>}
    {tasks&&<Link to={workHubHref(workspace,'tasks')}><ListTodo size={15} aria-hidden="true"/> Tasks</Link>}
  </nav>
}
