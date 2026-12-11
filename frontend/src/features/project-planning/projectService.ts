import { http } from '../../core/api/http'

export type LinkedTaskShareRecipient={id:string;name:string;shared:boolean}
export type SharedLinkedTask={id:string;title:string;description:string;status:string;priority:string;due_at:string|null;workspace_name:string}
export type ProjectRole='ADMIN'|'MANAGER'|'MEMBER'|'VIEWER'
export type ProjectStatus='DRAFT'|'ACTIVE'|'ON_HOLD'|'COMPLETE'
export type Project={id:string;space_id:string;root_folder_id:string;owner_membership_id:string;name:string;slug:string;description:string;goals:string;success_criteria:string;status:ProjectStatus;start_date:string|null;target_end_date:string|null;effective_role:ProjectRole;capabilities:string[];archived_at:string|null}
export type ProjectTask={id:string;title:string;description:string;status:string;priority:'URGENT'|'HIGH'|'NORMAL'|'LOW';home_list_id:string;parent_task_id:string|null;assignee_user_ids:string[];assignees:{id:string;name:string}[];estimate_minutes:number|null;deadline_at:string|null;progress_percent:number;etag:string;can_edit:boolean;can_update_status:boolean}
export type SpaceOption={id:string;name:string;can_create:boolean}
export type ListOption={id:string;name:string;can_create_task?:boolean;statuses:{code:string;name:string;category:string;color?:string}[]}
export type Grant={membership_id:string;role:Exclude<ProjectRole,'ADMIN'>}
export type Options={lists:ListOption[];members:{membership_id:string;user_id:string;name:string;role:ProjectRole}[];grant_candidates:{membership_id:string;name:string}[]}
export type WbsRow={id:string;kind:'PHASE'|'LIST'|'TASK';title:string;parent_id:string|null;has_visible_children:boolean;task_id?:string}
export type Page<T>={results:T[];next_cursor:string|null}
export type ProjectTaskReference={id:string;title:string;status:string;workspace_id:string;workspace_name:string;shared_read_only?:boolean;can_share?:boolean}
const wrap='/project-planning/'
const path=(id:string)=>wrap+'projects/'+id+'/'
const opts=(workspace:string,etag?:string,key?:string)=>({headers:{'X-Workspace-ID':workspace,...(etag?{'If-Match':etag}:{}),...(key?{'Idempotency-Key':key}:{})}})
const params=(values:Record<string,string|undefined>)=>Object.fromEntries(Object.entries(values).filter(([,v])=>Boolean(v)))
const timed=<T>(data:T,etag:unknown)=>({data,etag:typeof etag==='string'?etag:''})
export const projectApi={
 context:async(w:string)=>(await http.get(wrap+'context/',opts(w))).data as {spaces:SpaceOption[]},
 projects:async(w:string,filters:Record<string,string|undefined>)=>(await http.get(wrap+'projects/',{...opts(w),params:params(filters)})).data as Page<Project>,
 async taskDestinations(w:string):Promise<Project[]> {
  const projects:Project[]=[]
  const visited=new Set<string>()
  let cursor:string|undefined
  do {
   const page=await projectApi.projects(w,{cursor})
   projects.push(...page.results.filter(project=>!project.archived_at&&project.capabilities.includes('manage_plan')))
   cursor=page.next_cursor||undefined
   if(cursor&&visited.has(cursor))throw new Error('Project pagination could not finish.')
   if(cursor)visited.add(cursor)
  } while(cursor)
  return projects
 },
 async browseProjects(w:string, includeArchived=false):Promise<Project[]> {
  const projects=new Map<string,Project>()
  const visited=new Set<string>()
  let cursor:string|undefined
  do {
   const page=await projectApi.projects(w,{archived:includeArchived?'include':'exclude',cursor})
   for(const project of page.results)projects.set(project.id,project)
   cursor=page.next_cursor||undefined
   if(cursor&&visited.has(cursor))throw new Error('Project pagination did not advance.')
   if(cursor)visited.add(cursor)
  } while(cursor)
  return [...projects.values()]
 },
 project:async(w:string,p:string)=>{const r=await http.get(path(p),opts(w));return timed(r.data as Project,r.headers.etag)},
 createProject:async(w:string,data:object,key:string)=>(await http.post(wrap+'projects/',data,opts(w,undefined,key))).data as Project,
 patchProject:async(w:string,p:string,data:object,etag:string)=>(await http.patch(path(p),data,opts(w,etag))).data as Project,
 lifecycle:async(w:string,p:string,archived:boolean,etag:string,key:string)=>(await http.post(path(p)+(archived?'restore/':'archive/'),{},opts(w,etag,key))).data as Project,
 transferOwner:async(w:string,p:string,member:string,etag:string,key:string)=>(await http.post(path(p)+'transfer-owner/',{new_owner_membership_id:member},opts(w,etag,key))).data as Project,
 createLinkedTask:async(w:string,p:string,dest:string,task:import('../home/homeService').TaskCreatePayload,files:File[])=>{
  const payload=files.length?new FormData():task
  if(payload instanceof FormData){payload.append('task',JSON.stringify(task));files.forEach(file=>payload.append('attachments',file))}
  return (await http.post(path(p)+'tasks/compose/',payload,{params:{destination_workspace:dest},headers:{'X-Workspace-ID':w,...(files.length?{'Content-Type':'multipart/form-data'}:{})}})).data as import('../home/homeService').Task
 },
 references:async(w:string,p:string,cursor?:string)=>(await http.get(path(p)+'tasks/references/',{...opts(w),params:params({cursor})})).data as Page<ProjectTaskReference>,
 options:async(w:string,p:string)=>(await http.get(path(p)+'options/',opts(w))).data as Options,
 tasks:async(w:string,p:string,filters:Record<string,string|undefined>)=>(await http.get(path(p)+'tasks/',{...opts(w),params:params(filters)})).data as Page<ProjectTask>,
 task:async(w:string,p:string,t:string)=>(await http.get(path(p)+'tasks/'+t+'/',opts(w))).data as ProjectTask,
 createTask:async(w:string,p:string,data:object,key:string)=>(await http.post(path(p)+'tasks/',data,opts(w,undefined,key))).data as ProjectTask,
 sharedLinkedTask:async(w:string,p:string,t:string)=>(await http.get(path(p)+'tasks/references/'+t+'/',opts(w))).data as SharedLinkedTask,
 linkedTaskSharing:async(w:string,p:string,t:string)=>(await http.get(path(p)+'tasks/references/'+t+'/sharing/',opts(w))).data as {recipients:LinkedTaskShareRecipient[]},
 saveLinkedTaskSharing:async(w:string,p:string,t:string,recipients:string[])=>(await http.put(path(p)+'tasks/references/'+t+'/sharing/',{recipients},opts(w))).data as {recipients:LinkedTaskShareRecipient[]},
 patchTask:async(w:string,p:string,t:ProjectTask,data:object)=>(await http.patch(path(p)+'tasks/'+t.id+'/',data,opts(w,t.etag))).data as ProjectTask,
 grants:async(w:string,p:string)=>(await http.get(path(p)+'grants/',opts(w))).data as Page<Grant>,
 grant:async(w:string,p:string,member:string,role:Grant['role']|'',etag:string)=>role?http.put(path(p)+'grants/'+member+'/',{role},opts(w,etag)):http.delete(path(p)+'grants/'+member+'/',opts(w,etag)),
 wbs:async(w:string,p:string,parent?:WbsRow,cursor?:string)=>{const r=await http.get(path(p)+'wbs/',{...opts(w),params:params({parent_id:parent?.id,parent_kind:parent?.kind,cursor})});return timed(r.data as Page<WbsRow>,r.headers.etag)},
 node:async(w:string,p:string,data:object,etag:string,key:string)=>(await http.post(path(p)+'wbs/nodes/',data,opts(w,etag,key))).data as WbsRow,
 move:async(w:string,p:string,data:object,etag:string,key:string)=>(await http.post(path(p)+'wbs/move/',data,opts(w,etag,key))).data as WbsRow,
}
