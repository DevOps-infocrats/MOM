import { API_BASE_URL, http } from '../../core/api/http'

export type ChatRoomKind = 'CHANNEL'|'TEAM'|'DIRECT'|'GROUP'
export type ChatReaction = {emoji:string;count:number;mine:boolean}
export type ChatAttachment = {id:string;name:string;content_type:string;size:number;download_url:string}
export type ChatMessage = {
  id:string;room?:string;task?:string;author:string;author_name:string;body:string;parent:string|null;reply_count:number
  edited_at:string|null;deleted_at:string|null;mentioned_user_ids:string[];attachments:ChatAttachment[];reactions:ChatReaction[];created_at:string
}
export type ChatRoom = {
  id:string;workspace:string;kind:ChatRoomKind;name:string;team_id:string|null;participant_ids:string[];participant_count:number;unread_count:number
  last_message:ChatMessage|null;created_at:string
}
export type ChatSearchResult = {kind:'room'|'task';room?:ChatRoom;task_id?:string;task_title?:string;message:ChatMessage}
export type ChatMentionCandidate = {user_id:string;full_name:string;email:string}
type Page<T> = {results:T[];has_more:boolean}

async function sendForm(url:string,input:{body:string;parent?:string|null;mentioned_user_ids?:string[];files?:File[];client_id?:string}) {
  const files=input.files||[]
  if(!files.length) return (await http.post<ChatMessage>(url,{body:input.body,parent:input.parent||null,mentioned_user_ids:input.mentioned_user_ids||[],client_id:input.client_id})).data
  const form=new FormData()
  form.append('body',input.body)
  if(input.parent)form.append('parent',input.parent)
  if(input.client_id)form.append('client_id',input.client_id)
  form.append('mentioned_user_ids',JSON.stringify(input.mentioned_user_ids||[]))
  files.forEach(file=>form.append('files',file))
  return (await http.post<ChatMessage>(url,form,{headers:{'Content-Type':'multipart/form-data'}})).data
}

export const chatApi = {
  rooms: async (kind?:ChatRoomKind) => (await http.get<ChatRoom[]>('/chat/rooms/',{params:kind?{kind}:undefined})).data,
  createRoom: async (input:{kind:'CHANNEL'|'DIRECT'|'GROUP';name?:string;participant_ids?:string[]}) => (await http.post<ChatRoom>('/chat/rooms/',input)).data,
  addParticipants: async (id:string,participant_ids:string[]) => (await http.post<ChatRoom>(`/chat/rooms/${id}/`,{participant_ids})).data,
  updateChannel: async (id:string,input:{name?:string;is_archived?:boolean}) => (await http.patch<ChatRoom>(`/chat/rooms/${id}/`,input)).data,
  roomMessages: async (id:string,before?:string) => (await http.get<Page<ChatMessage>>(`/chat/rooms/${id}/messages/`,{params:{limit:60,...(before?{before}:{})}})).data,
  roomMentionCandidates: async (id:string) => (await http.get<{results:ChatMentionCandidate[]}>(`/chat/rooms/${id}/mention-candidates/`)).data.results,
  sendRoomMessage: (id:string,input:{body:string;parent?:string|null;mentioned_user_ids?:string[];files?:File[];client_id?:string}) => sendForm(`/chat/rooms/${id}/messages/`,input),
  updateRoomMessage: async (id:string,body:string) => (await http.patch<ChatMessage>(`/chat/messages/${id}/`,{body})).data,
  deleteRoomMessage: async (id:string) => http.delete(`/chat/messages/${id}/`),
  reactRoomMessage: async (id:string,emoji:string) => (await http.post<ChatMessage>(`/chat/messages/${id}/reaction/`,{emoji})).data,
  markRoomRead: async (id:string) => http.post(`/chat/rooms/${id}/read/`,{}),
  taskMessages: async (id:string,before?:string) => (await http.get<Page<ChatMessage>>(`/chat/tasks/${id}/messages/`,{params:{limit:100,...(before?{before}:{})}})).data,
  taskMentionCandidates: async (id:string) => (await http.get<{results:ChatMentionCandidate[]}>(`/chat/tasks/${id}/mention-candidates/`)).data.results,
  sendTaskMessage: (id:string,input:{body:string;parent?:string|null;mentioned_user_ids?:string[];files?:File[]}) => sendForm(`/chat/tasks/${id}/messages/`,input),
  updateTaskMessage: async (id:string,body:string) => (await http.patch<ChatMessage>(`/chat/tasks/messages/${id}/`,{body})).data,
  deleteTaskMessage: async (id:string) => http.delete(`/chat/tasks/messages/${id}/`),
  reactTaskMessage: async (id:string,emoji:string) => (await http.post<ChatMessage>(`/chat/tasks/messages/${id}/reaction/`,{emoji})).data,
  markTaskRead: async (id:string) => http.post(`/chat/tasks/${id}/read/`,{}),
  search: async (q:string) => (await http.get<{results:ChatSearchResult[]}>('/chat/search/',{params:{q}})).data.results,
  socketTicket: async () => (await http.post<{ticket:string;expires_in:number}>('/chat/socket-ticket/',{})).data,
  download: async (attachment:ChatAttachment) => {
    const response=await http.get<Blob>(attachment.download_url.replace('/api/v1',''),{responseType:'blob'})
    const url=URL.createObjectURL(response.data)
    const link=document.createElement('a');link.href=url;link.download=attachment.name;link.click();URL.revokeObjectURL(url)
  },
}

export function chatSocketUrl() {
  const url=new URL('/ws/chat/',new URL(API_BASE_URL,window.location.origin))
  url.protocol=url.protocol==='https:'?'wss:':'ws:'
  return url.toString()
}
