import { expect, it } from 'vitest'
import type { WorkspaceMember } from '../../workspaces/workspaceService'
import { reportingManagerIds } from './taskAssignees'

it('finds only active reporting ancestors, even on a cyclic chain',()=>{
  const person=(id:string,manager_id?:string,state:WorkspaceMember['state']='ACTIVE'):WorkspaceMember=>({
    id:'membership-'+id,workspace_id:'workspace',user_id:id,email:id+'@example.test',full_name:id,role:'MEMBER',state,manager_id,joined_at:'',
  })
  const members=[person('actor','direct'),person('direct','skip'),person('skip','actor'),person('report','actor')]
  expect([...reportingManagerIds(members,'actor')]).toEqual(['direct','skip'])
  expect([...reportingManagerIds([...members.slice(0,2),person('skip','actor','SUSPENDED')],'actor')]).toEqual(['direct'])
})
