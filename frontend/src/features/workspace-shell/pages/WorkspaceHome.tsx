import { canOpenFeature, canShowNavigation, featureAllowed } from '../../workspaces/featureAccess'
import { workdayPreview } from '../workdaySchedule'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { Activity, AtSign, BarChart3, Bell, Bookmark, CalendarDays, Check, ChevronDown, Clock3, Columns3, ChevronLeft, CircleHelp, Download, FileText, Home, Inbox, Layers3, Link2, List, LogOut, Maximize2, Menu, MessageSquare, Pencil, Plus, Search, Send, Settings, SlidersHorizontal, Smile, Sparkles, Table2, Trash2, Users, Video } from 'lucide-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { requestWorkdayInstall } from '../../../app/installWorkday'
import { WorkdayInstallHelp } from './WorkdayInstallHelp'
import { toast } from 'sonner'
import { markTaskAlertSeen, showTaskAlert, taskAlertKey, useTaskInboxAlerts } from '../../home/taskInboxAlerts'
import TaskPushControl from '../../home/TaskPushControl'
import InboxPage, { inboxTaskPath } from '../../home/InboxPage'
import type { InboxItem } from '../../home/homeService'
import { getApiError, http } from '../../../core/api/http'
import { useAuth } from '../../auth/context/AuthContext'
import { homeApi, type OverviewTaskPage, type Task, type TaskCreatePayload, type TaskStatus } from '../../home/homeService'
import { TaskStatusPicker } from './TaskStatusPicker'
import { TaskStatusManager } from './TaskStatusManager'
import { TaskGroupedList } from './TaskGroupedList'
import { reportingManagerIds, taskAssignees } from './taskAssignees'
import TaskWatcherPicker, { type TaskWatcherMode, type TaskWatcherOptions } from './TaskWatcherPicker'
import { TaskAttachmentPicker } from './TaskAttachments'
import { TaskCreateDialog } from './TaskCreateDialog'
import { workspaceApi, type Workspace, type WorkspaceSavedTaskView } from '../../workspaces/workspaceService'
import { workspaceDateKey } from '../../workspaces/teamDateUtils'
import { AcceptWorkspaceInvitationPage, WorkspaceMembersPage } from '../../workspaces/WorkspaceMembersPage'
import SpacesPage from '../../hierarchy/SpacesPage'
import { WorkspaceWorkNav } from '../../hierarchy/WorkspaceWorkNav'
import { workHubHref } from '../../hierarchy/workspaceWorkLinks'
import OverviewDashboard from './OverviewDashboard'
import { assignmentRow, updateAssignedTaskStatus, updatePersonalAssignment, usePersonalAssignments, useProjectOverviewLinks, type PersonalAssignment } from './PersonalAssignments'
import OverviewTaskViews from './OverviewTaskViews'
import './MyTasksOverview.css'
import ReportingDashboard from './ReportingDashboard'
import MyTasksDashboard from './MyTasksDashboard'
import { PostBodyEditor } from './PostBodyEditor'
import ProjectPlannerPage from '../../project-planning/ProjectPlannerPage'
import { projectApi } from '../../project-planning/projectService'
import PlannerPage from '../../planner/PlannerPage'
import TaskDetailsWorkspace from './TaskDetailsWorkspace'
import { hierarchyApi, type WorkList } from '../../hierarchy/hierarchyService'
import SettingsPage from '../SettingsPage'
import TeamsPage from '../../workspaces/TeamsPage'
import DeliveryInsights from '../../workspaces/DeliveryInsights'
import MeetingMomPage from './MeetingMomPage'
import ConnectorsPage from './ConnectorsPage'
import DocsPage from './DocsPage'
import ApiDocsPage from './ApiDocsPage'
import FloatingChat from '../../chat/FloatingChat'
import ChatWorkspacePage from '../../chat/ChatWorkspacePage'
import '../../../styles/premium.css'
import './TaskPriorityPalette.css'
import './PostsPage.css'
import './TaskModuleReview.css'
import './WorkspaceNavigation.css'
import WorkspaceTopbar from './WorkspaceTopbar'
import type {SearchHit} from './WorkspaceSearch'
import CreateWorkspaceDialog from './CreateWorkspaceDialog'
import WorkspaceProfilePage from './WorkspaceProfilePage'
import { DeveloperTaskDetails, DeveloperTasks } from './DeveloperTasks'
import { palettes, usePersonalPreferences } from '../personalPreferences'

const pages = [{key:'overview',label:'Overview',icon:Home},{key:'dashboard',label:'Dashboard & reporting',icon:BarChart3},{key:'inbox',label:'Inbox',icon:Inbox},{key:'replies',label:'Replies',icon:MessageSquare},{key:'assigned-comments',label:'Assigned Comments',icon:Users},{key:'posts',label:'Posts',icon:Activity},{key:'meetings',label:'Meetings',icon:CalendarDays},{key:'my-tasks',label:'My Tasks',icon:Check},{key:'spaces',label:'Spaces',icon:Layers3},{key:'teams',label:'Teams',icon:Users},{key:'members',label:'People',icon:Users}]
const primarySections = [{key:'spaces',label:'Spaces',icon:Layers3},{key:'chat',label:'Chat',icon:MessageSquare},{key:'planner',label:'Planner',icon:CalendarDays},{key:'ai',label:'AI',icon:Sparkles},{key:'teams',label:'Teams',icon:Users},{key:'connectors',label:'Connectors',icon:Link2},{key:'docs',label:'Docs',icon:FileText},{key:'more',label:'More',icon:Plus}] as const
type PrimarySection = 'home'|'spaces'|'chat'|'planner'|'ai'|'teams'|'connectors'|'docs'|'more'
const workspaceDrawerQuery = '(max-width: 1024px)'
const mobileRailQuery = '(max-width: 640px)'
const pageSection = (page:string):PrimarySection => (page==='settings'||page==='profile'||page==='api-docs')?'more':page==='spaces'?'spaces':page==='chat'?'chat':page==='docs'?'docs':page==='teams'||page==='members'||page==='delivery-insights'?'teams':page==='connectors'?'connectors':page==='projects'||page==='planner'||page==='my-tasks'||page==='meetings'?'planner':'home'

