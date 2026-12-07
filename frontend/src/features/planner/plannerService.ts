import { http } from '../../core/api/http'
import type { Task } from '../home/homeService'

export type Interval={starts_at:string;ends_at:string}
export type WorkBlock=Interval & {id:string;kind:'TASK'|'FOCUS';task_id:string|null;title:string;version:number;cancelled:boolean;unavailable:boolean;conflict?:boolean}
export type PlannerDay={date:string;time_off:boolean;work_start:string|null;work_end:string|null;capacity_minutes:number;free_minutes:number;planned_minutes:number;meeting_minutes:number;free_slots:Interval[];meetings:(Interval&{id:string;title:string})[];blocks:WorkBlock[]}
export type Agenda={time_zone:string;today:string;days:PlannerDay[]}
export type PlanTask={id:string;title:string;due_at:string|null;priority:string;readiness:string;timing:'OVERDUE'|'DUE_SOON'|'LATER';estimate_minutes:number|null;planned_minutes:number;remaining_minutes:number|null;pinned:boolean}
export type Queue={tasks:PlanTask[];limited:boolean}
type BlockValues={task_id?:string;label?:string;local_start:string;duration_minutes:number;client_request_id?:string;version?:number}
const options=(workspace:string)=>({headers:{'X-Workspace-ID':workspace}})
export const plannerApi={
 agenda:async(workspace:string,date:string,days:number)=>(await http.get('/planner/agenda/',{...options(workspace),params:{from:date,days}})).data as Agenda,
 queue:async(workspace:string)=>(await http.get('/planner/queue/',options(workspace))).data as Queue,
 create:async(workspace:string,data:BlockValues)=>(await http.post('/planner/blocks/',data,options(workspace))).data as WorkBlock,
 edit:async(workspace:string,id:string,data:BlockValues)=>(await http.patch('/planner/blocks/'+id+'/',data,options(workspace))).data as WorkBlock,
 cancel:async(workspace:string,id:string,version:number)=>(await http.post('/planner/blocks/'+id+'/cancel/',{version},options(workspace))).data as WorkBlock,
 pin:async(workspace:string,id:string,enabled:boolean)=>enabled?http.put('/planner/priorities/'+id+'/',{},options(workspace)):http.delete('/planner/priorities/'+id+'/',options(workspace)),
 task:async(workspace:string,id:string)=>(await http.get('/home/tasks/'+id+'/',options(workspace))).data as Task,
}
