import { http } from '../../core/api/http'

export type Space = { id: string; name: string; position: number; visibility?: 'WORKSPACE'|'PRIVATE'; created_by?: string|null; can_edit?: boolean; can_manage?: boolean; archived_at?: string|null }
export type SpaceAccessGrant = { user_id: string; email: string; role: 'VIEWER'|'EDITOR' }
export type ScopeVisibility = 'WORKSPACE'|'PRIVATE'|null
export type Folder = { id: string; space: string; parent: string|null; name: string; visibility?: ScopeVisibility; can_edit?: boolean; can_manage?: boolean; position: number; archived_at?: string|null }
export type WorkList = { id: string; is_project_list?: boolean; project_id?: string|null; space: string; folder: string|null; name: string; visibility?: ScopeVisibility; can_edit?: boolean; can_manage?: boolean; position: number; archived_at?: string|null }
export type ListGroup = { id: string; list: string; name: string; position: number; archived_at?: string|null }
export type StatusOption = { code: string; name: string; category: 'NOT_STARTED'|'ACTIVE'|'DONE'|'CLOSED'; color: string; position: number }
export type StatusConfig = { inherited: boolean; statuses: StatusOption[] }
type Page<T> = { results: T[] }
const rows = <T,>(value: T[]|Page<T>) => Array.isArray(value) ? value : value.results

export const hierarchyApi = {
  spaces: async (includeArchived = false) => rows<Space>((await http.get('/hierarchy/spaces/', { params: includeArchived ? { include_archived: 1 } : {} })).data),
  folders: async (includeArchived = false) => rows<Folder>((await http.get('/hierarchy/folders/', { params: includeArchived ? { include_archived: 1 } : {} })).data),
  lists: async (includeArchived = false) => rows<WorkList>((await http.get('/hierarchy/lists/', { params: includeArchived ? { include_archived: 1 } : {} })).data),
  groups: async (includeArchived = false) => rows<ListGroup>((await http.get('/hierarchy/groups/', { params: includeArchived ? { include_archived: 1 } : {} })).data),
  createSpace: async (name: string, visibility: 'WORKSPACE'|'PRIVATE' = 'WORKSPACE') => (await http.post('/hierarchy/spaces/', { name, visibility })).data as Space,
  updateSpaceVisibility: async (id: string, visibility: 'WORKSPACE'|'PRIVATE') => (await http.patch(`/hierarchy/spaces/${id}/`, { visibility })).data as Space,
  spaceAccess: async (id: string) => (await http.get(`/hierarchy/spaces/${id}/access/`)).data as SpaceAccessGrant[],
  grantSpaceAccess: async (id: string, user_id: string, role: 'VIEWER'|'EDITOR') => (await http.post(`/hierarchy/spaces/${id}/access/`, { user_id, role })).data as SpaceAccessGrant,
  revokeSpaceAccess: async (id: string, user_id: string) => http.delete(`/hierarchy/spaces/${id}/access/`, { data: { user_id } }),
  scopeAccess: async (kind: 'folders'|'lists', id: string) => (await http.get(`/hierarchy/${kind}/${id}/access/`)).data as SpaceAccessGrant[],
  grantScopeAccess: async (kind: 'folders'|'lists', id: string, user_id: string, role: 'VIEWER'|'EDITOR') => (await http.post(`/hierarchy/${kind}/${id}/access/`, { user_id, role })).data as SpaceAccessGrant,
  revokeScopeAccess: async (kind: 'folders'|'lists', id: string, user_id: string) => http.delete(`/hierarchy/${kind}/${id}/access/`, { data: { user_id } }),
  updateScopeVisibility: async (kind: 'folders'|'lists', id: string, visibility: ScopeVisibility) => (await http.patch(`/hierarchy/${kind}/${id}/`, { visibility })).data,
  createFolder: async (space: string, name: string, parent: string|null = null) => (await http.post('/hierarchy/folders/', { space, name, parent })).data as Folder,
  createList: async (space: string, name: string, folder: string|null = null) => (await http.post('/hierarchy/lists/', { space, name, folder })).data as WorkList,
  createGroup: async (list: string, name: string) => (await http.post('/hierarchy/groups/', { list, name })).data as ListGroup,
  archive: async (kind: 'spaces'|'folders'|'lists'|'groups', id: string) => http.delete(`/hierarchy/${kind}/${id}/`),
  restore: async (kind: 'spaces'|'folders'|'lists'|'groups', id: string) => http.post(`/hierarchy/${kind}/${id}/restore/`),
  rename: async (kind: 'spaces'|'folders'|'lists'|'groups', id: string, name: string) => http.patch(`/hierarchy/${kind}/${id}/`, { name }),
  reorder: async (kind: 'spaces'|'folders'|'lists'|'groups', ids: string[]) => http.post(`/hierarchy/${kind}/reorder/`, { ids }),
  statuses: async (kind: 'spaces'|'lists', id: string, workspace?: string) => (await (workspace ? http.get(`/hierarchy/${kind}/${id}/statuses/`, {headers:{'X-Workspace-ID':workspace}}) : http.get(`/hierarchy/${kind}/${id}/statuses/`))).data as StatusConfig,
  configureStatuses: async (kind: 'spaces'|'lists', id: string, data: { inherit?: boolean; statuses?: Omit<StatusOption, 'position'>[] }) => (await http.put(`/hierarchy/${kind}/${id}/statuses/`, data)).data as StatusConfig,
}