export default function WorkspaceHome() {
  const {user,logout}=useAuth(), navigate=useNavigate(), location=useLocation(), qc=useQueryClient()
  const workspaces=useQuery({queryKey:['workspaces'],queryFn:workspaceApi.list})
  const [activeWorkspaceId,setActiveWorkspaceId]=useState(localStorage.getItem('active-workspace-id')||'')
  const activeWorkspace=workspaces.data?.find(workspace=>workspace.id===activeWorkspaceId)
  const workdayMinutes=useMemo(()=>{const toMinutes=(value?:string)=>{const [hours=9,minutes=0]=String(value||'').split(':').map(Number);return hours*60+minutes};return Math.max(1,toMinutes(activeWorkspace?.workday_end||'17:00')-toMinutes(activeWorkspace?.workday_start||'09:00'))},[activeWorkspace?.workday_start,activeWorkspace?.workday_end])
  useEffect(()=>{if(workspaces.isSuccess&&workspaces.data?.length&&!activeWorkspace){const selected=workspaces.data[0].id;localStorage.setItem('active-workspace-id',selected);setActiveWorkspaceId(selected)}},[workspaces.isSuccess,workspaces.data,activeWorkspace])
  useEffect(()=>{setTaskTeamId('');setTaskAssigneeIds([]);setTaskReviewerIds([]);setTaskReviewPolicy('NONE');setAssignToMe(true)},[activeWorkspaceId])
  const {preferences,update:updatePreferences,darkMode}=usePersonalPreferences(user?.id)
  const collapsed=preferences.sidebarCollapsed
  const [mobileNavOpen,setMobileNavOpen]=useState(false)
  const [railSection,setRailSection]=useState<{section:PrimarySection;locationKey:string}|null>(null)
  const railSwipe=useRef<{pointer:number;x:number;y:number;moved:boolean}|null>(null)
  const suppressRailClick=useRef(false)
  function previewRail(section:PrimarySection) {
    if(railSection?.locationKey!==location.key || railSection.section!==section) {
      setRailSection({section,locationKey:location.key})
      setMoreMenuOpen(false)
    }
  }

  useEffect(()=>{
    if(!mobileNavOpen)return
    const closeOnEscape=(event:KeyboardEvent)=>{if(event.key==='Escape'){setMobileNavOpen(false);if(document.getElementById('workspace-side-navigation')?.contains(document.activeElement))document.querySelector<HTMLElement>('.mobile-nav-toggle')?.focus()}}
    const drawerMedia=window.matchMedia?.(workspaceDrawerQuery)
    const closeOnDesktop=(event:MediaQueryListEvent)=>{if(!event.matches)setMobileNavOpen(false)}
    window.addEventListener('keydown',closeOnEscape)
    drawerMedia?.addEventListener?.('change',closeOnDesktop)
    return ()=>{window.removeEventListener('keydown',closeOnEscape);drawerMedia?.removeEventListener?.('change',closeOnDesktop)}
  },[mobileNavOpen])
  const [moreMenuOpen,setMoreMenuOpen]=useState(false)
  const installHelp = useRef<HTMLDialogElement>(null)
  const openWorkdayInstall = async () => {
    const result = await requestWorkdayInstall()
    if (result === 'installed') toast('Workday is already installed.')
    if (result === 'instructions' && installHelp.current && !installHelp.current.open) {
      installHelp.current.showModal()
    }
  }
  const [taskCheckpoints, setTaskCheckpoints] = useState<{ id: number; title: string }[]>([])
  const nextCheckpointId = useRef(0)
  const focusCheckpoint = useRef<number | null>(null)
  const checkpointTitles = taskCheckpoints.map(item => item.title.trim()).filter(Boolean)
  const addTaskCheckpoint = (index = taskCheckpoints.length) => {
    if (taskCheckpoints.length >= 100) return
    const id = ++nextCheckpointId.current
    focusCheckpoint.current = id
    setTaskCheckpoints(items => [...items.slice(0, index), { id, title: '' }, ...items.slice(index)])
  }
  const [query,setQuery]=useState(''),[title,setTitle]=useState(''),[body,setBody]=useState(''),[taskDescription,setTaskDescription]=useState(''),[taskPriority,setTaskPriority]=useState<Task['priority']>('NORMAL'),[taskCreateStatus,setTaskCreateStatus]=useState('TODO'),[taskDue,setTaskDue]=useState(''),[taskType,setTaskType]=useState<NonNullable<Task['task_type']>>('TASK'),[taskEstimate,setTaskEstimate]=useState<string|null>(null),[taskTags,setTaskTags]=useState(''),[taskChecklist,setTaskChecklist]=useState(''),[taskDependencies,setTaskDependencies]=useState<string[]>([]),[assignToMe,setAssignToMe]=useState(true),[taskTeamId,setTaskTeamId]=useState(''),[taskAssigneeIds,setTaskAssigneeIds]=useState<string[]>([]),[taskReviewerIds,setTaskReviewerIds]=useState<string[]>([]),[taskReviewPolicy,setTaskReviewPolicy]=useState<NonNullable<Task['review_policy']>>('NONE')
  const [taskView,setTaskView]=useState<NonNullable<WorkspaceSavedTaskView['configuration']['view']>>(()=>new URLSearchParams(location.search).get('layout')==='list'?'LIST':'BOARD'),[commentRead,setCommentRead]=useState(false),[inboxFilter,setInboxFilter]=useState('ALL')
  const [taskCreatorOpen,setTaskCreatorOpen]=useState(false)
  const [taskWatcherOverrides,setTaskWatcherOverrides]=useState<Record<string,TaskWatcherMode>>({})
  const [taskCreatePortfolio,setTaskCreatePortfolio]=useState<WorkList|null>(null)
  const [subtaskParent,setSubtaskParent]=useState<Task|null>(null)
  const creationAssigneePicker = useRef<HTMLDetailsElement>(null)
  const dismissCreationAssignees = (restoreFocus = false) => {
    const picker = creationAssigneePicker.current
    if (!picker?.open) return
    picker.open = false
    if (restoreFocus) picker.querySelector('summary')?.focus({preventScroll:true})
  }
  useEffect(() => {
    if (!taskCreatorOpen) return
    const dismissOutside = (event: PointerEvent) => {
      const picker = creationAssigneePicker.current
      if (picker?.open && !event.composedPath().includes(picker)) picker.open = false
    }
    document.addEventListener('pointerdown', dismissOutside, true)
    return () => document.removeEventListener('pointerdown', dismissOutside, true)
  }, [taskCreatorOpen])
  const [taskCreateWorkspaceId,setTaskCreateWorkspaceId]=useState('')
  const [taskProjectId,setTaskProjectId]=useState('')
  const [taskProjectListId,setTaskProjectListId]=useState('')
  const [taskAttachments,setTaskAttachments]=useState<File[]>([])
  const [scheduleFromStart,setScheduleFromStart]=useState(false)
  const [plannedStart,setPlannedStart]=useState('')
  const [businessDays,setBusinessDays]=useState('')
  const draftWorkspaceId=taskCreateWorkspaceId||activeWorkspaceId
  const alternateTaskWorkspace=Boolean(draftWorkspaceId&&draftWorkspaceId!==activeWorkspaceId)
  const draftWorkspace=workspaces.data?.find(workspace=>workspace.id===draftWorkspaceId)
  const creationToday=workspaceDateKey(new Date().toISOString(),draftWorkspace?.time_zone)
  const workdayPlan=workdayPreview(plannedStart,Number(businessDays),draftWorkspace)
  const estimateDays=taskDue && creationToday && taskDue>=creationToday
    ? Math.round((Date.parse(taskDue)-Date.parse(creationToday))/86400000)+1 : 0
  const calculatedEstimate=estimateDays ? String(estimateDays*8) : ''
  const parentDue=workspaceDateKey(subtaskParent?.due_at,draftWorkspace?.time_zone)
  const autoEstimateForDraft=subtaskParent&&taskDue===parentDue?'':calculatedEstimate
  const estimateHours=taskEstimate??autoEstimateForDraft
  const estimateToSave=estimateHours||autoEstimateForDraft
  const [taskTitle,setTaskTitle]=useState('')
  const [taskCreateError,setTaskCreateError]=useState('')
  const [taskAccountableId,setTaskAccountableId]=useState('')
  const [taskStatusFilter,setTaskStatusFilter]=useState('ALL'),[taskPriorityFilter,setTaskPriorityFilter]=useState('ALL'),[taskSort,setTaskSort]=useState<'UPDATED'|'DUE'|'PRIORITY'|'TITLE'>('UPDATED'),[showClosedTasks,setShowClosedTasks]=useState(true)
  const [postChannel,setPostChannel]=useState(''),[postType,setPostType]=useState('ANNOUNCEMENT'),[postFilterChannel,setPostFilterChannel]=useState('ALL'),[postFilterType,setPostFilterType]=useState('ALL'),[postSort,setPostSort]=useState<'NEWEST'|'OLDEST'>('NEWEST'),[postMentionIds,setPostMentionIds]=useState<string[]>([]),[postMentionAll,setPostMentionAll]=useState(false),[postComposerExpanded,setPostComposerExpanded]=useState(false),[postEmojiOpen,setPostEmojiOpen]=useState(false)
  const postComposerRef=useRef<HTMLFormElement|null>(null),postChannelRef=useRef<HTMLSelectElement|null>(null),postTitleRef=useRef<HTMLInputElement|null>(null)
  const [workspaceOpen,setWorkspaceOpen]=useState(false),[workspaceName,setWorkspaceName]=useState('')
  const [dialog,setDialog]=useState<{kind:'task'|'subtask'|'post'|'meeting'|'comment';id?:string;taskId?:string;parentId?:string;title:string;text:string;task?:Task;assignOnOpen?:boolean;initialBlockerId?:string}|null>(null)
  const routePage=location.pathname.split('/').filter(Boolean)[1]||'overview'
  const connectorOverlay=routePage==='connectors'
  const backgroundPath=(location.state as {backgroundLocation?:{pathname?:string}}|null)?.backgroundLocation?.pathname
  const page=connectorOverlay&&backgroundPath?(backgroundPath.split('/').filter(Boolean)[1]||'overview'):connectorOverlay?'overview':routePage
  const sidebarSection=railSection?.locationKey===location.key?railSection.section:connectorOverlay?'connectors':pageSection(page)
  const workspaceReady=!!activeWorkspace
  const canUseApiDocs=Boolean(activeWorkspace&&!activeWorkspace.access_scope&&['OWNER','ADMIN'].includes(activeWorkspace.role))
  const teamOnly=activeWorkspace?.work_role==='DEVELOPER'
  const scopedWorkspace=Boolean(activeWorkspace?.access_scope)
  const canViewDelivery=Boolean(activeWorkspace && !scopedWorkspace && (activeWorkspace.effective_permissions?.view_delivery_insights ?? (activeWorkspace.role==='OWNER')))
  const scopedPageAllowed=routePage==='spaces'||routePage==='profile'
  useEffect(()=>{
    const target=routePage==='projects'?new URLSearchParams(location.search).get('workspace'):null
    if(target&&target!==activeWorkspaceId&&workspaces.data?.some(workspace=>workspace.id===target))return
    if(scopedWorkspace&&!scopedPageAllowed)navigate('/workspace/spaces',{replace:true})
  },[scopedWorkspace,scopedPageAllowed,routePage,location.search,activeWorkspaceId,workspaces.data,navigate])
  const canOpen=(route:string)=>canOpenFeature(activeWorkspace,route)
  const navAllowed=(route:string)=>canShowNavigation(activeWorkspace,route)
  const mayCreate=featureAllowed(activeWorkspace,'use_tasks')&&featureAllowed(activeWorkspace,'create_tasks')
  const inboxAvailable=!scopedWorkspace&&canOpen('inbox')
  const featurePageAllowed=canOpen(routePage)
  const canConfigurePerformance=Boolean(activeWorkspace&&!scopedWorkspace&&!teamOnly&&
    (activeWorkspace.effective_permissions?.manage_roles??(['OWNER','ADMIN'].includes(activeWorkspace.role))))
  const showPerformanceLink=navAllowed('delivery-insights')||
    (canConfigurePerformance&&!canViewDelivery&&featureAllowed(activeWorkspace,'show_performance'))
  const teamViewAllowed=['overview','my-tasks','teams','profile','settings','delivery-insights','inbox'].includes(page)&&!connectorOverlay
  const assignments=usePersonalAssignments(activeWorkspaceId,user?.id||'',Boolean(activeWorkspace&&user?.id&&(page==='overview'||page==='my-tasks')&&(activeWorkspace.role==='OWNER'||activeWorkspace.role==='ADMIN')))
  const projectLinks=useProjectOverviewLinks(activeWorkspaceId,user?.id||'',Boolean(activeWorkspace&&user?.id&&!teamOnly&&!scopedWorkspace&&page==='overview'&&canOpen('projects')))
  const sharedTasks=useMemo(()=>{
    const rows=new Map((projectLinks.data||[]).map(task=>[task.id,task]))
    for(const task of assignments.data||[])rows.set(task.id,{project_name:rows.get(task.id)?.project_name,...task})
    return [...rows.values()].map(task=>assignmentRow(task,activeWorkspaceId))
  },[assignments.data,projectLinks.data,activeWorkspaceId])
  const overviewTasks=useQuery({queryKey:['home-overview-all-tasks',user?.id,activeWorkspaceId],queryFn:()=>homeApi.overviewAllTasks({workspace:activeWorkspaceId,limit:200}),enabled:workspaceReady&&!teamOnly&&!scopedWorkspace&&page==='overview'&&Boolean(user?.id),refetchInterval:20000})
  const overviewPageRequest=useRef(false)
  const [overviewPaging,setOverviewPaging]=useState(false)
  const loadMoreOverviewTasks=async(current:OverviewTaskPage)=>{
    const offset=current.next_offset
    if(offset===null||overviewPageRequest.current)return
    const key=['home-overview-all-tasks',user?.id,activeWorkspaceId]
    overviewPageRequest.current=true
    setOverviewPaging(true)
    try{
      const next=await homeApi.overviewAllTasks({workspace:activeWorkspaceId,limit:current.limit,offset})
      qc.setQueryData<OverviewTaskPage>(key,previous=>{
        if(!previous||previous.next_offset!==offset)return previous
        const unique=new Map([...previous.results,...next.results].map(task=>[task.id,task]))
        return {...next,results:[...unique.values()]}
      })
    }catch{toast.error('More tasks could not be loaded.')}
    finally{overviewPageRequest.current=false;setOverviewPaging(false)}
  }
  const allTasksView=page==='my-tasks'
  const dashboardTasks=page==='my-tasks'&&!allTasksView
  const [candidateWorkspace,setCandidateWorkspace]=useState('')
  const tasks=useQuery({queryKey:['home-tasks',activeWorkspaceId],queryFn:homeApi.tasks,enabled:workspaceReady&&(taskCreatorOpen||page==='my-tasks'||page==='dashboard'||(dialog?.kind==='task'&&candidateWorkspace===activeWorkspaceId))})
  const linkedTaskId=new URLSearchParams(location.search).get('task')
  const linkedBlockerId=new URLSearchParams(location.search).get('blocker')
  const linkedWorkspaceId=new URLSearchParams(location.search).get('workspace')
  const isSearchTask=new URLSearchParams(location.search).get('fromSearch')==='1'
  const linkedPortfolioWorkspace=(page==='spaces'||page==='projects')&&linkedWorkspaceId?linkedWorkspaceId:null
  const showSearchTask=Boolean(isSearchTask&&linkedTaskId&&workspaceReady&&linkedWorkspaceId===activeWorkspaceId)
  const searchTask=useQuery({
    queryKey:['global-search-task-detail',user?.id,activeWorkspaceId,linkedTaskId,location.key],
    queryFn:()=>homeApi.taskForWorkspace(linkedTaskId!,activeWorkspaceId),
    enabled:showSearchTask,retry:false,
  })
  useEffect(()=>{
    if(!showSearchTask)return
    if(searchTask.data){
      const task=searchTask.data
      setDialog({kind:'task',id:task.id,title:task.title,text:'',task})
    }else if(searchTask.isError){
      toast.error('This task is no longer available.')
      const params=new URLSearchParams(location.search)
      for(const field of ['task','workspace','fromSearch'])params.delete(field)
      navigate({pathname:location.pathname,search:params.toString()},{replace:true})
    }
  },[showSearchTask,searchTask.data,searchTask.isError,location.key,location.search,location.pathname,navigate])
  const myViewTasks=useMemo(()=>[...(tasks.data||[]),...sharedTasks],[tasks.data,sharedTasks])
  useEffect(()=>{if(isSearchTask||page!=='my-tasks'||!linkedTaskId||!tasks.data||linkedWorkspaceId&&linkedWorkspaceId!==activeWorkspaceId)return;const find=(items:Task[]):Task|undefined=>{for(const item of items){if(item.id===linkedTaskId)return item;const child=find(item.subtasks||[]);if(child)return child}return undefined};const task=find(tasks.data);if(task)setDialog({kind:'task',id:task.id,title:task.title,text:'',task})},[location.key,page,linkedTaskId,linkedWorkspaceId,activeWorkspaceId,tasks.data,isSearchTask])
  const dashboardMeetings=useQuery({queryKey:['home-meetings',activeWorkspaceId],queryFn:homeApi.meetings,enabled:workspaceReady&&(page==='meetings'||dashboardTasks)})
  const dashboardSpaces=useQuery({queryKey:['hierarchy-spaces',activeWorkspaceId],queryFn:()=>hierarchyApi.spaces(),enabled:workspaceReady&&(dashboardTasks||page==='settings')})
  const dashboardLists=useQuery({queryKey:['hierarchy-lists',activeWorkspaceId],queryFn:()=>hierarchyApi.lists(),enabled:workspaceReady&&(dashboardTasks||page==='settings')})
  const workspaceMembers=useQuery({queryKey:['workspace-members',activeWorkspaceId],queryFn:()=>workspaceApi.members(activeWorkspaceId),enabled:workspaceReady&&(taskCreatorOpen||dialog?.kind==='task'||page==='my-tasks'||page==='overview'||page==='dashboard'||page==='posts'||page==='settings')})
  const priorityColors={URGENT:activeWorkspace?.priority_colors?.URGENT||'#df4357',HIGH:activeWorkspace?.priority_colors?.HIGH||'#ed9b36',NORMAL:activeWorkspace?.priority_colors?.NORMAL||'#5f79df',LOW:activeWorkspace?.priority_colors?.LOW||'#8992a3'}
  const accent=palettes[preferences.accent]
  const priorityColorStyle={'--personal-accent':accent.base,'--personal-accent-strong':accent.strong,'--personal-accent-soft':accent.soft,'--personal-accent-ink':accent.ink,'--priority-urgent':priorityColors.URGENT,'--priority-high':priorityColors.HIGH,'--priority-normal':priorityColors.NORMAL,'--priority-low':priorityColors.LOW} as CSSProperties
  const workspaceTeams=useQuery({queryKey:['workspace-teams',activeWorkspaceId],queryFn:()=>workspaceApi.teams(activeWorkspaceId),enabled:workspaceReady&&(taskCreatorOpen||dialog?.kind==='task'||page==='my-tasks'||page==='settings')})
  const creationTeamMembers=useQuery({queryKey:['workspace-team-members',draftWorkspaceId,taskTeamId],queryFn:()=>workspaceApi.teamMembers(draftWorkspaceId,taskTeamId),enabled:workspaceReady&&taskCreatorOpen&&Boolean(taskTeamId)})
  const statuses=useQuery({queryKey:['home-task-statuses',activeWorkspaceId],queryFn:homeApi.statuses,enabled:workspaceReady&&(taskCreatorOpen||page==='my-tasks'||page==='settings'||dialog?.kind==='task')})
  const writableTaskWorkspaces=(workspaces.data||[]).filter(workspace=>!workspace.access_scope&&featureAllowed(workspace,'use_tasks')&&featureAllowed(workspace,'create_tasks'))
  const projectWorkspaceId=activeWorkspaceId
  const crossWorkspaceProject=Boolean(taskProjectId&&draftWorkspaceId!==projectWorkspaceId)
  const mayChooseProject=Boolean(activeWorkspace&&featureAllowed(activeWorkspace,'use_projects')&&!taskCreatePortfolio&&!subtaskParent)
  const taskProjects=useQuery({queryKey:['task-destination-projects',projectWorkspaceId],queryFn:()=>projectApi.taskDestinations(projectWorkspaceId),enabled:taskCreatorOpen&&mayChooseProject})
  const taskProject=(taskProjects.data||[]).find(project=>project.id===taskProjectId)
  const taskProjectOptions=useQuery({queryKey:['project-planning',projectWorkspaceId,taskProjectId,'options'],queryFn:()=>projectApi.options(projectWorkspaceId,taskProjectId),enabled:taskCreatorOpen&&Boolean(taskProject)&&!crossWorkspaceProject})
  const writableProjectLists=(taskProjectOptions.data?.lists||[]).filter(list=>list.can_create_task)
  const taskProjectList=crossWorkspaceProject?undefined:writableProjectLists.find(list=>list.id===taskProjectListId)||(writableProjectLists.length===1?writableProjectLists[0]:undefined)
  const canConfigureTaskWatchers=(!taskProjectId||crossWorkspaceProject)&&(draftWorkspace?.role==='OWNER'||draftWorkspace?.role==='ADMIN')
  const watcherPortfolioId=subtaskParent?.work_list||taskCreatePortfolio?.id||undefined
  const watcherOptions=useQuery({queryKey:['task-watcher-options',draftWorkspaceId,watcherPortfolioId,subtaskParent?.id],queryFn:async()=>
    (await http.get<TaskWatcherOptions>('/workspaces/'+draftWorkspaceId+'/watchers/task-options/',{params:subtaskParent?{parent:subtaskParent.id}:watcherPortfolioId?{portfolio:watcherPortfolioId}:undefined,headers:{'X-Workspace-ID':draftWorkspaceId}})).data,
    enabled:taskCreatorOpen&&canConfigureTaskWatchers,staleTime:0})
  const portfolioStatuses=useQuery({queryKey:['hierarchy-statuses',draftWorkspaceId,'lists',taskCreatePortfolio?.id],queryFn:()=>alternateTaskWorkspace?hierarchyApi.statuses('lists',taskCreatePortfolio!.id,draftWorkspaceId):hierarchyApi.statuses('lists',taskCreatePortfolio!.id),enabled:taskCreatorOpen&&Boolean(taskCreatePortfolio)})
  const alternateCreationMembers=useQuery({queryKey:['workspace-members',draftWorkspaceId],queryFn:()=>workspaceApi.members(draftWorkspaceId),enabled:taskCreatorOpen&&alternateTaskWorkspace})
  const alternateCreationTeams=useQuery({queryKey:['workspace-teams',draftWorkspaceId],queryFn:()=>workspaceApi.teams(draftWorkspaceId),enabled:taskCreatorOpen&&alternateTaskWorkspace})
  const alternateCreationStatuses=useQuery({queryKey:['home-task-statuses',draftWorkspaceId],queryFn:()=>homeApi.statusesForWorkspace(draftWorkspaceId),enabled:taskCreatorOpen&&alternateTaskWorkspace})
  const alternateCreationTasks=useQuery({queryKey:['home-tasks',draftWorkspaceId],queryFn:()=>homeApi.tasksForWorkspace(draftWorkspaceId),enabled:taskCreatorOpen&&alternateTaskWorkspace})
  const draftMembers=alternateTaskWorkspace?alternateCreationMembers:workspaceMembers
  const draftTeams=alternateTaskWorkspace?alternateCreationTeams:workspaceTeams
  const inboxTab=page==='inbox'?new URLSearchParams(location.search).get('state')||'PRIMARY':'PRIMARY'
  const primaryInbox=useQuery({queryKey:['home-inbox',activeWorkspaceId,'PRIMARY'],queryFn:()=>homeApi.inbox('PRIMARY',activeWorkspaceId),enabled:workspaceReady&&inboxAvailable,refetchInterval:8_000,refetchOnWindowFocus:true})
  const otherInbox=useQuery({queryKey:['home-inbox',activeWorkspaceId,inboxTab],queryFn:()=>homeApi.inbox(inboxTab,activeWorkspaceId),enabled:workspaceReady&&inboxAvailable&&page==='inbox'&&inboxTab!=='PRIMARY'})
  const inbox=inboxTab==='PRIMARY'?primaryInbox:otherInbox
  const canOpenInboxTask = page==='inbox' && workspaceReady && !scopedWorkspace && canOpen('my-tasks') && Boolean(linkedTaskId)
    && (!linkedWorkspaceId || linkedWorkspaceId===activeWorkspaceId)
  const inboxTask = useQuery({
    queryKey:['inbox-task-detail',activeWorkspaceId,linkedTaskId,location.key],
    queryFn:()=>homeApi.taskForWorkspace(linkedTaskId!,activeWorkspaceId),
    enabled:canOpenInboxTask, retry:false, staleTime:Infinity,
  })
  const inboxReadAttempt=useRef('')
  useEffect(()=>{
    if(!canOpenInboxTask||!inboxTask.data)return
    const task=inboxTask.data
    setDialog({kind:'task',id:task.id,title:task.title,text:'',task,initialBlockerId:linkedBlockerId||undefined})
  },[canOpenInboxTask,inboxTask.data,location.key,linkedBlockerId])
  useEffect(()=>{
    if(!canOpenInboxTask||!inboxTask.data)return
    const match=inbox.data?.find(item=>item.task_id===linkedTaskId&&(item.blocker_id||null)===linkedBlockerId&&!item.is_read)
    if(!match||inboxReadAttempt.current===location.key||localStorage.getItem('active-workspace-id')!==activeWorkspaceId)return
    inboxReadAttempt.current=location.key
    void homeApi.setInboxRead(match.id,true).then(()=>qc.invalidateQueries({queryKey:['home-inbox',activeWorkspaceId]})).catch(()=>{})
  },[canOpenInboxTask,inboxTask.data,inbox.data,linkedTaskId,linkedBlockerId,location.key,activeWorkspaceId,qc])
  function openInboxTask(item: InboxItem, sourceWorkspace: string) {
    if(item.task_id)navigate(inboxTaskPath(item.task_id,item.workspace_id||sourceWorkspace,item.state,item.blocker_id))
  }
  const inboxAlertKey = user?.id && activeWorkspaceId ? taskAlertKey(user.id, activeWorkspaceId) : ''
  useTaskInboxAlerts(inboxAvailable?primaryInbox.data:undefined,inboxAlertKey,item=>void openInboxTask(item,activeWorkspaceId))
  useEffect(()=>{
    if(!workspaceReady||!inboxAvailable)return
    const handleTaskPush=()=>void qc.invalidateQueries({queryKey:['home-inbox',activeWorkspaceId,'PRIMARY']})
    window.addEventListener('workday:task-push',handleTaskPush)
    return ()=>window.removeEventListener('workday:task-push',handleTaskPush)
  },[workspaceReady,inboxAvailable,activeWorkspaceId,qc])
  const posts=useQuery({queryKey:['home-posts',activeWorkspaceId],queryFn:homeApi.posts,enabled:workspaceReady&&page==='posts'})
  const meetings=dashboardMeetings
  const comments=useQuery({queryKey:['home-comments',activeWorkspaceId,page,commentRead],queryFn:()=>homeApi.comments(page==='replies'?'replies':'assigned',commentRead),enabled:workspaceReady&&(page==='replies'||page==='assigned-comments')})
  const refresh=()=>Promise.all(['personal-assignments','planner','home-overview','home-overview-all-tasks','overview-task-view-range','home-tasks','home-task-activity','docs-library','hierarchy-tasks','home-inbox','home-posts','home-meetings'].map(key=>qc.invalidateQueries({queryKey:[key]})))
  const createTask=useMutation({mutationFn:()=>{const assignee_ids=[...new Set([...taskAssigneeIds,...(assignToMe&&user?.id?[user.id]:[])])],base=assignee_ids.length?Math.floor(100/assignee_ids.length):0,remainder=assignee_ids.length?100%assignee_ids.length:0;const payload:TaskCreatePayload={title:taskTitle.trim(),description:taskDescription,...(Object.keys(taskWatcherOverrides).length?{watcher_overrides:taskWatcherOverrides}:{}),...(checkpointTitles.length?{checkpoint_titles:checkpointTitles}:{}),...((taskProjectList||taskCreatePortfolio) ? {work_list:(taskProjectList||taskCreatePortfolio)!.id,...(portfolioStatus ? {status:portfolioStatus} : {})} : {status:taskCreateStatus}),priority:taskPriority,task_type:taskType,...(scheduleFromStart?{scheduled_work_days:Number(businessDays),planned_start_date:plannedStart}:{time_estimate_minutes:estimateToSave?Math.round(Number(estimateToSave)*60):null}),tags:taskTags.split(',').map(tag=>tag.trim()).filter(Boolean),checklist:taskChecklist.split('\n').map(text=>text.trim()).filter(Boolean).map(text=>({text,done:false})),dependency_ids:taskDependencies,...(scheduleFromStart?{}:{due_at:taskDue?(taskDue===parentDue?subtaskParent?.due_at||null:new Date(taskDue).toISOString()):null}),parent:subtaskParent?.id||null,team_id:taskTeamId||null,assignee_ids,assignee_allocations:assignee_ids.map((user_id,index)=>({user_id,allocation_percent:base+(index<remainder?1:0)})),reviewer_ids:taskReviewerIds,review_policy:taskReviewPolicy,...(taskAccountableId&&assignee_ids.length?{accountable_person_id:taskAccountableId,accountability_source:"MANUAL"}:{})};if(crossWorkspaceProject)return projectApi.createLinkedTask(projectWorkspaceId,taskProjectId,draftWorkspaceId,payload,taskAttachments);if(taskProjectId)return homeApi.saveProjectTask(taskProjectId,payload,projectWorkspaceId,taskAttachments);if(taskAttachments.length)return subtaskParent?homeApi.addSubtask(subtaskParent.id,payload,draftWorkspaceId,taskAttachments):homeApi.saveTask(payload,draftWorkspaceId,taskAttachments);return subtaskParent?homeApi.addSubtask(subtaskParent.id,payload,draftWorkspaceId):alternateTaskWorkspace?homeApi.saveTask(payload,draftWorkspaceId):homeApi.saveTask(payload)},onSuccess:created=>{
    if(subtaskParent){
      const attachChild=(item:Task):Task=>item.id===subtaskParent.id
        ? {...item,subtasks:[...(item.subtasks||[]).filter(child=>child.id!==created.id),created]}
        : {...item,subtasks:(item.subtasks||[]).map(attachChild)}
      setDialog(current=>current?.kind==='task'&&current.task?{...current,task:attachChild(current.task)}:current)
    }
    setTaskCreatorOpen(false)
    const key=taskAlertKey(user?.id||'', draftWorkspaceId||activeWorkspaceId)
    if(created?.id)markTaskAlertSeen(key,created.id)
    void refresh()
    if(taskProjectId){void qc.invalidateQueries({queryKey:['project-planning',projectWorkspaceId,taskProjectId]});void qc.invalidateQueries({queryKey:['project-overview-links']})}
    if(created?.id)showTaskAlert({taskName:created.title,eventLabel:subtaskParent?'Subtask created':'Task created',
      id:key+':'+created.id,open:()=>{if(taskProjectId&&!crossWorkspaceProject){selectWorkspace(projectWorkspaceId);navigate('/workspace/projects?'+new URLSearchParams({project:taskProjectId,task:created.id}).toString())}else navigate(inboxTaskPath(created.id,draftWorkspaceId||activeWorkspaceId))}})
    else toast.success(subtaskParent?'Subtask created':'Task created')
  },onError:error=>setTaskCreateError(getApiError(error,'Could not add task. Check the details and try again.'))})
  const createPost=useMutation({mutationFn:()=>homeApi.savePost({title:title.trim(),body:body.trim(),channel:postChannel,post_type:postType,scheduled_for:null,mentioned_user_ids:postMentionIds,mention_all:postMentionAll}),onSuccess:()=>{setTitle('');setBody('');setPostMentionIds([]);setPostMentionAll(false);void refresh();toast.success('Post published')},onError:()=>toast.error('Could not publish post. Check that all mentioned people belong to this workspace.')})
  const publishTaskProgress=(saved:Task)=>{
    // Keep the board and popup in sync while background queries reload.
    const replace=(items:Task[]):Task[]=>items.map(item=>{
      if(item.id===saved.id)return {...item,status:saved.status,available_statuses:saved.available_statuses??item.available_statuses,progress_percent:saved.progress_percent??item.progress_percent,progress_breakdown:saved.progress_breakdown??item.progress_breakdown,is_blocked:saved.is_blocked??item.is_blocked,is_waiting_buffer:saved.is_waiting_buffer??item.is_waiting_buffer,completed_at:saved.completed_at}
      return item.subtasks?.length?{...item,subtasks:replace(item.subtasks)}:item
    })
    for(const key of ['home-tasks','hierarchy-tasks','developer-tasks']){
      qc.setQueriesData<Task[]>({queryKey:[key]},items=>Array.isArray(items)?replace(items):items)
    }
    for(const key of ['home-overview-all-tasks','overview-task-view-range']){
      qc.setQueriesData<OverviewTaskPage>({queryKey:[key]},page=>page?{...page,results:replace(page.results)}:page)
    }
  }
  const changeStatus=useMutation({
    mutationFn:(task:Task)=>task.linked_assignment?updatePersonalAssignment(task):homeApi.updateTask(task,task.workspace_id),
    onSuccess:saved=>{
      if(saved.linked_assignment)qc.setQueriesData<PersonalAssignment[]>({queryKey:['personal-assignments']},rows=>rows?.map(row=>row.id===saved.id?{...row,status:saved.status}:row))
      publishTaskProgress(saved);void refresh()
    },
    onError:error=>toast.error(getApiError(error,'Could not update task. Please try again.')),
  })
  const moveBoardTask=useMutation({
    mutationFn:(task:Task)=>task.linked_assignment?updatePersonalAssignment(task):homeApi.updateTaskStatus(task.id,task.status,task.workspace_id||activeWorkspaceId),
    onSuccess:(saved,task)=>{
      const updated={...task,...saved}
      if(updated.linked_assignment)qc.setQueriesData<PersonalAssignment[]>({queryKey:['personal-assignments']},rows=>rows?.map(row=>row.id===updated.id?{...row,status:updated.status}:row))
      publishTaskProgress(updated)
      void refresh()
    },
    onError:error=>toast.error(getApiError(error,'Could not move task. Please try again.')),
  })
  const changeDeveloperStatus=useMutation({
    mutationFn:({task,status,workspaceId}:{task:Task;status:string;workspaceId:string})=>updateAssignedTaskStatus(task.id,status,workspaceId),
    onSuccess:(status,{task,workspaceId})=>{
      const saved={...task,status}
      publishTaskProgress(saved)
      setDialog(current=>current?.kind==='task'&&current.task?.id===task.id?{...current,task:{...current.task,status}}:current)
      void qc.invalidateQueries({queryKey:['developer-tasks',workspaceId]})
      void refresh()
    },
    onError:error=>toast.error(getApiError(error,'Could not update task status.')),
  })
  const createWorkspace=useMutation({mutationFn:()=>workspaceApi.create(workspaceName.trim()),onSuccess:workspace=>{setWorkspaceName('');setWorkspaceOpen(false);qc.setQueryData<Workspace[]>(['workspaces'],old=>old?[...old,workspace]:[workspace]);localStorage.setItem('active-workspace-id',workspace.id);setActiveWorkspaceId(workspace.id);toast.success('Workspace created')}})
  const openWorkspaceCreator=()=>{createWorkspace.reset();setWorkspaceName('');setWorkspaceOpen(true)}
  const selectWorkspace=(id:string)=>{localStorage.setItem('active-workspace-id',id);setActiveWorkspaceId(id)}
  useEffect(()=>{
    if(page!=='inbox'||!linkedWorkspaceId||!workspaces.isSuccess)return
    const permitted=workspaces.data?.some(w=>w.id===linkedWorkspaceId&&!w.access_scope)
    if(permitted&&linkedWorkspaceId!==activeWorkspaceId)selectWorkspace(linkedWorkspaceId)
    if(linkedTaskId&&permitted)return
    const params=new URLSearchParams(location.search);params.delete('workspace')
    if(linkedTaskId){params.delete('task');toast.error('This task is no longer available in your workspaces.')}
    navigate('/workspace/inbox?'+params.toString(),{replace:true})
  },[page,linkedWorkspaceId,linkedTaskId,activeWorkspaceId,workspaces.isSuccess,workspaces.data,location.search,navigate])
  const overviewTaskReturnWorkspace=useRef<string|null>(null)
  const previousLocationKey=useRef(location.key)
  useLayoutEffect(()=>{
    if(previousLocationKey.current===location.key)return
    previousLocationKey.current=location.key
    // All sidebar destinations share this shell; leaving must not retain the task overlay.
    setDialog(current=>current?.kind==='task'||current?.kind==='subtask'?null:current)
    if(subtaskParent)setTaskCreatorOpen(false)
    const restore=overviewTaskReturnWorkspace.current
    if(!linkedTaskId){
      overviewTaskReturnWorkspace.current=null
      if(restore&&!linkedWorkspaceId&&restore!==activeWorkspaceId&&workspaces.data?.some(workspace=>workspace.id===restore))selectWorkspace(restore)
    }
  },[location.key,linkedTaskId,linkedWorkspaceId,activeWorkspaceId,workspaces.data,subtaskParent])
  useEffect(()=>{
    if(!linkedPortfolioWorkspace||linkedPortfolioWorkspace===activeWorkspaceId||!workspaces.data?.some(workspace=>workspace.id===linkedPortfolioWorkspace))return
    selectWorkspace(linkedPortfolioWorkspace)
  },[linkedPortfolioWorkspace,activeWorkspaceId,workspaces.data])
  const switchWorkspaceFromMenu=(id:string)=>{
    if(id===activeWorkspaceId)return
    overviewTaskReturnWorkspace.current=null
    const params=new URLSearchParams(location.search)
    if(params.has('workspace')||params.has('task')||params.has('portfolio')||params.has('space')){
      for(const field of ['workspace','task','portfolio','space','return','fromSearch'])params.delete(field)
      navigate({pathname:location.pathname,search:params.toString()},{replace:true})
    }
    setQuery('')
    setDialog(null)
    setTaskCreatorOpen(false)
    selectWorkspace(id)
  }
  useEffect(()=>{if(page!=='my-tasks'||!linkedWorkspaceId||linkedWorkspaceId===activeWorkspaceId||!workspaces.data?.some(workspace=>workspace.id===linkedWorkspaceId))return;if(!overviewTaskReturnWorkspace.current)overviewTaskReturnWorkspace.current=activeWorkspaceId;selectWorkspace(linkedWorkspaceId)},[page,linkedWorkspaceId,activeWorkspaceId,workspaces.data])
  const openSearchResult=(hit:SearchHit,workspaceId:string)=>{
    const target=workspaces.data?.find(row=>row.id===workspaceId)
    if(!target)return
    const params=new URLSearchParams({workspace:workspaceId,[hit.kind]:hit.id})
    if(hit.kind==='task'){
      params.set('fromSearch','1')
      navigate((target.access_scope?'/workspace/spaces':'/workspace/my-tasks')+'?'+params.toString())
    }else navigate('/workspace/spaces?'+params.toString())
  }
  const openOriginalAssignment=(task:Task)=>{
    const link=task.linked_assignment
    if(!link)return
    if(link.sharedReadOnly&&link.projectId){
      navigate('/workspace/projects?'+new URLSearchParams({workspace:activeWorkspaceId,project:link.projectId,shared_task:task.id}))
      return
    }
    navigate('/workspace/my-tasks?view=all&task='+encodeURIComponent(task.id)+'&workspace='+encodeURIComponent(link.sourceId))
  }
  const openTaskFromOverview=(task:Task)=>{
    if(task.linked_assignment){openOriginalAssignment(task);return}
    if(task.workspace_id&&task.workspace_id!==activeWorkspaceId)return
    setDialog({kind:'task',id:task.id,title:task.title,text:'',task})
  }
  const taskPreviewTrail = useRef<Task[]>([])
  useEffect(()=>{taskPreviewTrail.current=[]},[location.key,activeWorkspaceId])
  const openTaskFromPreview=(next: Task)=>{
    if(dialog?.kind==='task'&&dialog.task&&dialog.task.id!==next.id&&!next.linked_assignment&&(!next.workspace_id||next.workspace_id===activeWorkspaceId)){
      taskPreviewTrail.current=[...taskPreviewTrail.current,dialog.task].slice(-30)
    }
    openTaskFromOverview(next)
  }
  const backFromTaskPreview=()=>{
    const previous=taskPreviewTrail.current.pop()
    if(!previous){closeTaskDialog();return}
    setDialog({kind:'task',id:previous.id,title:previous.title,text:'',task:previous})
  }
  const closeTaskDialog=()=>{taskPreviewTrail.current=[];setDialog(null);const restore=overviewTaskReturnWorkspace.current;overviewTaskReturnWorkspace.current=null;if(restore&&restore!==activeWorkspaceId&&workspaces.data?.some(workspace=>workspace.id===restore))selectWorkspace(restore);const params=new URLSearchParams(location.search);if(params.get('return')==='overview')navigate('/workspace/',{replace:true});else if(params.has('task')){params.delete('task');params.delete('blocker');params.delete('workspace');params.delete('fromSearch');navigate({pathname:location.pathname,search:params.toString()},{replace:true})}}
  const taskFilter=new URLSearchParams(location.search).get('filter')||'all'
  const taskStatusOptions=useMemo(()=>{
    const defaults=[
      {code:'TODO',name:'To do',category:'NOT_STARTED' as const,color:'#87909E',position:0},
      {code:'ASSIGNED',name:'Assigned',category:'NOT_STARTED' as const,color:'#4F6BED',position:1},
      {code:'IN_PROGRESS',name:'In Progress',category:'ACTIVE' as const,color:'#3086E8',position:1},
      {code:'DEPLOYED',name:'Deployed',category:'ACTIVE' as const,color:'#8B5CF6',position:2},
      {code:'TESTING',name:'Testing',category:'ACTIVE' as const,color:'#E6A32E',position:3},
      {code:'DONE',name:'Done',category:'DONE' as const,color:'#32A86D',position:4},
      {code:'BLOCKED',name:'Blocked',category:'ACTIVE' as const,color:'#E57E2A',position:5},
    ]
    const byCode=new Map<string,{code:string;name:string;category:'NOT_STARTED'|'ACTIVE'|'DONE'|'CLOSED';color:string;position:number}>(defaults.map(option=>[option.code,option]))
    statuses.data?.forEach((status,position)=>{if(!defaults.some(option=>option.code.toLowerCase()===status.name.toLowerCase()))byCode.set(status.name,{code:status.name,name:status.name,category:status.category||'ACTIVE',color:status.color,position:status.position??position})})
    tasks.data?.forEach(task=>task.available_statuses?.forEach(status=>{
      const lane=boardLaneCode(status.code,status.name)
      if(lane&&byCode.has(lane))return
      if(!byCode.has(status.code))byCode.set(status.code,status)
    }))
    return [...byCode.values()]
  },[statuses.data,tasks.data])
  const projectPeople=taskProjectId&&!crossWorkspaceProject?new Set(taskProjectOptions.data?.members.map(member=>member.user_id)||[]):null
  const taskCreateMembers=(taskTeamId?creationTeamMembers.data||[]:draftMembers.data||[]).filter(member=>member.state==='ACTIVE'&&(!projectPeople||projectPeople.has(member.user_id)))
  const currentUserInCreationTeam=taskCreateMembers.some(member=>member.user_id===user?.id)
  const taskScopeLabels: Record<string,string>={all:'All tasks',assigned:'Assigned to me',accountable:'Accountable to me',today:'Today & overdue',personal:'Created by me'}
  const unfilteredRootTasks=useMemo(()=>{const all=flattenTaskTree(tasks.data||[]);const ids=new Set(all.map(task=>task.id));return all.filter(task=>!task.parent||!ids.has(task.parent))},[tasks.data])
  const taskSearch=query.trim().toLowerCase()
  const taskFiltersActive=Boolean(taskSearch||taskStatusFilter!=='ALL'||taskPriorityFilter!=='ALL'||!showClosedTasks||taskFilter!=='all')
  const calendarTasks=useMemo(()=>{
    const all=flattenTaskTree(myViewTasks)
    const today=workspaceDateKey(new Date().toISOString(),activeWorkspace?.time_zone)
    const priorityRank={URGENT:0,HIGH:1,NORMAL:2,LOW:3}
    return all.filter(task=>{
      if(taskSearch&&!(task.title+' '+(task.description||'')).toLowerCase().includes(taskSearch))return false
      if(taskStatusFilter!=='ALL'&&task.status!==taskStatusFilter)return false
      if(taskPriorityFilter!=='ALL'&&task.priority!==taskPriorityFilter)return false
      const complete=Boolean(task.completed_at||task.status==='DONE'||task.available_statuses?.some(option=>option.code===task.status&&['DONE','CLOSED'].includes(option.category)))
      if(!showClosedTasks&&complete)return false
      if(taskFilter==='assigned'&&!(task.linked_assignment?.role==='ASSIGNED'||task.assignee_ids.includes(user?.id||'')))return false
      if(taskFilter==='accountable'&&task.linked_assignment?.role!=='ACCOUNTABLE'&&task.accountable_person_id!==user?.id)return false
      if(taskFilter==='personal'&&task.owner_id!==user?.id)return false
      if(taskFilter==='today'){const due=workspaceDateKey(task.due_at,activeWorkspace?.time_zone);if(!due||!today||due>today||complete)return false}
      return true
    }).sort((a,b)=>taskSort==='TITLE'?a.title.localeCompare(b.title):taskSort==='DUE'?(a.due_at||'9999').localeCompare(b.due_at||'9999'):taskSort==='PRIORITY'?priorityRank[a.priority]-priorityRank[b.priority]:(b.updated_at||'').localeCompare(a.updated_at||''))
  },[myViewTasks,taskSearch,taskFilter,taskStatusFilter,taskPriorityFilter,taskSort,showClosedTasks,user?.id,activeWorkspace?.time_zone])
  const taskListTree=useMemo(()=>{
    const all=flattenTaskTree(myViewTasks)
    const match=new Set(calendarTasks.map(task=>task.id))
    const order=new Map(calendarTasks.map((task,index)=>[task.id,index]))
    const ids=new Set(all.map(task=>task.id))
    const byParent=new Map<string,Task[]>()
    for(const task of all)if(task.parent){const children=byParent.get(task.parent)||[];children.push(task);byParent.set(task.parent,children)}
    const prune=(task:Task,ancestors:Set<string>):Task[]=>{
      if(ancestors.has(task.id))return []
      const next=new Set(ancestors).add(task.id)
      const subtasks=(byParent.get(task.id)||[]).flatMap(child=>prune(child,next)).sort((a,b)=>(order.get(a.id)??Infinity)-(order.get(b.id)??Infinity))
      return match.has(task.id)||subtasks.length?[{...task,subtasks}]:[]
    }
    return all.filter(task=>!task.parent||!ids.has(task.parent)).flatMap(task=>prune(task,new Set())).sort((a,b)=>(order.get(a.id)??Infinity)-(order.get(b.id)??Infinity))
  },[myViewTasks,calendarTasks])
  const overviewStyleTasks=useMemo(()=>{
    const members=new Map(workspaceMembers.data?.map(member=>[member.user_id,member]))
    const stage=(task:Task):Task=>({...task,workspace_time_zone:task.workspace_time_zone||activeWorkspace?.time_zone,
      available_statuses:task.available_statuses?.length?task.available_statuses:taskStatusOptions,
      assignee_details:taskAssignees(task,members),subtasks:(task.subtasks||[]).map(stage)})
    return taskView==='BOARD'||taskView==='CALENDAR'
      ? calendarTasks.map(task=>stage({...task, subtasks:[]}))
      : taskListTree.map(stage)
  },[taskView,calendarTasks,taskListTree,taskStatusOptions,workspaceMembers.data,activeWorkspace?.time_zone])
  const openTaskFromMyTasks=openTaskFromOverview
  const resetTaskFilters=()=>{
    setQuery('');setTaskStatusFilter('ALL');setTaskPriorityFilter('ALL');setShowClosedTasks(true)
    if(taskFilter!=='all'){const params=new URLSearchParams(location.search);params.delete('filter');navigate({pathname:location.pathname,search:params.toString()},{replace:true})}
  }
  const taskPeopleUnavailable=Boolean(taskTeamId&&(creationTeamMembers.isLoading||creationTeamMembers.isError))
  const portfolioOptions=taskProjectId?(taskProjectList?.statuses||[]):portfolioStatuses.data?.statuses||[]
  const portfolioStatus=portfolioOptions.some(status=>status.code===taskCreateStatus)?taskCreateStatus:portfolioOptions.find(status=>status.category==='NOT_STARTED')?.code||portfolioOptions[0]?.code
  const listDestination=Boolean((taskProjectId&&!crossWorkspaceProject)||taskCreatePortfolio)
  const draftStatusOptions=listDestination?portfolioOptions:alternateTaskWorkspace?[
    ...taskStatusOptions.filter(status=>['TODO','IN_PROGRESS','DEPLOYED','TESTING','DONE','BLOCKED'].includes(status.code)),
    ...(alternateCreationStatuses.data||[]).filter(status=>!taskStatusOptions.some(option=>['TODO','IN_PROGRESS','DEPLOYED','TESTING','DONE','BLOCKED'].includes(option.code)&&option.code.toLowerCase()===status.name.toLowerCase())).map(status=>({code:status.name,name:status.name})),
  ]:taskStatusOptions
  const draftDependencies=(alternateTaskWorkspace?flattenTaskTree(alternateCreationTasks.data||[]).filter(task=>!task.parent):unfilteredRootTasks).filter(task=>(!taskProjectId||crossWorkspaceProject||task.source?.project?.id===taskProjectId)&&(!subtaskParent||(task.id!==subtaskParent.id&&(!subtaskParent.work_list||task.work_list===subtaskParent.work_list))))
  const draftDepsLoading=alternateTaskWorkspace?alternateCreationTasks.isLoading:tasks.isLoading
  const taskNeedsReviewer=taskReviewPolicy!=='NONE'&&!taskReviewerIds.length
  const activeCreationMembers=(draftMembers.data||[]).filter(member=>member.state==='ACTIVE')
  const creationReportingManagerIds=reportingManagerIds(activeCreationMembers,user?.id)
  const eligibleCreationAssignees=taskCreateMembers.filter(member=>!creationReportingManagerIds.has(member.user_id))
  const taskSelectedIds=[...new Set([...taskAssigneeIds,...(assignToMe&&user?.id?[user.id]:[])])]
  const taskManagers=taskSelectedIds.map(id=>{
    const assignee=activeCreationMembers.find(member=>member.user_id===id)
    return assignee?.manager_agent_id?undefined:activeCreationMembers.find(member=>member.user_id===assignee?.manager_id)
  })
  const sharedTaskManager=taskManagers[0]&&taskManagers.every(manager=>manager?.user_id===taskManagers[0]?.user_id)?taskManagers[0]:null
  const creationAssigneeNames=taskSelectedIds.map(id=>activeCreationMembers.find(member=>member.user_id===id)||taskCreateMembers.find(member=>member.user_id===id))
    .flatMap(member=>member?[member.full_name||member.email]:[])
  const creationManagerName=sharedTaskManager&&(sharedTaskManager.full_name||sharedTaskManager.email)
  const validTaskAccountableId=Boolean(taskAccountableId&&activeCreationMembers.some(member=>member.user_id===taskAccountableId))
  const taskNeedsAccountable=taskSelectedIds.length>0&&!sharedTaskManager&&!validTaskAccountableId
  const canCreateTask=Boolean(writableTaskWorkspaces.some(workspace=>workspace.id===draftWorkspaceId)&&(!taskProjectId||(taskProject&&(crossWorkspaceProject||(taskProjectOptions.isSuccess&&taskProjectList))))&&(!scheduleFromStart||workdayPlan.due)&&taskTitle.trim()&&!createTask.isPending&&!taskPeopleUnavailable&&!taskNeedsReviewer&&!taskNeedsAccountable&&(!taskCreatePortfolio||portfolioStatuses.isSuccess))
  const openTaskCreator=(status='TODO',teamId='',workspaceId=activeWorkspaceId,portfolio:WorkList|null=null)=>{
    const target=workspaces.data?.find(workspace=>workspace.id===workspaceId)||activeWorkspace
    if(!target||target.access_scope||!featureAllowed(target,'use_tasks')||!featureAllowed(target,'create_tasks')){toast.error('Task creation is disabled for your workspace role.');return}
    setSubtaskParent(null)
    setTaskCreatePortfolio(portfolio)
    setTaskProjectId('');setTaskProjectListId('')
    setTaskWatcherOverrides({})
    setTaskCreateWorkspaceId(workspaceId)
    setTaskTitle('');setTaskDescription('');setTaskAttachments([]);setScheduleFromStart(false);setPlannedStart('');setBusinessDays('');setTaskDue('');setTaskPriority('NORMAL');setTaskCreateStatus(status);setTaskType('TASK');setTaskEstimate(null);setTaskTags('');setTaskChecklist('');setTaskCheckpoints([]);focusCheckpoint.current=null;setTaskDependencies([]);setTaskTeamId(teamId);setTaskAssigneeIds([]);setTaskReviewerIds([]);setTaskReviewPolicy('NONE');setAssignToMe(false);setTaskAccountableId('');
    setTaskCreateError('')
    setTaskCreatorOpen(true)
  }
  const clearDestinationPeople=()=>{
    setTaskTeamId('');setTaskAssigneeIds([]);setTaskReviewerIds([]);setTaskReviewPolicy('NONE')
    setAssignToMe(false);setTaskAccountableId('');setTaskDependencies([]);setTaskCreateStatus('TODO')
    setTaskWatcherOverrides({});setTaskCreateError('')
  }
  const openSubtaskCreator=(parent:Task)=>{
    openTaskCreator('TODO',parent.team_id||'',parent.workspace_id||activeWorkspaceId)
    setSubtaskParent(parent)
    setTaskDue(workspaceDateKey(parent.due_at,parent.workspace_time_zone||activeWorkspace?.time_zone)||'')
    setTaskPriority(parent.priority)
    setTaskAssigneeIds(parent.assignee_ids||[])
    if(parent.accountability_source==='MANUAL'&&parent.accountable_person_id)setTaskAccountableId(parent.accountable_person_id)
  }
  const createOverviewTask=(destinationWorkspaceId:string,status='TODO')=>{
    if(!workspaceReady||destinationWorkspaceId!==activeWorkspaceId){toast.error('That workspace is not available.');return}
    openTaskCreator(status,'',destinationWorkspaceId)
  }
  useEffect(()=>{
    if(page!=='my-tasks'||!workspaceReady||connectorOverlay||teamOnly)return
    const params=new URLSearchParams(location.search)
    if(params.get('create')!=='1')return
    const team=params.get('createTeam')||''
    params.delete('create')
    params.delete('createTeam')
    openTaskCreator('TODO',team)
    navigate({pathname:location.pathname,search:params.toString()},{replace:true})
  },[page,workspaceReady,connectorOverlay,teamOnly,location.pathname,location.search,navigate])
  const visiblePosts=useMemo(()=>[...(posts.data||[])].filter(post=>(postFilterChannel==='ALL'||post.channel===postFilterChannel)&&(postFilterType==='ALL'||post.post_type===postFilterType)).sort((a,b)=>postSort==='NEWEST'?b.created_at.localeCompare(a.created_at):a.created_at.localeCompare(b.created_at)),[posts.data,postFilterChannel,postFilterType,postSort])
  const visibleInbox=useMemo(()=>inbox.data?.filter(item=>inboxFilter==='ALL'||(inboxFilter==='UNREAD'?!item.is_read:item.is_read))||[],[inbox.data,inboxFilter])
  const initials=(user?.full_name||user?.email||'U').split(/[\s@.]+/).filter(Boolean).slice(0,2).map(s=>s[0].toUpperCase()).join('')
  const renderTask=(task:Task, taskStatuses=statuses.data||[])=><TaskRow key={task.id} task={task} statuses={taskStatuses} onChange={t=>changeStatus.mutate(t)} onDelete={id=>homeApi.deleteTask(id).then(()=>refresh()).catch(()=>toast.error('Could not archive task.'))} onAddSubtask={id=>setDialog({kind:'subtask',id,title:'',text:''})} onEdit={t=>setDialog({kind:'task',id:t.id,title:t.title,text:'',task:t})} onComment={id=>setDialog({kind:'comment',taskId:id,title:'',text:''})}/>
  const toggleSidebar=()=>updatePreferences({sidebarCollapsed:!collapsed})
  const saveDialog=async()=>{
    if(!dialog)return
    try{
      if(dialog.kind==='task'&&dialog.id&&dialog.task) await homeApi.updateTask({...dialog.task,title:dialog.title.trim()})
      if(dialog.kind==='subtask'&&dialog.id) await homeApi.addSubtask(dialog.id,dialog.title.trim())
      if(dialog.kind==='post'&&dialog.id){const post=posts.data?.find(p=>p.id===dialog.id);if(post)await homeApi.updatePost({...post,title:dialog.title.trim(),body:dialog.text.trim()})}
      if(dialog.kind==='meeting'&&dialog.id){const meeting=meetings.data?.find(m=>m.id===dialog.id);if(meeting)await homeApi.updateMeeting({...meeting,notes:dialog.text})}
      if(dialog.kind==='comment'&&dialog.taskId) await homeApi.saveComment({task:dialog.taskId,parent:dialog.parentId||null,body:dialog.text.trim(),assignee:user?.id||null})
      setDialog(null);void refresh();if(dialog.kind==='comment')void qc.invalidateQueries({queryKey:['home-comments']});toast.success('Changes saved')
    }catch{toast.error('Could not save these changes. Please try again.')}
  }
  const signOut=async()=>{try{await logout();navigate('/login',{replace:true})}catch{toast.error('Could not sign out. Try again.')}}
  const content=()=>{
    if(routePage==='delivery-insights'&&!canViewDelivery&&canConfigurePerformance)return <div className="home-empty">
      <b>Performance Insights</b><p>Enable View Performance Insights for the right role before opening the dashboard.</p>
      <Link to="/workspace/settings?section=roles">Open Roles &amp; Privileges</Link>
    </div>
    if(routePage==='delivery-insights'&&!canViewDelivery)return <div className="home-empty" role="alert">You do not have access to Performance Insights.</div>
    if(linkedPortfolioWorkspace&&linkedPortfolioWorkspace!==activeWorkspaceId){
      if(workspaces.isError)return <div className="hierarchy-load-error" role="alert">Could not look up the linked workspace. <button type="button" onClick={()=>void workspaces.refetch()}>Retry</button></div>
      if(workspaces.isSuccess&&!workspaces.data.some(workspace=>workspace.id===linkedPortfolioWorkspace))return <div className="hierarchy-load-error" role="alert">This linked workspace is unavailable or you do not have access. <Link to="/workspace/spaces">Back to Spaces</Link></div>
      return <p className="spaces-list-loading" role="status">Opening the linked workspace…</p>
    }
    if(!featurePageAllowed)return <div className="home-empty" role="alert"><b>Not available for your workspace role</b><p>Ask a workspace administrator if you need access.</p><Link to="/workspace/profile">Open My Profile</Link></div>
    if(scopedWorkspace&&!scopedPageAllowed)return <div className="home-empty" role="status">Opening your scoped work.</div>
    if(teamOnly&&!teamViewAllowed)return <div className="home-empty"><b>Not available for your workspace role</b><p>Use My Tasks or Teams to find the work you have access to.</p><Link to="/workspace/my-tasks">Open My Tasks</Link></div>
    if(page==='inbox'&&!inboxAvailable)return <div className="home-empty"><b>Inbox unavailable</b><p>The Inbox is not available with scoped workspace access.</p></div>
    if(teamOnly&&activeWorkspace&&(page==='overview'||page==='my-tasks'))return <DeveloperTasks workspace={activeWorkspace} view={page} userId={user?.id||''} search={query} onOpen={task=>setDialog({kind:'task',id:task.id,title:task.title,text:'',task})}/>
    if(page==='profile') return <WorkspaceProfilePage workspace={activeWorkspace||null} initials={initials}/>
    if(page==='api-docs') return canUseApiDocs && activeWorkspace ? <ApiDocsPage key={activeWorkspace.id+':'+(user?.id||'')} workspaceId={activeWorkspace.id} workspaceName={activeWorkspace.name} userId={user?.id||''}/> : <div className="home-empty" role="alert">API Docs is available to workspace owners and administrators.</div>
    if(page==='settings') return <SettingsPage workspace={activeWorkspace||null} preferences={preferences} onPreferencesChange={updatePreferences}/>
    if(page==='accept-invitation') return <AcceptWorkspaceInvitationPage/>
    if(page==='docs'&&activeWorkspace) return <DocsPage key={activeWorkspace.id+':'+(user?.id||'')} workspaceId={activeWorkspace.id} workspaceName={activeWorkspace.name} userId={user?.id||''} canUseChat={canOpen('chat')} canUseSpaces={canOpen('spaces')} onOpenTask={openTaskFromOverview}/>
    if(page==='chat'&&activeWorkspace) return <ChatWorkspacePage workspaceId={activeWorkspace.id} currentUserId={user?.id||''}/>
    if(page==='dashboard'&&activeWorkspace) return <ReportingDashboard workspaceId={activeWorkspace.id} workspaceName={activeWorkspace.name} userId={user?.id||''} tasks={tasks.data||[]} members={workspaceMembers.data?.filter(member=>member.state==='ACTIVE')||[]} priorityColors={priorityColors} loading={tasks.isLoading||workspaceMembers.isLoading} error={tasks.isError} onRetry={()=>void tasks.refetch()} onOpenTask={task=>setDialog({kind:'task',id:task.id,title:task.title,text:'',task})}/>
    if(page==='planner'&&activeWorkspace) return <PlannerPage key={activeWorkspace.id+':'+(user?.id||'')} workspace={activeWorkspace} userId={user?.id||''} onOpenTask={openTaskFromOverview}/>
    if(page==='my-tasks'&&!allTasksView) return <>{canOpen('spaces')&&<WorkspaceWorkNav workspace={activeWorkspaceId} projects={canOpen('projects')} tasks={false}/>}<MyTasksDashboard userId={user?.id||''} userName={user?.full_name||user?.email||'there'} tasks={tasks.data||[]} meetings={dashboardMeetings.data||[]} spaces={dashboardSpaces.data||[]} lists={dashboardLists.data||[]} members={workspaceMembers.data?.filter(member=>member.state==='ACTIVE')||[]} loading={tasks.isLoading} error={tasks.isError} meetingsLoading={dashboardMeetings.isLoading} meetingsError={dashboardMeetings.isError} hierarchyError={dashboardSpaces.isError||dashboardLists.isError} onRetry={()=>void tasks.refetch()} onRetryMeetings={()=>void dashboardMeetings.refetch()} onRetryHierarchy={()=>{void dashboardSpaces.refetch();void dashboardLists.refetch()}} onEdit={task=>setDialog({kind:'task',id:task.id,title:task.title,text:'',task})} onChange={task=>changeStatus.mutate(task)} onArchive={id=>homeApi.deleteTask(id).then(()=>refresh()).catch(()=>toast.error('Could not archive task.'))} onShowAllTasks={()=>navigate('/workspace/my-tasks?view=all')}/></>
    if(page==='members'&&activeWorkspace) return <WorkspaceMembersPage key={activeWorkspace.id} workspace={activeWorkspace}/>
    if(page==='delivery-insights'&&activeWorkspace)return canViewDelivery ? <DeliveryInsights key={activeWorkspace.id} workspace={activeWorkspace} userId={user?.id||''}/> : <div className="home-empty" role="alert">You do not have access to Performance Insights.</div>
    if(page==='teams'&&activeWorkspace) return <TeamsPage key={activeWorkspace.id + ':' + location.key} initialView={new URLSearchParams(location.search).get('view') === 'members' ? 'All Members' : 'All Teams'} defaultTeamLayout={preferences.teamLayout} workspace={activeWorkspace} currentUserId={user?.id||''} onOpenTask={task=>setDialog({kind:'task',id:task.id,title:task.title,text:'',task})} onCreateTask={teamOnly?undefined:teamId=>navigate('/workspace/my-tasks?view=all&create=1&createTeam='+encodeURIComponent(teamId))}/>
    if(page==='projects'&&activeWorkspace) return <ProjectPlannerPage key={activeWorkspace.id+':'+(user?.id||'')} workspace={activeWorkspace}/>
    if(page==='spaces'&&activeWorkspace) return <SpacesPage canBrowseProjects={canOpen('projects')} canBrowseTasks={canOpen('my-tasks')||scopedWorkspace} onCreateTask={portfolio=>openTaskCreator('TODO','',activeWorkspace.id,portfolio)} key={activeWorkspace.id} workspaceName={activeWorkspace.name} timeZone={activeWorkspace.time_zone} onCreateWorkspace={scopedWorkspace?undefined:openWorkspaceCreator} workspaceId={activeWorkspace.id} workspaceRole={activeWorkspace.role} readOnly={scopedWorkspace} onOpenTask={openTaskFromOverview} onAssignTask={task=>setDialog({kind:'task',id:task.id,title:task.title,text:'',task,assignOnOpen:true})} onAddSubtask={task=>setDialog({kind:'subtask',id:task.id,title:'',text:''})} onComment={task=>setDialog({kind:'comment',taskId:task.id,title:'',text:''})}/>
    if(page==='inbox') return <InboxPage
      folder={inboxTab} items={visibleInbox} total={inbox.data?.length||0}
      unread={inbox.data?.filter(item=>!item.is_read).length||0}
      filter={inboxFilter} onFilter={setInboxFilter} workspaceId={activeWorkspaceId}
      pushControl={user?.id&&<TaskPushControl userId={user.id}/>}
      loading={inbox.isLoading} failed={inbox.isError} onRetry={()=>void inbox.refetch()}
      openingTask={canOpenInboxTask&&inboxTask.isFetching} taskFailed={canOpenInboxTask&&inboxTask.isError}
      onRetryTask={()=>void inboxTask.refetch()}
      onClearAll={()=>void homeApi.clearInbox().then(()=>refresh()).catch(()=>toast.error('Could not clear inbox.'))}
      onRead={item=>void homeApi.setInboxRead(item.id,!item.is_read).then(()=>refresh()).catch(()=>toast.error('Could not update inbox item.'))}
      onMove={(item,state)=>void homeApi.moveInbox(item.id,state).then(()=>refresh()).catch(()=>toast.error(state==='CLEARED'?'Could not clear item.':'Could not move item.'))}
    />
    if(page==='my-tasks') return <div className="workspace-task-page">{canOpen('spaces')&&<WorkspaceWorkNav workspace={activeWorkspaceId} projects={canOpen('projects')} tasks={false}/>}<section className="overview-task-view-panel my-tasks-surface" aria-label="Task views" aria-busy={tasks.isLoading}>
<header className="overview-task-view-heading"><div className="overview-task-view-title"><h1>My Tasks</h1></div><div className="overview-task-view-actions"><button type="button" aria-haspopup="dialog" className="overview-task-create" onClick={()=>openTaskCreator()}><Plus size={16} aria-hidden="true"/> New Task</button></div></header>
<div className="overview-task-controlbar my-tasks-controlbar">
  <nav className="overview-task-view-tabs" aria-label="Task layouts">
    {([['BOARD','Kanban',Columns3],['GANTT','Gantt',Clock3],['CALENDAR','Calendar',CalendarDays],['TABLE','Table',Table2],['LIST','List',List]] as const).map(([value,label,Icon])=><button type="button" key={value} className={taskView===value?'selected':''} aria-pressed={taskView===value} onClick={()=>setTaskView(value)}><Icon size={16} aria-hidden="true"/>{label}</button>)}
  </nav>
  <div className="overview-task-tools my-tasks-tools">
    <label className="overview-task-search"><Search size={16} aria-hidden="true"/><input aria-label="Search your tasks" placeholder="Search tasks…" value={query} onChange={e=>setQuery(e.target.value)}/></label>
    <select aria-label="Task scope" className="overview-workspace-filter" value={taskFilter in taskScopeLabels?taskFilter:'all'} onChange={event=>{
      const params=new URLSearchParams(location.search); params.set('view','all'); params.delete('task'); params.delete('workspace'); params.delete('return')
      if(event.target.value==='all') params.delete('filter'); else params.set('filter',event.target.value)
      navigate({pathname: location.pathname, search: params.toString()})
    }}>{Object.entries(taskScopeLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select>
    <TaskToolbarMenu label="Filters" icon={<SlidersHorizontal size={15} aria-hidden="true"/>}>
      <div className="my-tasks-filter-fields"><label>Status <select aria-label="Filter tasks by status" value={taskStatusFilter} onChange={e=>setTaskStatusFilter(e.target.value)}><option value="ALL">All statuses</option>{taskStatusOptions.map(status=><option key={status.code} value={status.code}>{status.name}</option>)}</select></label><label>Priority <select aria-label="Filter tasks by priority" value={taskPriorityFilter} onChange={e=>setTaskPriorityFilter(e.target.value)}><option value="ALL">All priorities</option>{['URGENT','HIGH','NORMAL','LOW'].map(priority=><option key={priority} value={priority}>{priority[0]+priority.slice(1).toLowerCase()}</option>)}</select></label><div className="task-list-options"><label>Sort by <select aria-label="Sort tasks" value={taskSort} onChange={e=>setTaskSort(e.target.value as typeof taskSort)}><option value="UPDATED">Recently updated</option><option value="DUE">Due date</option><option value="PRIORITY">Priority</option><option value="TITLE">Name</option></select></label><label><input type="checkbox" checked={showClosedTasks} onChange={e=>setShowClosedTasks(e.target.checked)}/> Show closed</label></div></div>
      <TaskStatusManager statuses={statuses.data||[]} canManage={['OWNER','ADMIN'].includes(activeWorkspace?.role||'')} onChanged={async()=>{await qc.invalidateQueries({queryKey:['home-task-statuses',activeWorkspaceId]});await refresh()}}/>
    </TaskToolbarMenu>
    {activeWorkspace&&<SavedTaskViews workspaceId={activeWorkspace.id} configuration={{view:taskView,search:query,status:taskStatusFilter,priority:taskPriorityFilter,sort:taskSort,show_closed:showClosedTasks,filter:taskFilter as 'all'|'assigned'|'accountable'|'today'|'personal'}} onApply={configuration=>{if(configuration.view)setTaskView(configuration.view);setQuery(configuration.search||'');setTaskStatusFilter(configuration.status||'ALL');setTaskPriorityFilter(configuration.priority||'ALL');if(configuration.sort)setTaskSort(configuration.sort);if(configuration.show_closed!==undefined)setShowClosedTasks(configuration.show_closed);if(configuration.filter)navigate(`/workspace/my-tasks?view=all&filter=${configuration.filter}`)}}/>}
  </div>
</div>
<div className="my-tasks-view-content">{taskView==='LIST'&&<TaskGroupedList tasks={taskListTree} rootsOnly expandMatches={taskFiltersActive} statuses={taskStatusOptions} members={workspaceMembers.data?.filter(member=>member.state==='ACTIVE')||[]} onOpen={openTaskFromMyTasks} onUpdate={task=>changeStatus.mutate(task)} onAddSubtask={task=>setDialog({kind:'subtask',id:task.id,title:'',text:''})} onComment={task=>setDialog({kind:'comment',taskId:task.id,title:'',text:''})}/>}{taskView!=='LIST'&&<OverviewTaskViews
  embedded={{view:taskView==='BOARD'?'KANBAN':taskView,filtered:taskFiltersActive,onClearFilters:resetTaskFilters,statuses:taskStatusOptions}}
  workspaceId={activeWorkspaceId} userId={user?.id||''} workspaces={[]} tasks={overviewStyleTasks}
  loading={tasks.isLoading} error={tasks.isError} nextOffset={null} onLoadMore={()=>{}}
  onOpenTask={openTaskFromMyTasks} onUpdateTask={task=>moveBoardTask.mutate(task)} onCreateTask={createOverviewTask}
/>}{tasks.isLoading&&<p className="task-module-notice" role="status">Loading tasks.</p>}{tasks.isError&&<div className="task-module-notice" role="alert">Could not load tasks. <button type="button" onClick={()=>void tasks.refetch()}>Retry tasks</button></div>}{taskView==='LIST'&&!tasks.isLoading&&!tasks.isError&&!taskListTree.length&&<Empty title={taskFiltersActive?'No matching tasks':'Nothing on your list yet'} text={taskFiltersActive?'Try a different search or clear the filters.':'Create a task here, or use the workspace menu to find work in another workspace.'}/>}
</div><footer className="overview-task-view-footer"><span aria-live="polite">{calendarTasks.length} {calendarTasks.length===1?'task':'tasks'} shown</span>{taskFiltersActive&&<button type="button" className="task-reset-filters" onClick={resetTaskFilters}>Clear filters</button>}</footer></section></div>
    if(page==='posts') {
      const filtersActive=postFilterChannel!=='ALL'||postFilterType!=='ALL'
      const clearFilters=()=>{setPostFilterChannel('ALL');setPostFilterType('ALL')}
      const focusComposer=()=>{
        const field=postChannel?postTitleRef.current:postChannelRef.current
        postComposerRef.current?.scrollIntoView?.({block:'nearest'})
        field?.focus({preventScroll:true})
      }
      return <section className="posts-page">
      <header className="posts-page-heading"><h1>Posts</h1><button type="button" className="posts-new-post" onClick={focusComposer}><Plus size={16} aria-hidden="true"/> New post</button></header>

      <form ref={postComposerRef} className={`post-composer-card ${postComposerExpanded?'expanded':''}`} aria-label="Write a post" onSubmit={e=>{e.preventDefault();if(!createPost.isPending&&postChannel&&title.trim()&&body.trim())createPost.mutate()}}>
        <div className="post-composer-main">
          <div className="post-composer-heading"><div className="post-composer-identity"><span className="post-composer-avatar" aria-hidden="true">{initials}</span><h2>Write a post</h2></div><button type="button" aria-label={postComposerExpanded?'Exit expanded composer':'Expand composer'} aria-expanded={postComposerExpanded} title={postComposerExpanded?'Exit expanded composer':'Expand composer'} onClick={()=>setPostComposerExpanded(value=>!value)}><Maximize2 size={15} aria-hidden="true"/></button></div>
          <div className="post-composer-options">
            <label>Channel<select ref={postChannelRef} aria-label="Post channel" value={postChannel} onChange={e=>setPostChannel(e.target.value)}><option value="" disabled>Choose a channel</option><option>General</option><option>Welcome</option></select></label>
            <label>Type<select aria-label="Post type" value={postType} onChange={e=>setPostType(e.target.value)}><option value="POST">Post</option><option value="ANNOUNCEMENT">Announcement</option><option value="QUESTION">Question</option></select></label>
          </div>
          <label className="post-title-field">Title<input ref={postTitleRef} className="post-title-input" placeholder="Post title" value={title} onChange={e=>setTitle(e.target.value)}/></label>
          <div className="post-body-field"><PostBodyEditor value={body} onChange={setBody} members={workspaceMembers.data||[]} selectedIds={postMentionIds} onSelectedIds={setPostMentionIds} mentionAll={postMentionAll} onMentionAll={setPostMentionAll}/></div>
          <footer className="post-composer-footer"><div className="post-composer-tools"><button type="button" aria-label="Mention a teammate" title="Mention a teammate" onClick={()=>setBody(value=>`${value}${value&&!/\s$/.test(value)?' ':''}@`)}><AtSign size={17}/></button><div className="post-emoji-wrap"><button type="button" aria-label="Add emoji" title="Add emoji" aria-expanded={postEmojiOpen} onClick={()=>setPostEmojiOpen(value=>!value)}><Smile size={17}/></button>{postEmojiOpen&&<div className="post-emoji-picker" role="group" aria-label="Choose an emoji">{['🙂','🎉','👍','❤️','🚀','✅','🙌','💡'].map(emoji=><button type="button" key={emoji} aria-label={`Add ${emoji}`} onClick={()=>{setBody(value=>`${value}${emoji}`);setPostEmojiOpen(false)}}>{emoji}</button>)}</div>}</div><span className="post-mention-hint"><Users size={14}/> Type @ to notify teammates</span></div><button className="post-publish-button" disabled={!postChannel||!title.trim()||!body.trim()||createPost.isPending}><Send size={15}/>{createPost.isPending?'Publishing...':'Publish post'}</button></footer>
        </div>
      </form>

      <div className="posts-feed-tools"><h2>Feed</h2><div className="posts-filter-bar"><label><span>Channel</span><select aria-label="Filter posts by channel" value={postFilterChannel} onChange={e=>setPostFilterChannel(e.target.value)}><option value="ALL">All channels</option><option>General</option><option>Welcome</option></select></label><label><span>Type</span><select aria-label="Filter posts by type" value={postFilterType} onChange={e=>setPostFilterType(e.target.value)}><option value="ALL">All types</option><option value="POST">Post</option><option value="ANNOUNCEMENT">Announcement</option><option value="QUESTION">Question</option></select></label></div><label className="posts-sort-filter"><span>Sort</span><select aria-label="Sort posts" value={postSort} onChange={e=>setPostSort(e.target.value as 'NEWEST'|'OLDEST')}><option value="NEWEST">Newest</option><option value="OLDEST">Oldest</option></select></label></div>

      <div className="posts-feed" aria-busy={posts.isLoading}>{posts.isLoading&&<p className="posts-feed-state" role="status">Loading posts...</p>}{posts.isError&&<div className="posts-feed-state" role="alert">Could not load posts. <button type="button" onClick={()=>void posts.refetch()}>Retry</button></div>}{visiblePosts.map(post=>{
        const postTypeLabel=post.post_type==='ANNOUNCEMENT'?'Announcement':post.post_type==='QUESTION'?'Question':'Post'
        const postTypeClass=post.post_type.toLowerCase()
        return <article className="post-card" key={post.id}>
          <header className="post-card-header"><span className={`post-kind-icon ${postTypeClass}`}>{post.post_type==='ANNOUNCEMENT'?<Bell size={16}/>:post.post_type==='QUESTION'?<CircleHelp size={16}/>:<FileText size={16}/>}</span><div className="post-card-meta"><div><span className="post-channel-chip">{post.channel}</span><span className={`post-type-chip ${postTypeClass}`}>{postTypeLabel}</span></div><time dateTime={post.created_at}>{new Date(post.created_at).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'})}</time></div><div className="post-card-actions"><button aria-label={`Edit ${post.title||'post'}`} onClick={()=>setDialog({kind:'post',id:post.id,title:post.title,text:post.body})}><Pencil size={14}/><span>Edit</span></button><button aria-label={`Delete ${post.title||'post'}`} className="post-delete-action" onClick={()=>homeApi.deletePost(post.id).then(()=>refresh()).catch(()=>toast.error('Could not delete post.'))}><Trash2 size={14}/><span>Delete</span></button></div></header>
          <div className="post-card-content"><h3>{post.title||'Untitled update'}</h3><p>{post.body}</p></div>
          {(post.mention_all||post.mentioned_user_ids.length>0)&&<footer className="post-card-footer"><Users size={14}/>{post.mention_all?'Shared with everyone in the workspace':`Mentioned ${post.mentioned_user_ids.length} ${post.mentioned_user_ids.length===1?'teammate':'teammates'}`}</footer>}
        </article>
      })}{!posts.isLoading&&!posts.isError&&!visiblePosts.length&&<div className="posts-empty"><span><FileText size={20} aria-hidden="true"/></span><h3>{filtersActive?'No posts match these filters':'No posts yet'}</h3>{filtersActive&&<button type="button" className="posts-clear-filters" onClick={clearFilters}>Clear filters</button>}</div>}</div>
    </section>
    }
    if(page==='meetings'&&activeWorkspace) return <MeetingMomPage key={activeWorkspace.id} workspaceId={activeWorkspace.id} workspaceName={activeWorkspace.name} userId={user?.id||''} canPublish={activeWorkspace.role==='OWNER'||activeWorkspace.role==='ADMIN'} onOpenTask={taskId=>navigate(`/workspace/my-tasks?view=all&task=${taskId}`)}/>
    if(page==='replies'||page==='assigned-comments') return <><h1>{page==='replies'?'Replies':'Assigned Comments'}</h1><div className="home-tabs"><button className={!commentRead?'selected':''} onClick={()=>setCommentRead(false)}>Unread</button><button className={commentRead?'selected':''} onClick={()=>setCommentRead(true)}>Read</button>{!commentRead&&<button className="read-old" onClick={()=>setCommentRead(true)}>Read old replies</button>}</div>{comments.data?.map(comment=><article className="home-row" key={comment.id}><div><b>{comment.body}</b><p>Task · {comment.task.slice(0,8)} · {new Date(comment.created_at).toLocaleString()}</p></div><button onClick={()=>setDialog({kind:'comment',taskId:comment.task,parentId:comment.id,title:'',text:''})}>Reply</button><button onClick={()=>homeApi.setCommentRead(comment.id,!comment.is_read).then(()=>qc.invalidateQueries({queryKey:['home-comments',page]})).catch(()=>toast.error('Could not update reply.'))}>{comment.is_read?'Mark unread':'Mark read'}</button><button onClick={()=>homeApi.resolveComment(comment.id).then(()=>qc.invalidateQueries({queryKey:['home-comments',page]})).catch(()=>toast.error('Could not update comment.'))}>{comment.resolved_at?'Reopen':'Resolve'}</button></article>)}{!comments.isLoading&&!comments.data?.length&&<Empty title="You're all caught up" text={commentRead?'There are no older replies.':'You do not have unread replies.'}/>}</>
    return <OverviewDashboard key={activeWorkspaceId} canBrowseSpaces={canOpen('spaces')} canBrowseProjects={canOpen('projects')} workspaceId={activeWorkspaceId} userId={user?.id||''} data={overviewTasks.data} taskPage={overviewTasks.data} sharedTasks={sharedTasks} tasks={overviewTasks.data?.results||[]} members={workspaceMembers.data?.filter(member=>member.state==='ACTIVE')||[]} workspaces={overviewTasks.data?.workspaces||[]} priorityColors={priorityColors} isLoading={overviewTasks.isLoading} isError={overviewTasks.isError} isRefreshing={overviewTasks.isFetching} tasksLoading={overviewTasks.isLoading||overviewPaging} membersLoading={workspaceMembers.isLoading} onRetry={()=>{void overviewTasks.refetch();void assignments.refetch();if(canOpen('projects'))void projectLinks.refetch()}} tasksError={overviewTasks.isError||workspaceMembers.isError} onRetryTasks={()=>{void overviewTasks.refetch();void workspaceMembers.refetch()}} onOpenTask={openTaskFromOverview} onUpdateTask={task=>moveBoardTask.mutate(task)} onLoadMore={loadMoreOverviewTasks} onCreateTask={createOverviewTask} userName={user?.full_name||user?.email||'there'} workspaceName={activeWorkspace?.name||"Workspace"} workspaceRole="Overview" renderTask={renderTask}/>
  }
  return <>{user?.id&&inboxAvailable&&page!=='inbox'&&<TaskPushControl userId={user.id} showControl={false}/>}<div data-personal-accent={preferences.accent} className={`workboard-app ${page==='teams'?'teams-shell':''} ${collapsed?'rail-collapsed':''} ${mobileNavOpen?'mobile-nav-open':''} ${darkMode?'dark':''}`} style={priorityColorStyle}><aside className="app-rail"
    onPointerDown={event=>{if(!window.matchMedia?.(mobileRailQuery).matches && event.pointerType==='touch'&&(event.target as Element).closest('[data-rail-section]')){suppressRailClick.current=false;railSwipe.current={pointer:event.pointerId,x:event.clientX,y:event.clientY,moved:false}}}}
    onPointerMove={event=>{
      const swipe=railSwipe.current
      if(event.pointerType!=='touch'||!swipe||swipe.pointer!==event.pointerId)return
      if(!swipe.moved&&Math.abs(event.clientX-swipe.x)+Math.abs(event.clientY-swipe.y)<12)return
      swipe.moved=true
      const target=document.elementFromPoint(event.clientX,event.clientY)?.closest<HTMLElement>('[data-rail-section]')
      if(target&&event.currentTarget.contains(target)){
        previewRail(target.dataset.railSection as PrimarySection)
        setMobileNavOpen(true)
      }
    }}
    onPointerUp={event=>{if(railSwipe.current?.pointer===event.pointerId){suppressRailClick.current=railSwipe.current.moved;railSwipe.current=null;window.setTimeout(()=>{suppressRailClick.current=false},400)}}}
    onPointerCancel={()=>{railSwipe.current=null}}
    onClickCapture={event=>{if(suppressRailClick.current){event.preventDefault();event.stopPropagation();suppressRailClick.current=false}}}><button type="button" className="rail-logo rail-sidebar-toggle" aria-label={collapsed?"Expand Home sidebar":"Collapse workspace sidebar"} aria-expanded={!collapsed || mobileNavOpen} aria-controls="workspace-side-navigation" onClick={()=>{if(window.matchMedia?.(workspaceDrawerQuery).matches){setMobileNavOpen(open=>!open)}else toggleSidebar()}}>W</button><button type="button" className="rail-item mobile-nav-toggle" aria-controls="workspace-side-navigation" aria-label={mobileNavOpen?"Close workspace navigation":"Open workspace navigation"} aria-expanded={mobileNavOpen} onClick={()=>setMobileNavOpen(open=>!open)}><Menu size={19}/><span>Menu</span></button><button className={`rail-item ${sidebarSection==='home'?'active':''}`} title="Home" data-rail-section="home" onPointerEnter={event=>{if(event.pointerType==='mouse'||event.pointerType==='pen')previewRail('home')}} aria-pressed={sidebarSection==='home'} aria-controls="workspace-side-navigation" onClick={()=>{if(collapsed&&!window.matchMedia?.(workspaceDrawerQuery).matches)updatePreferences({sidebarCollapsed:false});setRailSection({section:'home',locationKey:location.key});setMoreMenuOpen(false);if(window.matchMedia?.(workspaceDrawerQuery).matches)setMobileNavOpen(true);if(dialog?.kind==='task'||sidebarSection!=='home'||!collapsed)navigate('/workspace/')}}><Home size={19}/><span>Home</span></button>{primarySections.filter(({key})=>scopedWorkspace?key==='spaces':(!teamOnly||key==='teams'||key==='more')&&(key==='planner'?['planner','projects','meetings','my-tasks'].some(navAllowed):key==='teams'?(['teams','members'].some(navAllowed)||showPerformanceLink):navAllowed(key))).map(({key,label,icon:Icon})=><button key={key} className={`rail-item ${sidebarSection===key?'active':''}`} title={label} aria-label={label} data-rail-section={key} onPointerEnter={event=>{if(event.pointerType==='mouse'||event.pointerType==='pen')previewRail(key)}} aria-pressed={sidebarSection===key} aria-controls="workspace-side-navigation" onClick={()=>{if(collapsed&&!window.matchMedia?.(workspaceDrawerQuery).matches)updatePreferences({sidebarCollapsed:false});setRailSection({section:key,locationKey:location.key});setMoreMenuOpen(false);if(window.matchMedia?.(workspaceDrawerQuery).matches)setMobileNavOpen(true);if(key==='spaces')navigate('/workspace/spaces');else if(key==='teams'){const first=(teamOnly?['teams','delivery-insights']:['members','teams','delivery-insights']).find(route=>route==='delivery-insights'?showPerformanceLink:navAllowed(route));if(first)navigate(first==='members'?'/workspace/teams?view=members':'/workspace/'+first)}else if(key==='connectors')navigate('/workspace/connectors',{state:{backgroundLocation:location}});else if(key==='planner'){const first=['planner','projects','meetings','my-tasks'].find(navAllowed);if(first)navigate('/workspace/'+first)}else if(key==='more'){if(teamOnly)navigate('/workspace/settings?section=personal')}else if(key==='chat'){setMobileNavOpen(false);navigate('/workspace/chat')}else if(key==='docs'){setMobileNavOpen(false);navigate('/workspace/docs')}}}><Icon size={19}/><span>{label}</span></button>)}<div className="rail-spacer"/><button className="rail-item" title="Help" onClick={()=>toast('Help & support: Home includes Overview, Dashboard & reporting, Inbox, Replies, Assigned Comments, Posts, Meetings, and My Tasks.')}><CircleHelp size={19}/><span>Help</span></button></aside>{!teamOnly&&navAllowed('more')&&moreMenuOpen&&<div className="more-apps-popover" role="dialog" aria-label="More workspace apps"><button className="more-apps-close" aria-label="Close more apps" onClick={()=>setMoreMenuOpen(false)}>×</button><div className="more-apps-grid">{[{label:'Dashboards',icon:Activity},{label:'Whiteboards',icon:Layers3},{label:'Forms',icon:Check},{label:'Sheets',icon:CalendarDays},{label:'Clips',icon:Video},{label:'Goals',icon:Check},{label:'Timesheets',icon:CalendarDays},{label:'Apps',icon:Link2}].map(({label,icon:Icon})=><button key={label} onClick={()=>{setMoreMenuOpen(false);if(label==='Apps')navigate('/workspace/connectors',{state:{backgroundLocation:location}});else toast(`${label} will be available in a later module.`)}}><span><Icon size={19}/></span>{label}</button>)}</div><button type="button" className="more-customize" onClick={()=>void openWorkdayInstall()}><Download size={15} aria-hidden="true"/> Download app</button><button className="more-customize" onClick={()=>{setMoreMenuOpen(false);navigate('/workspace/settings?section=personal')}}><Settings size={15}/> Customize navigation</button></div>}<WorkdayInstallHelp dialogRef={installHelp}/><aside className="home-nav" id="workspace-side-navigation"><div className="nav-brand"><div><b>{sidebarSection==='home'?'Home':primarySections.find(item=>item.key===sidebarSection)?.label||'Home'}</b><button aria-label="Collapse Home sidebar" onClick={()=>{if(window.matchMedia?.(workspaceDrawerQuery).matches)setMobileNavOpen(false);else toggleSidebar()}}><ChevronLeft size={16}/></button></div></div>{sidebarSection==='home'?<>
<nav className="home-nav-groups" aria-label="Home navigation">
  {[
    {title:'Work',keys:['overview','my-tasks','meetings','dashboard']},
    {title:'Communicate',keys:['inbox','replies','assigned-comments','posts']},
  ].filter(group=>!teamOnly||group.title==='Work'||group.title==='Communicate').map(group=><details key={group.title} className="home-nav-section" open>
    <summary>{group.title}<ChevronDown size={14} aria-hidden="true"/></summary>
    <div>{group.keys.filter(key=>navAllowed(key)&&(inboxAvailable||key!=='inbox')&&(!teamOnly||['overview','my-tasks','inbox'].includes(key))).map(key=>pages.find(item=>item.key===key)!).map(({key,label,icon:Icon})=><Link key={key} className={'home-nav-link'+(page===key?' selected':'')} aria-current={page===key?'page':undefined} to={key==='overview'?'/workspace/':'/workspace/'+key} onClick={()=>setMobileNavOpen(false)}><Icon size={17}/><span>{label}</span></Link>)}
    {group.title==='Communicate'&&!teamOnly&&navAllowed('chat')&&<Link className="home-nav-link" to="/workspace/chat" onClick={()=>setMobileNavOpen(false)}><MessageSquare size={17}/><span>Chat &amp; channels</span></Link>}</div>
  </details>)}
  {navAllowed('task-shortcuts')&&navAllowed('my-tasks')&&<details className="home-nav-section"><summary>Task shortcuts<ChevronDown size={14} aria-hidden="true"/></summary><div className="task-shortcuts"><Link to="/workspace/my-tasks?view=all&amp;filter=assigned" onClick={()=>setMobileNavOpen(false)}>Assigned to me</Link><Link to="/workspace/my-tasks?view=all&amp;filter=today" onClick={()=>setMobileNavOpen(false)}>Today &amp; Overdue</Link><Link to="/workspace/my-tasks?view=all&amp;filter=personal" onClick={()=>setMobileNavOpen(false)}>Personal List</Link></div></details>}
  {!teamOnly&&<details className="home-nav-section"><summary>Tools<ChevronDown size={14} aria-hidden="true"/></summary><div>
    <button className="home-nav-link" onClick={()=>toast('Skills will be available in a later module.')}>Skills</button>
    <button className="home-nav-link" onClick={()=>toast('Artifacts will be available in a later module.')}>Artifacts</button>
    <button className="home-nav-link" onClick={()=>toast('AI features are planned for a later module.')}>AI tools</button>
    <Link className="home-nav-link" to="/workspace/spaces" onClick={()=>setMobileNavOpen(false)}><Layers3 size={17}/><span>Browse Spaces</span></Link>
  </div></details>}
</nav>
</>:sidebarSection==='spaces'?<>
<div className="sidebar-section-intro"><span>YOUR WORKSPACE</span></div><nav aria-label="Spaces navigation"><Link className={`home-nav-link ${page==='spaces'&&!location.search.includes('browse=')?'selected':''}`} to="/workspace/spaces" onClick={()=>setMobileNavOpen(false)}><Layers3 size={17}/><span>All spaces</span></Link><Link className="home-nav-link" to={workHubHref(activeWorkspaceId,'portfolios')} onClick={()=>setMobileNavOpen(false)}><Bookmark size={17}/><span>Portfolios</span></Link>{!scopedWorkspace&&navAllowed('projects')&&<Link className="home-nav-link" to={workHubHref(activeWorkspaceId,'projects')} onClick={()=>setMobileNavOpen(false)}><Layers3 size={17}/><span>Projects</span></Link>}{navAllowed('my-tasks')&&<Link className={`home-nav-link ${page==='my-tasks'?'selected':''}`} to="/workspace/my-tasks?view=all" onClick={()=>setMobileNavOpen(false)}><Check size={17}/><span>All tasks</span></Link>}</nav><div className="nav-group"><b>QUICK ACTIONS</b><button onClick={()=>{navigate('/workspace/spaces');setMobileNavOpen(false)}}><Plus size={14}/> Browse spaces</button></div>
</>:sidebarSection==='teams'?<>
<div className="sidebar-section-intro"><span>PEOPLE &amp; TEAMS</span></div><nav aria-label="Teams navigation">{!teamOnly&&navAllowed('members')&&<Link className={`home-nav-link ${page==='members'?'selected':''}`} to="/workspace/members" onClick={()=>setMobileNavOpen(false)}><Users size={17}/><span>All Members</span></Link>}{navAllowed('teams')&&<Link className={`home-nav-link ${page==='teams'?'selected':''}`} to="/workspace/teams" onClick={()=>setMobileNavOpen(false)}><Users size={17}/><span>{teamOnly?'My teams':'All teams'}</span></Link>}{showPerformanceLink&&<Link className={"home-nav-link"+(page==='delivery-insights'?' selected':'')} aria-current={page==='delivery-insights'?'page':undefined} to="/workspace/delivery-insights" onClick={()=>setMobileNavOpen(false)}><BarChart3 size={17}/><span>Performance Insights</span></Link>}</nav>
</>:sidebarSection==='planner'?<>
<div className="sidebar-section-intro"><span>PLAN YOUR WORK</span><p>Review deadlines and keep work moving.</p></div><nav aria-label="Planner navigation">{navAllowed('projects')&&<Link className={"home-nav-link"+(page==="projects"?" selected":"")} to="/workspace/projects" onClick={()=>setMobileNavOpen(false)}><Layers3 size={17}/><span>Projects</span></Link>}{navAllowed('planner')&&<Link className={"home-nav-link"+(page==="planner"?" selected":"")} to="/workspace/planner" onClick={()=>setMobileNavOpen(false)}><CalendarDays size={17}/><span>My plan</span></Link>}{navAllowed('my-tasks')&&<Link className="home-nav-link" to="/workspace/my-tasks?view=all" onClick={()=>setMobileNavOpen(false)}><Check size={17}/><span>All tasks</span></Link>}{navAllowed('my-tasks')&&<Link className="home-nav-link" to="/workspace/my-tasks?view=all&amp;filter=today" onClick={()=>setMobileNavOpen(false)}><CalendarDays size={17}/><span>Today &amp; overdue</span></Link>}{navAllowed('my-tasks')&&<Link className="home-nav-link" to="/workspace/my-tasks?view=all&amp;filter=assigned" onClick={()=>setMobileNavOpen(false)}><Users size={17}/><span>Assigned to me</span></Link>}{navAllowed('meetings')&&<Link className="home-nav-link" to="/workspace/meetings" onClick={()=>setMobileNavOpen(false)}><CalendarDays size={17}/><span>Meetings</span></Link>}</nav>
</>:sidebarSection==='chat'?<>
<div className="sidebar-section-intro"><span>MESSAGES</span><p>Workspace channels, team rooms, task conversations and direct messages.</p></div><nav aria-label="Chat navigation"><Link className={`home-nav-link ${page==='chat'?'selected':''}`} to="/workspace/chat" onClick={()=>setMobileNavOpen(false)}><MessageSquare size={17}/><span>Open chat</span></Link><button className="home-nav-link" onClick={()=>navigate('/workspace/chat?new=channel')}><Plus size={17}/><span>Create channel</span></button><button className="home-nav-link" onClick={()=>navigate('/workspace/chat?new=dm')}><Users size={17}/><span>Start direct message</span></button></nav>
</>:sidebarSection==='ai'?<>
<div className="sidebar-section-intro"><span>WORKBOARD AI</span><p>AI tools for finding, summarizing, and creating work.</p></div><button className="sidebar-feature-card" onClick={()=>toast('AI features are planned for a later module.')}><Sparkles size={18}/><span><b>Ask, Build, Create</b><small>Start a new AI chat</small></span><Plus size={15}/></button>
</>:sidebarSection==='connectors'?<>
<div className="sidebar-section-intro"><span>CONNECTED APPS</span><p>Link your meeting and calendar providers.</p></div><nav aria-label="Connectors navigation"><Link className="home-nav-link selected" to="/workspace/connectors" state={{backgroundLocation:location}} onClick={()=>setMobileNavOpen(false)}><Link2 size={17}/><span>Manage connectors</span></Link>{navAllowed('meetings')&&<Link className="home-nav-link" to="/workspace/meetings" onClick={()=>setMobileNavOpen(false)}><CalendarDays size={17}/><span>Meetings &amp; MOM</span></Link>}</nav><div className="nav-group"><b>AVAILABLE</b><span className="channel-placeholder">Microsoft Teams</span><span className="channel-placeholder">Zoom</span><span className="channel-placeholder">Google · Coming soon</span></div>
</>:sidebarSection==='docs'?<>
<div className="sidebar-section-intro"><span>WORKSPACE FILES</span></div><nav aria-label="Docs navigation"><Link className={"home-nav-link"+(page==='docs'?' selected':'')} aria-current={page==='docs'?'page':undefined} to="/workspace/docs" onClick={()=>setMobileNavOpen(false)}><FileText size={17}/><span>All files</span></Link></nav>
</>:<>
<div className="sidebar-section-intro"><span>MORE TOOLS</span></div><nav aria-label="More navigation">{(!moreMenuOpen||teamOnly)&&<button type="button" className="home-nav-link" onClick={()=>void openWorkdayInstall()}><Download size={17} aria-hidden="true"/><span>Download app</span></button>}<button className="home-nav-link" onClick={()=>{navigate('/workspace/settings?section=personal');setMobileNavOpen(false)}}><Settings size={17}/><span>Settings</span></button>{canUseApiDocs&&<Link className={`home-nav-link ${page==='api-docs'?'selected':''}`} aria-current={page==='api-docs'?'page':undefined} to="/workspace/api-docs" onClick={()=>{setMoreMenuOpen(false);setMobileNavOpen(false)}}><FileText size={17}/><span>API Docs</span></Link>}{!teamOnly&&<button type="button" className="home-nav-link" aria-expanded={moreMenuOpen} onClick={()=>setMoreMenuOpen(open=>!open)}><Layers3 size={17}/><span>Browse apps</span></button>}<button className="home-nav-link" onClick={()=>toast('Help & support: use Home navigation to open each workspace section.')}><CircleHelp size={17}/><span>Help &amp; support</span></button></nav>
</>}
<div className="nav-bottom">{navAllowed('settings')&&<button onClick={()=>navigate('/workspace/settings?section=personal')}><Settings size={16}/> Settings</button>}<button onClick={()=>toast('Help & support: use the Home navigation to open each workspace section.') }><CircleHelp size={16}/> Help &amp; support</button><button aria-label="Sign out" onClick={()=>void signOut()}><span className="user-avatar">{initials}</span><span><b>{user?.full_name}</b><small>Sign out</small></span><LogOut size={15}/></button></div></aside>{mobileNavOpen&&<button className="mobile-nav-backdrop" aria-label="Close workspace navigation" onClick={()=>setMobileNavOpen(false)}/>}<main className="home-main"><WorkspaceTopbar
  workspaces={workspaces.data||[]} workspaceId={activeWorkspace?.id||''} onWorkspaceChange={switchWorkspaceFromMenu}
  onCreateWorkspace={openWorkspaceCreator}
  user={user} initials={initials} onOpenSearchResult={openSearchResult}
  teamOnly={teamOnly||scopedWorkspace} inboxAvailable={inboxAvailable&&navAllowed('inbox')}
  createTaskAvailable={mayCreate} settingsVisible={navAllowed('settings')}
  onCreateTask={()=>openTaskCreator()} hasUnread={Boolean(primaryInbox.data?.some(item=>!item.is_read))}
  notificationDot={preferences.notificationDot} darkMode={darkMode} onToggleTheme={()=>updatePreferences({theme:darkMode?'light':'dark'})}
  onSignOut={()=>void signOut()}
/><section className={`home-content ${page==='my-tasks'?'task-page':page==='spaces'?'hierarchy-page':''} ${page==='teams'?'teams-content':''}`} >{page==='profile'?content():workspaces.isLoading?<div className="home-empty" role="status" aria-busy="true"><b>Loading your workspaces…</b></div>:workspaces.isError?<div className="home-empty workspace-load-error" role="alert"><b>Your workspaces could not be loaded.</b><button onClick={()=>void workspaces.refetch()}>Retry</button></div>:!workspaces.data?.length?<div className="home-empty"><b>No workspace is available yet.</b><p>Create a workspace to begin.</p><button className="home-primary" onClick={openWorkspaceCreator}><Plus size={15}/> Create workspace</button></div>:!workspaceReady?<div className="home-empty" role="status" aria-busy="true"><b>Opening your workspace…</b></div>:content()}</section></main>{!teamOnly&&taskCreatorOpen&&draftWorkspace&&<TaskCreateDialog
      workspace={draftWorkspace.name}
      portfolio={taskCreatePortfolio?.name}
      project={taskProject?.name}
      parentTitle={subtaskParent?.title}
      busy={createTask.isPending}
      canSubmit={canCreateTask}
      onClose={()=>{if(!createTask.isPending)setTaskCreatorOpen(false)}}
      onSubmit={event=>{event.preventDefault();if(canCreateTask){setTaskCreateError('');createTask.mutate()}}}
      feedback={<>
        {taskNeedsReviewer&&<p className="task-create-feedback" role="status">Select at least one reviewer or choose No review.</p>}
        {taskTeamId&&creationTeamMembers.isError&&<p className="task-create-feedback" role="alert">Could not load team members. <button type="button" onClick={()=>void creationTeamMembers.refetch()}>Retry</button></p>}
        {taskCreatePortfolio&&portfolioStatuses.isError&&<p className="task-create-feedback" role="alert">Could not load portfolio statuses. <button type="button" onClick={()=>void portfolioStatuses.refetch()}>Retry</button></p>}
        {taskCreateError&&<p className="task-create-feedback" role="alert">{taskCreateError}</p>}
      </>}
    >
      {!subtaskParent&&!taskCreatePortfolio&&<>
        <label className="task-create-field"><span>Workspace</span><select value={draftWorkspaceId} onChange={event=>{
          const id=event.target.value
          if(!writableTaskWorkspaces.some(workspace=>workspace.id===id))return
          setTaskCreateWorkspaceId(id);setTaskProjectListId('');clearDestinationPeople()
        }}>{writableTaskWorkspaces.map(workspace=><option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}</select></label>
        {mayChooseProject&&<label className="task-create-field"><span>Project <small>Optional</small></span><select aria-label="Project" value={taskProjectId} onChange={event=>{
          setTaskProjectId(event.target.value);setTaskProjectListId('');clearDestinationPeople()
        }}>
          <option value="">Workspace only</option>
          {(taskProjects.data||[]).map(project=><option key={project.id} value={project.id}>{project.name}</option>)}
        </select></label>}
        {mayChooseProject&&taskProjects.isPending&&<small className="task-create-wide task-create-helper" role="status">Loading projects.</small>}
        {mayChooseProject&&taskProjects.isError&&<p className="task-create-wide task-create-feedback" role="alert">Could not load projects. You can still create a workspace task. <button type="button" onClick={()=>void taskProjects.refetch()}>Retry</button></p>}
        {crossWorkspaceProject&&<small className="task-create-wide task-create-helper">The task will live in the selected workspace and be linked in this project. The link does not give anyone extra access.</small>}
        {taskProjectId&&!crossWorkspaceProject&&(writableProjectLists.length>1?<label className="task-create-field task-create-wide"><span>Project list</span>
          <select value={taskProjectList?.id||''} onChange={event=>{setTaskProjectListId(event.target.value);clearDestinationPeople()}}>
            <option value="">Choose a list</option>{writableProjectLists.map(list=><option key={list.id} value={list.id}>{list.name}</option>)}
          </select></label>:taskProjectList?<small className="task-create-wide task-create-helper">Project list: {taskProjectList.name}</small>:taskProjectOptions.isError?
          <p className="task-create-wide task-create-feedback" role="alert">Could not load project lists. <button type="button" onClick={()=>void taskProjectOptions.refetch()}>Retry</button></p>
          :<small className="task-create-wide task-create-helper" role="status">{taskProjectOptions.isPending?'Loading project lists.':'No writable lists are available for this project.'}</small>)}
      </>}
      <div className="task-create-identity task-create-wide">
        <label className="task-create-field"><span>Task type</span><select value={taskType} onChange={e=>setTaskType(e.target.value as NonNullable<Task['task_type']>)}><option value="TASK">Task</option><option value="MILESTONE">Milestone</option><option value="FORM_RESPONSE">Form response</option><option value="MEETING_NOTE">Meeting note</option></select></label>
        <label className="task-create-field"><span>Task name <small aria-hidden="true">*</small></span><input required maxLength={240} data-task-autofocus placeholder="Task name" value={taskTitle} onChange={e=>setTaskTitle(e.target.value)}/></label>
      </div>
      <label className="task-create-field task-create-wide"><span>Description <small>Optional</small></span><textarea rows={2} placeholder="Add context or instructions" value={taskDescription} onChange={e=>setTaskDescription(e.target.value)} /></label>
      <TaskAttachmentPicker files={taskAttachments} onChange={setTaskAttachments}/>
        <section className="task-create-wide task-create-checkpoints" aria-label="Checkpoints">
          <div className="task-create-checkpoints-heading"><strong>Checkpoints <small>Optional</small></strong>
            <button type="button" disabled={taskCheckpoints.length >= 100} onClick={() => addTaskCheckpoint()}><Plus size={14} aria-hidden="true"/> Add checkpoint</button>
          </div>
          <p>{checkpointTitles.length ? checkpointTitles.length + ' planned. The checkpoints share 100% of work progress.' : 'Break the task into steps. Each completed checkpoint counts toward work progress.'}</p>
          {taskCheckpoints.map((checkpoint,index) => <div className="task-create-checkpoint-row" key={checkpoint.id}>
            <input aria-label={"Checkpoint " + (index+1)} maxLength={180} placeholder="e.g. Review requirements" value={checkpoint.title}
              ref={node => {
                if (node && focusCheckpoint.current === checkpoint.id) {
                  focusCheckpoint.current = null
                  node.focus()
                }
              }}
              onKeyDown={event => {
                if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
                event.preventDefault()
                if (!event.repeat && checkpoint.title.trim()) addTaskCheckpoint(index+1)
              }}
              onChange={event => { const title = event.target.value; setTaskCheckpoints(items => items.map(item => item.id === checkpoint.id ? { ...item, title } : item)) }}/>
            <button type="button" aria-label={"Add checkpoint after " + (index+1)} title="Add checkpoint below"
              disabled={taskCheckpoints.length >= 100} onClick={() => addTaskCheckpoint(index+1)}><Plus size={14} aria-hidden="true"/></button>
            <button type="button" aria-label={"Remove checkpoint " + (index+1)} title="Remove checkpoint"
              onClick={() => setTaskCheckpoints(items => items.filter(item => item.id !== checkpoint.id))}><Trash2 size={14} aria-hidden="true"/></button>
          </div>)}
        </section>
      <label className="task-create-field"><span>Team</span><select aria-label="Team" value={taskTeamId} onChange={e=>{setTaskTeamId(e.target.value);setTaskAssigneeIds([]);setTaskReviewerIds([]);setAssignToMe(false);setTaskAccountableId("")}}><option value="">No team</option>{(draftTeams.data||[]).filter(team=>team.is_active!==false).map(team=><option key={team.id} value={team.id}>{team.name}</option>)}</select><small className="task-create-helper">{taskProjectId&&!crossWorkspaceProject?'Project access determines who can be assigned. A selected team narrows that list.':taskTeamId?'Only active members of this team can be assigned or selected as reviewers.':'Assignees and reviewers can be selected from active workspace members.'}</small></label>
      <label className="task-create-field"><span>Status</span><select value={listDestination?portfolioStatus||'':taskCreateStatus} disabled={listDestination&&!portfolioOptions.length} onChange={e=>setTaskCreateStatus(e.target.value)}>{listDestination&&!portfolioOptions.length&&<option value="">{portfolioStatuses.isPending?'Loading statuses…':'Default status'}</option>}{draftStatusOptions.map(status=><option key={status.code} value={status.code}>{status.name}</option>)}</select></label>
      <label className="task-create-field task-create-wide"><span>Schedule</span>
        <select value={scheduleFromStart?'business':'fixed'} onChange={e=>{
          const enabled=e.target.value==='business'
          setScheduleFromStart(enabled)
          if(enabled&&!plannedStart)setPlannedStart(creationToday||'')
        }}><option value="fixed">Fixed due date</option><option value="business">Business days from start</option></select>
      </label>
      {scheduleFromStart ? <>
        <label className="task-create-field"><span>Planned start date</span><input type="date" required value={plannedStart} onChange={e=>setPlannedStart(e.target.value)}/></label>
        <label className="task-create-field"><span>Business days</span><input type="number" min="1" max="365" step="1" required value={businessDays} onChange={e=>setBusinessDays(e.target.value)}/></label>
        <div className="task-create-wide task-create-helper" role="status">
          {workdayPlan.hours!==null ? <><strong>Planned work: {new Intl.NumberFormat(undefined,{maximumFractionDigits:2}).format(workdayPlan.hours)} hours</strong><br/>Planned due date: <time dateTime={workdayPlan.due}>{new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeZone:'UTC'}).format(new Date(workdayPlan.due+'T00:00:00Z'))}</time><br/></> : null}
          {workdayPlan.offDays.length?('Days off: '+workdayPlan.offDays.join(', ')+'. '):null}Workspace holidays also do not count. The deadline is recalculated once, when an assigned task first enters In Progress.
        </div>
      </> : <>
      <label className="task-create-field"><span>Due date</span><input type="date" value={taskDue} onInput={e=>setTaskDue(e.currentTarget.value)} onChange={e=>setTaskDue(e.target.value)}/></label>
      <label className="task-create-field"><span>Estimate (hours)</span>
        <input type="number" min="0" step="any" placeholder="Hours" value={estimateHours} onChange={e=>setTaskEstimate(e.target.value)} onBlur={()=>{if(taskEstimate==='')setTaskEstimate(null)}} aria-describedby="task-estimate-note"/>
      </label>
      <small className="task-create-wide task-create-helper task-create-estimate-note" id="task-estimate-note">
        {taskEstimate ? 'Manual estimate. Clear it to go back to automatic.'
          : subtaskParent&&taskDue===parentDue ? 'Due date inherited from the parent. Enter an estimate for this subtask.'
            : estimateDays ? `Automatic: ${estimateDays} ${estimateDays===1?'day':'days'} x 8 hours, from today through the due date.`
            : taskDue ? 'Past due dates do not set an automatic estimate. You can enter hours manually.'
              : 'Choose a due date to estimate 8 hours per day, starting today.'}
      </small>
      </>}
      <label className="task-create-field"><span>Priority</span><select value={taskPriority} onChange={e=>setTaskPriority(e.target.value as Task['priority'])}><option value="URGENT">Urgent</option><option value="HIGH">High</option><option value="NORMAL">Normal</option><option value="LOW">Low</option></select></label>
      <details ref={creationAssigneePicker} className="task-create-options task-create-assignees" onKeyDown={event=>{
        if(event.key==='Escape'&&event.currentTarget.open){event.preventDefault();event.stopPropagation();dismissCreationAssignees(true)}
      }}>
        <summary><span>Assignees · {creationAssigneeNames.join(', ')||'None'}</span><ChevronDown size={15} aria-hidden="true"/></summary>
        <div className="task-create-checks" role="group" aria-label="Task assignees">
          {eligibleCreationAssignees.map(member=><label key={member.user_id}>
            <input type="checkbox" checked={taskSelectedIds.includes(member.user_id)} disabled={assignToMe&&member.user_id===user?.id}
              onChange={()=>{setTaskAssigneeIds(ids=>ids.includes(member.user_id)?ids.filter(id=>id!==member.user_id):[...ids,member.user_id]);dismissCreationAssignees(true)}}/>
            <span>{member.full_name||member.email}</span>
          </label>)}
          {eligibleCreationAssignees.length!==taskCreateMembers.length&&<small>People above you in this reporting line cannot be assigned tasks.</small>}
          {!taskCreateMembers.length&&<small>{taskTeamId?(creationTeamMembers.isLoading?'Loading team members.':'No active members in this team yet.'):'No active workspace members.'}</small>}
        </div>
      </details>
      <label className="task-create-self"><input type="checkbox" checked={assignToMe} disabled={Boolean(taskTeamId||(taskProjectId&&!crossWorkspaceProject))&&!currentUserInCreationTeam}
          onChange={e=>{setAssignToMe(e.target.checked);if(user?.id)setTaskAssigneeIds(ids=>ids.filter(id=>id!==user.id))}}/> Assign to me</label>
      {taskSelectedIds.length>0&&<label className="task-create-field task-create-wide">
        <span>Accountable person {!sharedTaskManager&&<small>Required for this assignment</small>}</span>
        <select aria-label="Accountable person" value={taskAccountableId} onChange={e=>setTaskAccountableId(e.target.value)}>
          <option value="">{creationManagerName?creationManagerName+' (automatic)':'Choose an active workspace member'}</option>
          {activeCreationMembers.map(member=><option key={member.user_id} value={member.user_id}>{member.full_name||member.email}</option>)}
        </select>
        <small className="task-create-helper" aria-live="polite">
          {taskAccountableId?'Manual override':creationManagerName?<>Filled from the reporting hierarchy: <strong>{creationManagerName}</strong></>
            :taskSelectedIds.length===1?'This assignee has no active human reporting manager. Choose an accountable person or set their manager in Teams.'
              :'These assignees do not share an active reporting manager. Choose an accountable person.'}
        </small>
      </label>}
      {canConfigureTaskWatchers&&<TaskWatcherPicker key={draftWorkspaceId+'-'+(subtaskParent?.id||watcherPortfolioId||'workspace')} data={watcherOptions.data} overrides={taskWatcherOverrides} onChange={setTaskWatcherOverrides} loading={watcherOptions.isPending} error={watcherOptions.isError} retry={()=>void watcherOptions.refetch()}/>}
      <details className="task-create-options task-create-wide">
        <summary><span>Dependencies · {taskDependencies.length||'None'}</span><ChevronDown size={15} aria-hidden="true"/></summary>
        <div className="task-create-checks" role="group" aria-label="Tasks this depends on">
          {draftDependencies.map(task=><label key={task.id}><input type="checkbox" checked={taskDependencies.includes(task.id)}
            onChange={()=>setTaskDependencies(ids=>ids.includes(task.id)?ids.filter(id=>id!==task.id):[...ids,task.id])}/>{task.title}</label>)}
          {!draftDependencies.length&&<small>{draftDepsLoading?'Loading tasks…':'No tasks available to link.'}</small>}
        </div>
      </details>
      <details className="task-create-options task-create-wide">
        <summary><span>More options</span><ChevronDown size={15} aria-hidden="true"/></summary>
        <div className="task-create-advanced-grid">
          <label className="task-create-field task-create-wide"><span>Tags</span><input placeholder="Tags, comma separated" value={taskTags} onChange={e=>setTaskTags(e.target.value)}/></label>
          <label className="task-create-field task-create-wide"><span>Checklist items</span><textarea placeholder="Checklist (one item per line)" value={taskChecklist} onChange={e=>setTaskChecklist(e.target.value)}/></label>
          <label className="task-create-field"><span>Review policy</span><select value={taskReviewPolicy} onChange={e=>setTaskReviewPolicy(e.target.value as NonNullable<Task['review_policy']>)}><option value="NONE">No review</option><option value="ANY">Any reviewer</option><option value="ALL">All reviewers</option></select></label>
          <details className="task-create-options"><summary><span>Reviewers · {taskReviewerIds.length||'None'}</span><ChevronDown size={15} aria-hidden="true"/></summary><div className="task-create-checks" role="group" aria-label="Task reviewers">{taskCreateMembers.map(member=><label key={member.user_id}><input type="checkbox" checked={taskReviewerIds.includes(member.user_id)} onChange={()=>setTaskReviewerIds(ids=>ids.includes(member.user_id)?ids.filter(id=>id!==member.user_id):[...ids,member.user_id])}/><span>{member.full_name||member.email}</span></label>)}{!taskCreateMembers.length&&<small>{taskTeamId?(creationTeamMembers.isLoading?'Loading team members.':'No active members in this team yet.'):'No active workspace members.'}</small>}</div></details>
        </div>
      </details>
    </TaskCreateDialog>}{activeWorkspace&&user?.id&&page!=='chat'&&!teamOnly&&!scopedWorkspace&&navAllowed('chat')&&<FloatingChat key={activeWorkspace.id+':'+user.id} workspaceId={activeWorkspace.id} currentUserId={user.id}/>}</div>{connectorOverlay&&featurePageAllowed&&activeWorkspace&&!teamOnly&&<ConnectorsPage workspaceId={activeWorkspace.id} onClose={()=>{if(backgroundPath)navigate(-1);else navigate('/workspace/')}}/>}{isSearchTask&&linkedTaskId&&(!showSearchTask||searchTask.isPending)&&<div className="home-modal-backdrop"><section className="home-modal" role="dialog" aria-modal="true" aria-label="Opening task"><h2>Opening task</h2><div role="status">Loading task details…</div><button type="button" onClick={closeTaskDialog}>Cancel</button></section></div>}{(teamOnly||scopedWorkspace)&&dialog?.kind==='task'&&dialog.task&&<DeveloperTaskDetails task={dialog.task} dark={darkMode} blockerWorkspaceId={scopedWorkspace?undefined:activeWorkspaceId} initialBlockerId={dialog.initialBlockerId} onBlockerDate={(due_at,schedule_buffer_days)=>{setDialog(current=>current?.task?.id===dialog.task?.id&&current?.task?{...current,task:{...current.task,due_at,schedule_buffer_days}}:current);void refresh()}} onClose={closeTaskDialog} busy={changeDeveloperStatus.isPending} onStatusChange={teamOnly&&!scopedWorkspace&&dialog.task.can_update_assigned_status?status=>changeDeveloperStatus.mutate({task:dialog.task!,status,workspaceId:activeWorkspaceId}):undefined}/>}{!teamOnly&&!scopedWorkspace&&dialog?.kind==='task'&&dialog.task&&<TaskDetailsWorkspace canDeleteTasks={Boolean(activeWorkspace&&featureAllowed(activeWorkspace,'delete_tasks'))} initialBlockerId={dialog.initialBlockerId} assignOnOpen={dialog.assignOnOpen} canManageCollaboration={Boolean(activeWorkspace?.effective_permissions?.manage_tasks || activeWorkspace?.role==='OWNER' || activeWorkspace?.role==='ADMIN')} task={dialog.task} workspaceId={activeWorkspaceId} currentUserId={user?.id||''} teams={workspaceTeams.data||[]} members={workspaceMembers.data?.filter(member=>member.state==='ACTIVE')||[]} candidates={tasks.data||overviewTasks.data?.results||[]} onNeedCandidates={()=>setCandidateWorkspace(activeWorkspaceId)} statuses={statuses.data||[]} workdayMinutes={workdayMinutes} sidebarCollapsed={collapsed} popup={page==="overview"||page==="my-tasks"||page==="inbox"} dark={darkMode} onClose={closeTaskDialog} onSaved={updated=>{publishTaskProgress(updated);setDialog(current=>current?.kind==='task'&&current.task?.id===updated.id?{...current,task:updated,title:updated.title}:current);void refresh()}} onBack={backFromTaskPreview} onOpenTask={openTaskFromPreview} onCreateSubtask={openSubtaskCreator} onRefresh={()=>void refresh()}/>}{dialog&&dialog.kind!=='task'&&<div className="home-modal-backdrop" role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget)setDialog(null)}}><section className="home-modal" role="dialog" aria-modal="true" aria-labelledby="home-modal-title"><h2 id="home-modal-title">{dialog.kind==='subtask'?'Add subtask':dialog.kind==='post'?'Edit post':dialog.kind==='comment'?'Add a comment':'Meeting notes'}</h2>{dialog.kind==='subtask'||dialog.kind==='post'?<input aria-label="Title" value={dialog.title} onChange={e=>setDialog({...dialog,title:e.target.value})} autoFocus/>:null}{dialog.kind==='post'||dialog.kind==='meeting'||dialog.kind==='comment'?<textarea aria-label={dialog.kind==='post'?'Post body':dialog.kind==='comment'?'Comment':'Meeting notes'} value={dialog.text} onChange={e=>setDialog({...dialog,text:e.target.value})} autoFocus={dialog.kind==='comment'}/>:null}<div><button onClick={()=>setDialog(null)}>Cancel</button><button className="home-primary" disabled={(dialog.kind==='meeting'&&!dialog.id)||((dialog.kind==='post'||dialog.kind==='comment')&&!dialog.text.trim())||(dialog.kind==='subtask'&&!dialog.title.trim())} onClick={()=>void saveDialog()}>{dialog.kind==='subtask'?'Add subtask':dialog.kind==='comment'?'Post comment':'Save'}</button></div></section></div>}{!teamOnly&&workspaceOpen&&<CreateWorkspaceDialog
      name={workspaceName} dark={darkMode} pending={createWorkspace.isPending}
      error={createWorkspace.isError ? getApiError(createWorkspace.error,'Could not create the workspace. Please try again.') : undefined}
      onChange={value=>{if(createWorkspace.isError)createWorkspace.reset();setWorkspaceName(value)}}
      onClose={()=>setWorkspaceOpen(false)} onCreate={()=>createWorkspace.mutate()}
    />}</>
}

