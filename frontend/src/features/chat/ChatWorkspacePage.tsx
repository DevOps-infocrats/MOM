import { readTaskTags } from './taskTags'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AtSign, Hash, MessageSquare, Plus, Search, Send, Users, X } from 'lucide-react'
import { useLocation, useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { workspaceApi, type WorkspaceMember, type WorkspaceRole } from '../workspaces/workspaceService'
import ChatConversation from './ChatConversation'
import { chatApi, type ChatRoom } from './chatService'
import { useChatSocket, type ChatSocketEvent } from './useChatSocket'
import './chat.css'

type Props = { workspaceId: string; currentUserId: string }
type NewChatKind = 'CHANNEL'|'DIRECT'|'GROUP'

export default function ChatWorkspacePage({ workspaceId, currentUserId }: Props) {
  const location = useLocation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const params = new URLSearchParams(location.search)
  const selectedRoomId = params.get('room') || ''
  const realtimeHandler = useRef<(event: ChatSocketEvent) => void>(() => undefined)
  const [newKind, setNewKind] = useState<NewChatKind|null>(null)
  const [newName, setNewName] = useState('')
  const [selectedPeople, setSelectedPeople] = useState<string[]>([])
  const [addingPeople, setAddingPeople] = useState(false)
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [searchMode, setSearchMode] = useState<'chats' | 'messages'>('chats')
  const [searchText, setSearchText] = useState('')
  const workspaceMembers = useQuery({ queryKey: ['workspace-members', workspaceId], queryFn: () => workspaceApi.members(workspaceId), enabled: !!workspaceId })
  const workspaceRoles = useQuery({ queryKey: ['workspace-roles', workspaceId], queryFn: () => workspaceApi.roles(workspaceId), enabled: !!workspaceId })
  const members: WorkspaceMember[] = (workspaceMembers.data || []).filter(member => member.state === 'ACTIVE')
  const rooms = useQuery({ queryKey: ['chat-rooms', workspaceId], queryFn: () => chatApi.rooms(), enabled: !!workspaceId, refetchInterval: 20000 })
  const selectedRoom = rooms.data?.find(room => room.id === selectedRoomId) || null
  const roomSubscription = useMemo(() => selectedRoom ? [{ kind: 'room' as const, id: selectedRoom.id }] : [], [selectedRoom?.id])
  const dispatchRoomEvent = useCallback((event: ChatSocketEvent) => {
    if (event.room_id === selectedRoom?.id) realtimeHandler.current(event)
  }, [selectedRoom?.id])
  const socket = useChatSocket(workspaceId, roomSubscription, dispatchRoomEvent, !!selectedRoom)
  const registerRealtimeHandler = useCallback((handler: (event: ChatSocketEvent) => void) => {
    realtimeHandler.current = handler
    return () => { if (realtimeHandler.current === handler) realtimeHandler.current = () => undefined }
  }, [])
  const search = useQuery({ queryKey: ['chat-search', workspaceId, searchText], queryFn: () => chatApi.search(searchText.trim()), enabled: searchMode === 'messages' && searchText.trim().length >= 2, staleTime: 10000 })
  const currentMembership = members.find(member => member.user_id === currentUserId)
  const channelPermission = (membership?: WorkspaceMember, roles: WorkspaceRole[] = []) => {
    if (!membership) return false
    if (membership.role === 'OWNER') return true
    const override = membership.permission_overrides?.manage_chat
    if (typeof override === 'boolean') return override
    if (membership.role === 'ADMIN') return true
    const chain: WorkspaceRole[] = []
    const seen = new Set<string>()
    let role = roles.find(item => item.id === membership.custom_role_id)
    while (role && !seen.has(role.id)) {
      seen.add(role.id)
      chain.unshift(role)
      role = role.parent ? roles.find(item => item.id === role?.parent) : undefined
    }
    return chain.reduce((allowed, item) => Object.prototype.hasOwnProperty.call(item.permissions, 'manage_chat') ? item.permissions.manage_chat === true : allowed, false)
  }
  const canCreateChannel = channelPermission(currentMembership, workspaceRoles.data)

  useEffect(() => {
    if (!rooms.data) return
    const query = new URLSearchParams(location.search)
    if (query.has('new')) return
    if (rooms.data.some(room => room.id === query.get('room'))) return
    if (rooms.data.length) query.set('room', rooms.data[0].id)
    else query.delete('room')
    navigate({ pathname: '/workspace/chat', search: query.toString() }, { replace: true })
  }, [rooms.data, location.search, navigate])

  useEffect(() => {
    const query = new URLSearchParams(location.search)
    const kind = query.get('new')
    if (kind === 'channel' || kind === 'dm') {
      setNewKind(kind === 'channel' ? 'CHANNEL' : 'DIRECT')
      query.delete('new')
      navigate({ pathname: '/workspace/chat', search: query.toString() }, { replace: true })
    }
  }, [location.search, navigate])

  const selectRoom = (roomId: string) => {
    const query = new URLSearchParams(location.search)
    query.delete('new')
    query.set('room', roomId)
    navigate({ pathname: '/workspace/chat', search: query.toString() })
  }

  const create = useMutation({
    mutationFn: () => addingPeople ? chatApi.addParticipants(selectedRoomId, selectedPeople) : chatApi.createRoom({ kind: newKind!, ...(newKind === 'CHANNEL' ? { name: newName.trim() } : { participant_ids: selectedPeople }) }),
    onSuccess: async room => {
      await queryClient.invalidateQueries({ queryKey: ['chat-rooms', workspaceId] })
      setNewKind(null); setNewName(''); setSelectedPeople([]); setAddingPeople(false); selectRoom(room.id)
      toast.success(addingPeople ? 'People added to the conversation' : newKind === 'CHANNEL' ? 'Channel created' : 'Conversation ready')
    },
    onError: () => toast.error('Could not create this conversation. Check your access and selected people.'),
  })

  const createOpen = (kind: NewChatKind) => { setAddingPeople(false); setNewKind(kind); setSelectedPeople([]); setNewName('') }
  const addToCurrentGroup = () => { setAddingPeople(true); setNewKind('GROUP'); setSelectedPeople([]); setNewName('') }
  const filteredRooms = useMemo(() => {
    const term = searchMode === 'chats' ? searchText.trim().toLocaleLowerCase() : ''
    return (rooms.data || []).filter(room => (!unreadOnly || room.unread_count > 0) && room.name.toLocaleLowerCase().includes(term))
      .sort((a, b) => (b.last_message?.created_at || b.created_at).localeCompare(a.last_message?.created_at || a.created_at))
  }, [rooms.data, unreadOnly, searchMode, searchText])
  const roomGroups = {
    channels: filteredRooms.filter(room => room.kind === 'CHANNEL'),
    teams: filteredRooms.filter(room => room.kind === 'TEAM'),
    direct: filteredRooms.filter(room => room.kind === 'DIRECT' || room.kind === 'GROUP'),
  }
  const isFiltering = unreadOnly || (searchMode === 'chats' && !!searchText.trim())
  const switchSearch = () => { setSearchText(''); setSearchMode(mode => mode === 'chats' ? 'messages' : 'chats') }

  const openSearchResult = (result: NonNullable<typeof search.data>[number]) => {
    setSearchText('')
    if (result.kind === 'room' && result.room) selectRoom(result.room.id)
    if (result.kind === 'task' && result.task_id) navigate(`/workspace/my-tasks?view=all&task=${result.task_id}`)
  }

  const roomList = (title: string, kind: 'CHANNEL'|'TEAM'|'DIRECT', list: ChatRoom[], icon: typeof Hash) => {
    const Icon = icon
    if (isFiltering && !list.length) return null
    return <section className="chat-room-group"><header><span>{title}</span>{(kind !== 'TEAM' && (kind !== 'CHANNEL' || canCreateChannel)) && <button aria-label={kind === 'CHANNEL' ? 'Create channel' : 'Start direct message'} title={kind === 'CHANNEL' ? 'Create channel' : 'Start direct message'} onClick={() => createOpen(kind === 'CHANNEL' ? 'CHANNEL' : 'DIRECT')}><Plus size={14}/></button>}</header>
      {list.map(room => <button key={room.id} className={`chat-room-link ${selectedRoomId === room.id ? 'selected' : ''}`} onClick={() => selectRoom(room.id)}><span className="chat-room-row-icon" aria-hidden="true"><Icon size={15}/></span><span className="chat-room-preview"><strong>{room.name}</strong><small>{room.last_message?.deleted_at ? 'Message deleted' : readTaskTags(room.last_message?.body || '').text || (room.last_message?.attachments.length ? 'Attachment' : 'No messages yet')}</small></span>{room.unread_count > 0 && <b aria-label={room.unread_count + ' unread messages'}>{room.unread_count > 99 ? '99+' : room.unread_count}</b>}</button>)}
      {!list.length && <small className="chat-room-empty">{kind === 'TEAM' ? 'No team rooms yet' : kind === 'CHANNEL' ? 'No channels yet' : 'No conversations yet'}</small>}
    </section>
  }

  return <div className="chat-workspace-page">
    <aside className="chat-room-sidebar">
      <header className="chat-sidebar-heading"><div><span className="chat-sidebar-icon"><MessageSquare size={17}/></span><div><h1>Chat</h1><small>{rooms.data?.length || 0} conversations</small></div></div><button aria-label="New conversation" title="New conversation" onClick={() => createOpen('DIRECT')}><Plus size={16}/></button></header>
      <label className="chat-search-field"><Search size={15}/><input aria-label={searchMode === 'chats' ? 'Search chats' : 'Search messages'} placeholder={searchMode === 'chats' ? 'Search chats' : 'Search messages'} value={searchText} onChange={event => setSearchText(event.target.value)}/></label>
      <div className="chat-inbox-controls" aria-label="Conversation filters">
        <button type="button" aria-pressed={!unreadOnly} onClick={() => setUnreadOnly(false)}>All</button>
        <button type="button" aria-pressed={unreadOnly} onClick={() => setUnreadOnly(true)}>Unread</button>
        <button type="button" aria-pressed={searchMode === 'messages'} onClick={switchSearch}>Search messages</button>
      </div>
      {searchMode === 'messages' && searchText.trim().length >= 2 && <div className="chat-search-results">{search.isLoading && <small>Searching…</small>}{search.data?.map((result, index) => <button key={`${result.kind}-${result.message.id}-${index}`} onClick={() => openSearchResult(result)}><Search size={14}/><span><b>{result.message.author_name}</b><small>{result.kind === 'task' ? `Task · ${result.task_title}` : result.room?.name}</small><p>{readTaskTags(result.message.body).text}</p></span></button>)}{!search.isLoading && !search.data?.length && <small>No matching messages</small>}</div>}
      <div className="chat-room-list" aria-label="Conversations">
        {rooms.isLoading && <div className="chat-sidebar-state">Loading conversations…</div>}
        {rooms.isError && <div className="chat-sidebar-state" role="alert">Conversations could not be loaded. <button onClick={() => void rooms.refetch()}>Retry</button></div>}
        {isFiltering && !filteredRooms.length && !rooms.isLoading && !rooms.isError && <p className="chat-sidebar-state">{searchMode === 'chats' && searchText.trim() ? 'No matching chats.' : 'No unread chats.'}</p>}
        {roomList('CHANNELS', 'CHANNEL', roomGroups.channels, Hash)}
        {roomList('TEAM ROOMS', 'TEAM', roomGroups.teams, Users)}
        {roomList('DIRECT MESSAGES', 'DIRECT', roomGroups.direct, AtSign)}
        <button className="chat-new-group-link" onClick={() => createOpen('GROUP')}><Users size={15}/> New group message</button>
      </div>
      <footer className="chat-sidebar-footer"><span className="chat-online-dot"/> Workspace chat · {members.length} members</footer>
    </aside>
    <main className="chat-workspace-main">
      {selectedRoom ? <ChatConversation key={selectedRoom.id} messagingLayout workspaceId={workspaceId} target={{ kind: 'room', id: selectedRoom.id, roomKind: selectedRoom.kind }} title={selectedRoom.name} currentUserId={currentUserId} members={members} socket={socket} onRegisterRealtime={registerRealtimeHandler} onAddPeople={selectedRoom.kind === 'GROUP' ? addToCurrentGroup : undefined}/> : <div className="chat-welcome"><span><MessageSquare size={25}/></span><h2>Welcome to workspace chat</h2><p>Start with a channel, a team room, or a private conversation.</p><button onClick={() => createOpen('DIRECT')}><Plus size={15}/> Start a conversation</button>{rooms.isError && <button onClick={() => void rooms.refetch()}>Retry loading rooms</button>}</div>}
    </main>

    {newKind && <div className="chat-modal-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) { setNewKind(null); setAddingPeople(false) } }}><section className="chat-create-dialog" role="dialog" aria-modal="true" aria-labelledby="chat-create-title"><header><div><h2 id="chat-create-title">{addingPeople ? 'Add people to conversation' : newKind === 'CHANNEL' ? 'Create a channel' : newKind === 'GROUP' ? 'Start a group message' : 'Start a direct message'}</h2><p>{newKind === 'CHANNEL' ? 'Everyone in this workspace can discover and read channels.' : 'Choose active workspace members to include.'}</p></div><button aria-label="Close dialog" onClick={() => { setNewKind(null); setAddingPeople(false) }}><X size={18}/></button></header>
      {newKind === 'CHANNEL' ? <label className="chat-create-name">Channel name<input autoFocus maxLength={100} placeholder="e.g. product-updates" value={newName} onChange={event => setNewName(event.target.value)}/></label> : <><input className="chat-member-search" aria-label="Filter members" placeholder="Search people by name or email" value={newName} onChange={event => setNewName(event.target.value)}/><div className="chat-member-picker">{members.filter(member => member.user_id !== currentUserId && !(addingPeople && selectedRoom?.participant_ids.includes(member.user_id)) && `${member.full_name} ${member.email}`.toLowerCase().includes(newName.toLowerCase())).map(member => <label key={member.user_id}><input type="checkbox" checked={selectedPeople.includes(member.user_id)} onChange={() => setSelectedPeople(current => current.includes(member.user_id) ? current.filter(id => id !== member.user_id) : [...current, member.user_id])}/><span className="chat-member-avatar">{(member.full_name || member.email).split(/[\s@.]+/).slice(0, 2).map(part => part[0]?.toUpperCase()).join('')}</span><span><b>{member.full_name || member.email}</b><small>{member.email}</small></span></label>)}{members.filter(member => member.user_id !== currentUserId && !(addingPeople && selectedRoom?.participant_ids.includes(member.user_id))).length === 0 && <small>No other active workspace members are available.</small>}</div><p className="chat-selection-hint">{selectedPeople.length} selected · {addingPeople ? 'New people will be able to see messages in this group.' : newKind === 'GROUP' ? 'Select at least two people for a group.' : 'Select one person for a direct message. Choose more to start a group.'}</p></>}
      <footer><button className="chat-cancel-button" onClick={() => { setNewKind(null); setAddingPeople(false) }}>Cancel</button><button className="chat-dialog-primary" disabled={create.isPending || (newKind === 'CHANNEL' ? !newName.trim() : !selectedPeople.length || (!addingPeople && newKind === 'GROUP' && selectedPeople.length < 2))} onClick={() => create.mutate()}><Send size={14}/>{create.isPending ? 'Saving…' : addingPeople ? 'Add people' : newKind === 'CHANNEL' ? 'Create channel' : 'Start conversation'}</button></footer>
    </section></div>}
  </div>
}
