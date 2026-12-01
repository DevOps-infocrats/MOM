import { useState, type DragEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { BriefcaseBusiness, Layers3, ListTodo, Search, ChevronDown, ArrowUpRight, Building2, GripVertical } from 'lucide-react'
import { toast } from 'sonner'
import { homeApi, type Task } from '../home/homeService'
import { workspaceApi } from '../workspaces/workspaceService'
import { TaskGroupedList } from '../workspace-shell/pages/TaskGroupedList'
import HierarchyListViews, { type ListView } from './HierarchyListViews'
import { hierarchyApi, type Folder, type WorkList } from './hierarchyService'
import StatusEditor from './StatusEditor'
import SpaceAccessEditor from './SpaceAccessEditor'
import ScopeAccessEditor from './ScopeAccessEditor'
import './SpacesPage.css'

type Kind = 'space'|'folder'|'list'|'group'
type OrderKind = 'spaces'|'folders'|'lists'|'groups'
type Draft = { kind: Kind; space?: string; folder?: string|null; parent?: string|null; list?: string }

export default function SpacesPage({ workspaceId, workspaceName = 'Workspace', onCreateWorkspace, workspaceRole = 'OWNER', onOpenTask, onAddSubtask, onComment }: { workspaceId: string; workspaceName?: string; onCreateWorkspace?: () => void; workspaceRole?: 'OWNER'|'ADMIN'|'MEMBER'; onOpenTask?: (task: Task) => void; onAddSubtask?: (task: Task) => void; onComment?: (task: Task) => void }) {
  const client = useQueryClient()
  const [search, setSearch] = useState('')
  const [collapsedSpaces, setCollapsedSpaces] = useState<string[]>([])
  const toggleSpace = (id: string) => setCollapsedSpaces(ids => ids.includes(id) ? ids.filter(value => value !== id) : [...ids, id])
  const [showArchived, setShowArchived] = useState(false)
  const spaces = useQuery({ queryKey: ['spaces', workspaceId, showArchived], queryFn: () => hierarchyApi.spaces(showArchived) })
  const folders = useQuery({ queryKey: ['folders', workspaceId, showArchived], queryFn: () => hierarchyApi.folders(showArchived) })
  const lists = useQuery({ queryKey: ['lists', workspaceId, showArchived], queryFn: () => hierarchyApi.lists(showArchived) })
  const groups = useQuery({ queryKey: ['groups', workspaceId, showArchived], queryFn: () => hierarchyApi.groups(showArchived) })
  const tasks = useQuery({ queryKey: ['hierarchy-tasks', workspaceId], queryFn: homeApi.tasks })
  const [draft, setDraft] = useState<Draft|null>(null)
  const [name, setName] = useState('')
  const [taskDraft, setTaskDraft] = useState<string|null>(null)
  const [openedList, setOpenedList] = useState<string|null>(null)
  const [listView, setListView] = useState<ListView>('List')
  const [taskTitle, setTaskTitle] = useState('')
  const [statusEditor, setStatusEditor] = useState<{ kind: 'spaces'|'lists'; id: string }|null>(null)
  const [accessEditor, setAccessEditor] = useState<{ kind: 'spaces'|'folders'|'lists'; id: string }|null>(null)
  const [spaceVisibility, setSpaceVisibility] = useState<'WORKSPACE'|'PRIVATE'>('WORKSPACE')
  const [dragging, setDragging] = useState<{ kind: OrderKind; id: string }|null>(null)
  const [dropTarget, setDropTarget] = useState<string|null>(null)
  const listStatuses = useQuery({ queryKey: ['hierarchy-statuses', 'lists', openedList], queryFn: () => hierarchyApi.statuses('lists', openedList!), enabled: !!openedList })
  const listMembers = useQuery({ queryKey: ['workspace-members', workspaceId], queryFn: () => workspaceApi.members(workspaceId), enabled: !!openedList })
  const canEdit = (spaceId: string) => spaces.data?.find(space => space.id === spaceId)?.can_edit !== false
  const refresh = () => Promise.all(['spaces','folders','lists','groups','hierarchy-tasks','home-tasks'].map(key => client.invalidateQueries({ queryKey: [key] })))
  const create = useMutation({
    mutationFn: async () => {
      if (!draft) return
      if (draft.kind === 'space') return hierarchyApi.createSpace(name.trim(), spaceVisibility)
      if (draft.kind === 'folder') return hierarchyApi.createFolder(draft.space!, name.trim(), draft.parent || null)
      if (draft.kind === 'list') return hierarchyApi.createList(draft.space!, name.trim(), draft.folder || null)
      return hierarchyApi.createGroup(draft.list!, name.trim())
    },
    onSuccess: () => { setDraft(null); setName(''); setSpaceVisibility('WORKSPACE'); void refresh(); toast.success('Added to workspace.') },
    onError: () => toast.error('Could not create this item.'),
  })
  const createTask = useMutation({ mutationFn: () => homeApi.saveTask({ title: taskTitle.trim(), work_list: taskDraft, priority: 'NORMAL' }), onSuccess: () => { setTaskDraft(null); setTaskTitle(''); void refresh(); toast.success('Task added.') }, onError: () => toast.error('Could not add task.') })
  const updateListTask = useMutation({ mutationFn: homeApi.updateTask, onSuccess: () => void refresh(), onError: () => toast.error('Could not update task.') })
  const moveTask = useMutation({ mutationFn: ({ id, list }: { id: string; list: string }) => homeApi.moveTask(id, list), onSuccess: () => { void refresh(); toast.success('Task moved.') }, onError: () => toast.error('Could not move task.') })
  const addTaskToList = useMutation({ mutationFn: ({ id, list }: { id: string; list: string }) => homeApi.addTaskToList(id, list), onSuccess: () => { void refresh(); toast.success('Task added to portfolio.') }, onError: () => toast.error('Could not add task to portfolio.') })
  const removeTaskFromList = useMutation({ mutationFn: ({ id, list }: { id: string; list: string }) => homeApi.removeTaskFromList(id, list), onSuccess: () => { void refresh(); toast.success('Task removed from portfolio.') }, onError: () => toast.error('Could not remove task from portfolio.') })
  const changeArchive = useMutation({ mutationFn: ({ kind, id, restore }: { kind: 'spaces'|'folders'|'lists'|'groups'; id: string; restore: boolean }) => restore ? hierarchyApi.restore(kind, id) : hierarchyApi.archive(kind, id), onSuccess: () => { void refresh(); toast.success('Hierarchy updated.') }, onError: () => toast.error('Could not update this item.') })
  const reorder = useMutation({ mutationFn: ({ kind, ids }: { kind: 'spaces'|'folders'|'lists'|'groups'; ids: string[] }) => hierarchyApi.reorder(kind, ids), onSuccess: () => void refresh(), onError: () => toast.error('Could not reorder these items.') })
  const moveControls = (kind: OrderKind, node: { id: string; name: string; archived_at?: string|null }, siblings: { id: string; archived_at?: string|null }[], editable = true) => {
    if (node.archived_at || !editable || (kind === 'spaces' && workspaceRole === 'MEMBER')) return null
    const active = siblings.filter(sibling => !sibling.archived_at)
    const index = active.findIndex(sibling => sibling.id === node.id)
    const move = (offset: number) => { const ids = active.map(sibling => sibling.id); [ids[index], ids[index + offset]] = [ids[index + offset], ids[index]]; reorder.mutate({ kind, ids }) }
    return <><button type="button" className="hierarchy-drag-handle" draggable={!reorder.isPending} aria-label={`Drag ${node.name} to reorder`} title="Drag to reorder siblings" disabled={reorder.isPending} onDragStart={event => { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', `${kind}:${node.id}`); setDragging({ kind, id: node.id }) }} onDragEnd={() => { setDragging(null); setDropTarget(null) }}><GripVertical size={15}/></button><button aria-label={`Move ${node.name} up`} disabled={index <= 0 || reorder.isPending} onClick={() => move(-1)}>↑</button><button aria-label={`Move ${node.name} down`} disabled={index < 0 || index >= active.length - 1 || reorder.isPending} onClick={() => move(1)}>↓</button></>
  }
  const dropControls = (kind: OrderKind, targetId: string, siblings: { id: string; archived_at?: string|null }[]) => {
    const active = siblings.filter(sibling => !sibling.archived_at)
    const allowed = dragging?.kind === kind && dragging.id !== targetId && active.some(sibling => sibling.id === dragging.id) && active.some(sibling => sibling.id === targetId) && !reorder.isPending
    return {
      onDragOver: (event: DragEvent<HTMLDivElement>) => { if (allowed) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setDropTarget(`${kind}:${targetId}`) } },
      onDragLeave: (event: DragEvent<HTMLDivElement>) => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDropTarget(null) },
      onDrop: (event: DragEvent<HTMLDivElement>) => {
        event.stopPropagation()
        event.preventDefault()
        if (!allowed || !dragging) return
        const ids = active.map(sibling => sibling.id).filter(id => id !== dragging.id)
        const targetIndex = ids.indexOf(targetId)
        const after = active.findIndex(sibling => sibling.id === dragging.id) < active.findIndex(sibling => sibling.id === targetId)
        ids.splice(targetIndex + (after ? 1 : 0), 0, dragging.id)
        setDragging(null)
        setDropTarget(null)
        reorder.mutate({ kind, ids })
      },
    }
  }
  const archiveButton = (kind: 'spaces'|'folders'|'lists'|'groups', id: string, archivedAt?: string|null) => <button disabled={changeArchive.isPending} onClick={() => changeArchive.mutate({ kind, id, restore: !!archivedAt })}>{archivedAt ? 'Restore' : 'Archive'}</button>
  const kindLabel = (kind: Kind) => kind === 'list' ? 'portfolio' : kind === 'group' ? 'group' : 'subspace'
  const start = (next: Draft) => { setDraft(next); setName(''); setSpaceVisibility('WORKSPACE') }
  const form = (target: Draft) => draft && JSON.stringify(draft) === JSON.stringify(target) && <form className="hierarchy-create" onSubmit={event => { event.preventDefault(); if (name.trim()) create.mutate() }}>
    <input aria-label={`New ${kindLabel(draft.kind)} name`} autoFocus placeholder={`${kindLabel(draft.kind)} name`} value={name} onChange={event => setName(event.target.value)} />
    {draft.kind === 'space' && <select aria-label="New subspace visibility" value={spaceVisibility} onChange={event => setSpaceVisibility(event.target.value as typeof spaceVisibility)}><option value="WORKSPACE">Everyone in workspace</option><option value="PRIVATE">Private</option></select>}
    <button className="home-primary" disabled={!name.trim() || create.isPending}>Create</button>
    <button type="button" onClick={() => setDraft(null)}>Cancel</button>
  </form>
  const renderList = (list: WorkList) => <div className="hierarchy-list" key={list.id}>
    <div className={`hierarchy-node-title ${dropTarget === `lists:${list.id}` ? 'hierarchy-drop-target' : ''}`} {...dropControls('lists', list.id, lists.data?.filter(item => item.space === list.space && item.folder === list.folder) || [])}><b><small className="hierarchy-kind">Portfolio</small> <BriefcaseBusiness size={17}/> {list.name} {list.visibility === 'PRIVATE' && <small>🔒 Private</small>}</b><button onClick={() => setOpenedList(list.id)} aria-label={`Open ${list.name} portfolio`}>Open Portfolio <ArrowUpRight size={14}/></button><div className="hierarchy-node-controls">{moveControls('lists', list, lists.data?.filter(item => item.space === list.space && item.folder === list.folder) || [], (list.can_edit ?? canEdit(list.space)))}{(list.can_manage ?? (workspaceRole !== 'MEMBER' && canEdit(list.space))) && <button onClick={() => setAccessEditor({ kind: 'lists', id: list.id })} aria-label={`Access ${list.name}`}>Access</button>}{!list.archived_at && (list.can_edit ?? canEdit(list.space)) && <>{workspaceRole !== 'MEMBER' && <button onClick={() => setStatusEditor({ kind: 'lists', id: list.id })}>Statuses</button>}<button onClick={() => start({ kind: 'group', list: list.id })}>+ Group</button><button onClick={() => { setTaskDraft(list.id); setTaskTitle('') }}>+ Task</button><select aria-label={`Add existing task to ${list.name}`} value="" disabled={addTaskToList.isPending} onChange={event => addTaskToList.mutate({ id: event.target.value, list: list.id })}><option value="">+ Existing task</option>{tasks.data?.filter(task => !task.parent && !(task.list_ids || [task.work_list]).includes(list.id)).map(task => <option key={task.id} value={task.id}>{task.title}</option>)}</select></>}{(list.can_edit ?? canEdit(list.space)) && archiveButton('lists', list.id, list.archived_at)}</div></div>
    {accessEditor?.kind === 'lists' && accessEditor.id === list.id && <ScopeAccessEditor kind="lists" id={list.id} name={list.name} visibility={list.visibility ?? null} workspaceId={workspaceId} onClose={() => setAccessEditor(null)}/>}{statusEditor?.kind === 'lists' && statusEditor.id === list.id && <StatusEditor kind="lists" id={list.id} name={list.name} onClose={() => setStatusEditor(null)}/>}
    {form({ kind: 'group', list: list.id })}
    {taskDraft === list.id && <form className="hierarchy-create" onSubmit={event => { event.preventDefault(); if (taskTitle.trim()) createTask.mutate() }}><input aria-label={`New task in ${list.name}`} autoFocus value={taskTitle} onChange={event => setTaskTitle(event.target.value)} placeholder="Task name"/><button className="home-primary" disabled={!taskTitle.trim() || createTask.isPending}>Add task</button><button type="button" onClick={() => setTaskDraft(null)}>Cancel</button></form>}
    {groups.data?.filter(group => group.list === list.id).map(group => <div className={`hierarchy-group ${dropTarget === `groups:${group.id}` ? 'hierarchy-drop-target' : ''}`} key={group.id} {...dropControls('groups', group.id, groups.data?.filter(item => item.list === list.id) || [])}>◇ {group.name} {moveControls('groups', group, groups.data?.filter(item => item.list === list.id) || [], canEdit(list.space))} {canEdit(list.space) && archiveButton('groups', group.id, group.archived_at)}</div>)}
    {tasks.data?.filter(task => !task.parent && (task.list_ids || [task.work_list]).includes(list.id)).map(task => <div className="hierarchy-task" key={task.id}><button type="button" className="hierarchy-task-open" onClick={() => onOpenTask?.(task)}>◯ {task.title}{!!task.subtasks?.length && <small>{task.subtasks.length} subtasks</small>}</button>{canEdit(list.space) && (task.work_list === list.id ? <select aria-label={`Move ${task.title} to portfolio`} value={list.id} onChange={event => moveTask.mutate({ id: task.id, list: event.target.value })}>{lists.data?.filter(option => !option.archived_at && canEdit(option.space)).map(option => <option key={option.id} value={option.id}>{option.name}</option>)}</select> : <button aria-label={`Remove ${task.title} from ${list.name}`} disabled={removeTaskFromList.isPending} onClick={() => removeTaskFromList.mutate({ id: task.id, list: list.id })}>Remove from portfolio</button>)}</div>)}
  </div>
  const renderFolder = (folder: Folder) => <div className="hierarchy-folder" key={folder.id}>
    <div className={`hierarchy-node-title ${dropTarget === `folders:${folder.id}` ? 'hierarchy-drop-target' : ''}`} {...dropControls('folders', folder.id, folders.data?.filter(item => item.space === folder.space && item.parent === folder.parent) || [])}><b><small className="hierarchy-kind">Subspace</small> <Layers3 size={17}/> {folder.name} {folder.visibility === 'PRIVATE' && <small>🔒 Private</small>}</b><div className="hierarchy-node-controls">{moveControls('folders', folder, folders.data?.filter(item => item.space === folder.space && item.parent === folder.parent) || [], (folder.can_edit ?? canEdit(folder.space)))}{(folder.can_manage ?? (workspaceRole !== 'MEMBER' && canEdit(folder.space))) && <button onClick={() => setAccessEditor({ kind: 'folders', id: folder.id })} aria-label={`Access ${folder.name}`}>Access</button>}{!folder.archived_at && (folder.can_edit ?? canEdit(folder.space)) && <><button onClick={() => start({ kind: 'folder', space: folder.space, parent: folder.id })}>+ Subspace</button><button onClick={() => start({ kind: 'list', space: folder.space, folder: folder.id })}>+ Portfolio</button></>}{(folder.can_edit ?? canEdit(folder.space)) && archiveButton('folders', folder.id, folder.archived_at)}</div></div>
    {accessEditor?.kind === 'folders' && accessEditor.id === folder.id && <ScopeAccessEditor kind="folders" id={folder.id} name={folder.name} visibility={folder.visibility ?? null} workspaceId={workspaceId} onClose={() => setAccessEditor(null)}/>}
    {form({ kind: 'folder', space: folder.space, parent: folder.id })}{form({ kind: 'list', space: folder.space, folder: folder.id })}
    {folders.data?.filter(child => child.parent === folder.id).map(renderFolder)}
    {lists.data?.filter(list => list.folder === folder.id).map(renderList)}
  </div>
  const currentList = lists.data?.find(list => list.id === openedList)
  if (openedList && currentList) {
    const currentSpace = spaces.data?.find(space => space.id === currentList.space)
    const listTasks = tasks.data?.filter(task => !task.parent && (task.list_ids || [task.work_list]).includes(openedList)) || []
    const ancestors: string[] = []
    let folderId = currentList.folder
    const visited = new Set<string>()
    while (folderId && !visited.has(folderId)) {
      visited.add(folderId)
      const folder = folders.data?.find(item => item.id === folderId)
      if (!folder) break
      ancestors.unshift(folder.name)
      folderId = folder.parent
    }
    const portfolioPath = [workspaceName, currentSpace?.name, ...ancestors].filter(Boolean).join(' / ')
    const editable = !currentList.archived_at && (currentList.can_edit ?? canEdit(currentList.space))
    const editListStatuses = () => setStatusEditor({ kind: 'lists', id: currentList.id })
    return <div className="spaces-list-view">
      <header className="spaces-list-header"><div><button type="button" onClick={() => setOpenedList(null)}>← Spaces</button><span>{portfolioPath} /</span><h1>{currentList.name}</h1></div><div>{workspaceRole !== 'MEMBER' && <button type="button" onClick={() => setStatusEditor({ kind: 'lists', id: currentList.id })}>Manage statuses</button>}{editable && <button type="button" onClick={() => { setTaskDraft(currentList.id); setTaskTitle('') }}>+ Add Task</button>}</div></header>
      <nav className="spaces-list-tabs" aria-label="Portfolio views">{(['List', 'Board', 'Calendar', 'Gantt', 'Table'] as const).map(view => <button type="button" key={view} className={listView === view ? 'selected' : ''} onClick={() => setListView(view)}>{view}</button>)}</nav>
      <div className="spaces-list-toolbar"><span>◈ Group: Status</span><span>Subtasks</span><small>{listTasks.length} tasks · {listTasks.reduce((sum, task) => sum + (task.subtasks?.length || 0), 0)} direct subtasks</small></div>
      {taskDraft === currentList.id && <form className="spaces-list-add" onSubmit={event => { event.preventDefault(); if (taskTitle.trim()) createTask.mutate() }}><input aria-label={`New task in ${currentList.name}`} autoFocus placeholder="Task name" value={taskTitle} onChange={event => setTaskTitle(event.target.value)}/><button type="submit" disabled={!taskTitle.trim() || createTask.isPending}>Create task</button><button type="button" onClick={() => setTaskDraft(null)}>Cancel</button></form>}
      {listStatuses.isLoading ? <p className="spaces-list-loading">Loading portfolio statuses…</p> : listView === 'List' ? <TaskGroupedList tasks={listTasks} statuses={listStatuses.data?.statuses || []} members={listMembers.data?.filter(member => member.state === 'ACTIVE') || []} onOpen={task => onOpenTask?.(task)} onUpdate={task => { if (editable) updateListTask.mutate(task) }} onAddSubtask={task => { if (editable) onAddSubtask?.(task) }} onComment={task => onComment?.(task)} onEditStatuses={workspaceRole === 'MEMBER' || currentList.can_manage === false ? undefined : editListStatuses}/> : <HierarchyListViews view={listView} tasks={listTasks} statuses={listStatuses.data?.statuses || []} onOpen={task => onOpenTask?.(task)} onUpdate={task => { if (editable) updateListTask.mutate(task) }} onEditStatuses={workspaceRole === 'MEMBER' || currentList.can_manage === false ? undefined : editListStatuses}/>}
      {statusEditor?.kind === 'lists' && statusEditor.id === currentList.id && <StatusEditor kind="lists" id={currentList.id} name={currentList.name} onClose={() => setStatusEditor(null)}/>}
    </div>
  }
  const searchTerm = search.trim().toLowerCase()
  const visibleSpaces = spaces.data?.filter(space => !searchTerm || space.name.toLowerCase().includes(searchTerm)
    || folders.data?.some(folder => folder.space === space.id && folder.name.toLowerCase().includes(searchTerm))
    || lists.data?.some(list => list.space === space.id && (list.name.toLowerCase().includes(searchTerm)
      || tasks.data?.some(task => !task.parent && (task.list_ids || [task.work_list]).includes(list.id) && task.title.toLowerCase().includes(searchTerm)))))
  return <div className="spaces-page"><header className="spaces-heading"><div><small className="hierarchy-workspace-label"><Building2 size={14}/> YOUR WORKSPACE</small><h1>{workspaceName}</h1><p className="home-muted">One place for your teams, projects, and everyday work.</p></div>{onCreateWorkspace && <button type="button" className="hierarchy-new-workspace" onClick={onCreateWorkspace}>+ Create workspace</button>}<button className="home-primary" onClick={() => start({ kind: 'space' })}>+ New Subspace</button></header>
    <div className="hierarchy-overview" aria-label="Workspace structure">
      <div><i className="hierarchy-stat-icon"><Layers3 size={21}/></i><strong>{spaces.data?.filter(item => !item.archived_at).length || 0}</strong><span>Subspaces</span></div>
      <div><i className="hierarchy-stat-icon"><BriefcaseBusiness size={21}/></i><strong>{lists.data?.filter(item => !item.archived_at).length || 0}</strong><span>Portfolios</span></div>
      <div><i className="hierarchy-stat-icon"><ListTodo size={21}/></i><strong>{tasks.data?.filter(item => !item.parent && item.work_list && lists.data?.some(list => list.id === item.work_list && !list.archived_at)).length || 0}</strong><span>Portfolio tasks</span></div>
    </div>
    {[spaces, folders, lists, groups, tasks].some(result => result.isError) && <div role="alert" className="hierarchy-load-error">Some workspace data could not be loaded. <button type="button" onClick={() => void refresh()}>Retry</button></div>}
    {spaces.isLoading && <p role="status">Loading subspaces…</p>}
    <div className="hierarchy-browse-toolbar"><div><h2>Explore your subspaces</h2><span>Open a portfolio to plan and track its tasks.</span></div><label className="hierarchy-search"><Search size={16}/><input aria-label="Search hierarchy" placeholder="Find a subspace, portfolio, or task" value={search} onChange={event => setSearch(event.target.value)}/></label><label className="hierarchy-show-archived"><input type="checkbox" checked={showArchived} onChange={event => setShowArchived(event.target.checked)}/> Show archived</label></div>
    {searchTerm && <div className="hierarchy-search-summary" role="status">{visibleSpaces?.length || 0} matching subspaces <button type="button" onClick={() => setSearch('')}>Clear search</button></div>}
    {searchTerm && !spaces.isLoading && !visibleSpaces?.length && <div className="home-empty"><Search size={28}/><b>No matching subspaces</b><p>Try a different subspace, portfolio, or task name.</p></div>}
    {form({ kind: 'space' })}
    {visibleSpaces?.map(space => <section className="home-panel hierarchy-space" key={space.id}>
      <div className={`hierarchy-node-title ${dropTarget === `spaces:${space.id}` ? 'hierarchy-drop-target' : ''}`} {...dropControls('spaces', space.id, spaces.data || [])}><h2><button type="button" className="hierarchy-space-toggle" disabled={!!search.trim()} aria-label={(collapsedSpaces.includes(space.id) && !search.trim() ? 'Expand ' : 'Collapse ') + space.name} aria-expanded={!collapsedSpaces.includes(space.id) || !!search.trim()} onClick={() => toggleSpace(space.id)}><span className="hierarchy-space-icon"><Layers3 size={20}/></span><span><small className="hierarchy-kind">Subspace</small><span>{space.name}</span></span><ChevronDown size={17}/></button> {space.visibility === 'PRIVATE' && <small>🔒 Private</small>}</h2><div className="hierarchy-node-controls">{moveControls('spaces', space, spaces.data || [], space.can_edit)}{space.can_manage !== false && <button onClick={() => setAccessEditor({ kind: 'spaces', id: space.id })}>Access</button>}{!space.archived_at && space.can_edit !== false && <>{workspaceRole !== 'MEMBER' && <button onClick={() => setStatusEditor({ kind: 'spaces', id: space.id })}>Statuses</button>}<button onClick={() => start({ kind: 'folder', space: space.id, parent: null })}>+ Subspace</button><button onClick={() => start({ kind: 'list', space: space.id, folder: null })}>+ Portfolio</button></>}{space.can_edit !== false && archiveButton('spaces', space.id, space.archived_at)}</div></div>
      {accessEditor?.kind === 'spaces' && accessEditor.id === space.id && <SpaceAccessEditor space={space} workspaceId={workspaceId} onClose={() => setAccessEditor(null)}/>}
      {statusEditor?.kind === 'spaces' && statusEditor.id === space.id && <StatusEditor kind="spaces" id={space.id} name={space.name} onClose={() => setStatusEditor(null)}/>}
      {form({ kind: 'folder', space: space.id, parent: null })}{form({ kind: 'list', space: space.id, folder: null })}
      {(!collapsedSpaces.includes(space.id) || !!search.trim()) && <div className="hierarchy-space-content">
      {folders.data?.filter(folder => folder.space === space.id && !folder.parent).map(renderFolder)}
      {lists.data?.filter(list => list.space === space.id && !list.folder).map(renderList)}
      {!folders.data?.some(folder => folder.space === space.id) && !lists.data?.some(list => list.space === space.id) && <div className="hierarchy-space-empty"><BriefcaseBusiness size={25}/><div><b>Make room for your next project</b><p>Add a portfolio to organize tasks, or a subspace to group related work.</p></div></div>}
      </div>}
    </section>)}
    {!spaces.isLoading && !spaces.data?.length && <div className="home-empty"><b>No subspaces yet</b><p>Create a subspace, then add portfolios to organize its tasks.</p></div>}
  </div>
}