function TaskToolbarMenu({ label, icon, children }: { label: string; icon: ReactNode; children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    const dismiss = (event: PointerEvent) => {
      const details = ref.current
      if (details?.open && event.target instanceof Node && !details.contains(event.target)) details.open = false
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [])
  return <details ref={ref} className="task-toolbar-popover" onKeyDown={event=>{
    if(event.key==='Escape'&&event.currentTarget.open){
      event.stopPropagation()
      event.currentTarget.open=false
      event.currentTarget.querySelector('summary')?.focus()
    }
  }}>
    <summary className="task-toolbar-action">{icon} {label} <ChevronDown size={13} aria-hidden="true"/></summary>
    <div className="task-toolbar-popover-body">{children}</div>
  </details>
}

function SavedTaskViews({workspaceId,configuration,onApply}:{workspaceId:string;configuration:WorkspaceSavedTaskView['configuration'];onApply:(configuration:WorkspaceSavedTaskView['configuration'])=>void}) {
  const qc=useQueryClient()
  const views=useQuery({queryKey:['workspace-saved-task-views',workspaceId],queryFn:()=>workspaceApi.savedTaskViews(workspaceId)})
  const [name,setName]=useState('')
  const save=useMutation({mutationFn:()=>workspaceApi.createSavedTaskView(workspaceId,name.trim(),configuration),onSuccess:async()=>{setName('');await qc.invalidateQueries({queryKey:['workspace-saved-task-views',workspaceId]});toast.success('Task view saved.')},onError:()=>toast.error('Could not save this task view.')})
  const remove=useMutation({mutationFn:(id:string)=>workspaceApi.deleteSavedTaskView(workspaceId,id),onSuccess:()=>qc.invalidateQueries({queryKey:['workspace-saved-task-views',workspaceId]}),onError:()=>toast.error('Could not delete this task view.')})
  return <TaskToolbarMenu label="Saved views" icon={<Bookmark size={15} aria-hidden="true"/>}>
    <div className="task-view-entries">
      {views.isLoading?<p role="status">Loading views…</p>:views.isError?<button className="task-views-retry" onClick={()=>void views.refetch()}>Could not load saved views. Retry</button>:views.data?.length?views.data.map(view=><div className="task-view-entry" key={view.id}>
        <button type="button" onClick={event=>{const menu=event.currentTarget.closest('details');if(menu){menu.open=false;menu.querySelector('summary')?.focus()}onApply(view.configuration)}}>{view.name}</button>
        <button type="button" aria-label={`Delete ${view.name}`} disabled={remove.isPending} onClick={()=>remove.mutate(view.id)}><Trash2 size={15} aria-hidden="true"/></button>
      </div>):<p>No saved views yet.</p>}
    </div>
    <form onSubmit={event=>{event.preventDefault();if(name.trim()&&!save.isPending)save.mutate()}}>
      <label htmlFor="saved-task-view-name">Save current view</label><input id="saved-task-view-name" maxLength={80} placeholder="View name" value={name} onChange={event=>setName(event.target.value)}/><button className="home-primary" disabled={!name.trim()||save.isPending}>{save.isPending?'Saving…':'Save view'}</button>
    </form>
  </TaskToolbarMenu>
}

function flattenTaskTree(tasks:Task[]):Task[]{const flattened:Task[]=[];const seen=new Set<string>();const visit=(items:Task[])=>items.forEach(task=>{if(seen.has(task.id))return;seen.add(task.id);flattened.push(task);visit(task.subtasks||[])});visit(tasks);return flattened}

function TaskRow({task,onChange,statuses,onDelete,onAddSubtask,onEdit,onComment}:{task:Task;onChange:(task:Task)=>void;statuses:TaskStatus[];onDelete?:(id:string)=>void;onAddSubtask?:(id:string,title:string)=>void;onEdit?:(task:Task)=>void;onComment?:(id:string)=>void}) {
  const [subtasksOpen,setSubtasksOpen]=useState(false)
  const defaults = [{code:'TODO',name:'To do',category:'NOT_STARTED' as const,color:'#87909E',position:0},{code:'IN_PROGRESS',name:'In progress',category:'ACTIVE' as const,color:'#3086E8',position:1},{code:'BLOCKED',name:'Blocked',category:'ACTIVE' as const,color:'#E57E2A',position:2},{code:'DONE',name:'Done',category:'DONE' as const,color:'#32A86D',position:3}]
  const choices = task.work_list ? (task.available_statuses || defaults) : Array.from(new Map([...defaults,...statuses.map(status=>({code:status.name,name:status.name,category:status.category||'ACTIVE',color:status.color,position:status.position}))].map(option=>[option.code,option])).values())
  const current = choices.find(option=>option.code===task.status)
  const complete = current?.category==='DONE'||current?.category==='CLOSED'||!!task.completed_at
  const next = complete ? choices.find(option=>option.category==='NOT_STARTED') : choices.find(option=>option.category==='DONE'||option.category==='CLOSED')
  return <div className="task-row-tree"><article className="home-row"><button className={`task-check ${complete?'done':''}`} aria-label={`Toggle ${task.title} complete`} disabled={!task.assignee_ids?.length || !next} onClick={()=>next&&onChange({...task,status:next.code})}>{complete?<Check size={14}/>:null}</button>{!!task.subtasks?.length&&<button className="subtask-toggle" aria-label={`${subtasksOpen?'Hide':'Show'} subtasks for ${task.title}`} aria-expanded={subtasksOpen} onClick={()=>setSubtasksOpen(open=>!open)}>{subtasksOpen?'⌄':'›'} {task.subtasks.length}</button>}<div className="task-copy"><b>{task.title}</b>{task.description&&<p>{task.description}</p>}<small>{task.task_type&&task.task_type!=='TASK'?statusName(task.task_type):''}{task.time_estimate_minutes?` · ${task.time_estimate_minutes} min`:''}{task.due_at?` · Due ${new Date(task.due_at).toLocaleDateString()}`:''}{task.dependency_ids?.length?` · Depends on ${task.dependency_ids.length} task(s)`:''}</small>{!!task.tags?.length&&<div className="task-tags">{task.tags.map(tag=><span key={tag}>{tag}</span>)}</div>}{!!task.checklist?.length&&<div className="task-checklist">{task.checklist.map((item,index)=><label key={`${item.text}-${index}`}><input type="checkbox" checked={item.done} onChange={()=>onChange({...task,checklist:task.checklist?.map((entry,i)=>i===index?{...entry,done:!entry.done}:entry)})}/>{item.text}</label>)}</div>}</div><TaskStatusPicker requiresAssignee={!task.assignee_ids?.length} label={`Status for ${task.title}`} value={task.status} options={choices} onChange={value=>onChange({...task,status:value})} blocked={Boolean(task.is_blocked || task.is_waiting_buffer)}/><span className={`priority ${task.priority.toLowerCase()}`}>{task.priority}</span><button onClick={()=>onEdit?.(task)}>Edit</button><button onClick={()=>onAddSubtask?.(task.id,'')}><Plus size={14}/> Subtask</button>{onComment&&<button onClick={()=>onComment(task.id)}>Comment</button>}{onDelete&&<button onClick={()=>onDelete(task.id)}>Archive</button>}</article>{subtasksOpen&&!!task.subtasks?.length&&<div className="task-subtasks" aria-label={`Subtasks of ${task.title}`}>{task.subtasks.map(subtask=><TaskRow key={subtask.id} task={subtask} statuses={statuses} onChange={onChange} onDelete={onDelete} onAddSubtask={onAddSubtask} onEdit={onEdit} onComment={onComment}/>)}</div>}</div>
}
function boardLaneCode(status:string,name?:string){const value=(name||status).trim().toLowerCase();if(status==='BLOCKED'||value==='blocked')return 'BLOCKED';if(status==='TODO'||value==='to do')return 'TODO';if(status==='ASSIGNED'||value==='assigned')return 'ASSIGNED';if(status==='IN_PROGRESS'||value==='in progress')return 'IN_PROGRESS';if(status==='DEPLOYED'||value==='deployed')return 'DEPLOYED';if(status==='TESTING'||value==='testing')return 'TESTING';if(status==='DONE'||value==='done'||value==='complete'||value==='completed')return 'DONE';return null}
function statusName(status:string){return ({TODO:'To do',ASSIGNED:'Assigned',IN_PROGRESS:'In Progress',DEPLOYED:'Deployed',TESTING:'Testing',BLOCKED:'Blocked',DONE:'Done'} as Record<string,string>)[status]||status}
function Empty({title,text}:{title:string;text:string}) { return <div className="home-empty"><div aria-hidden="true">✓</div><b>{title}</b><p>{text}</p></div> }
