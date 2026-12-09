import { readTaskTags } from './taskTags'
import { useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, ArrowUpRight, Hash, Maximize2, MessageSquare, Minimize2, Minus, MoveUpLeft, Plus, Search, Users } from 'lucide-react'
import { Link } from 'react-router-dom'
import ChatConversation from './ChatConversation'
import { chatApi, type ChatRoom } from './chatService'
import { workspaceApi } from '../workspaces/workspaceService'
import './floatingChat.css'

export default function FloatingChat({ workspaceId, currentUserId }: { workspaceId: string; currentUserId: string }) {
  const [open, setOpen] = useState(false)
  const [roomId, setRoomId] = useState('')
  const [showList, setShowList] = useState(true)
  const [newChat, setNewChat] = useState(false)
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [search, setSearch] = useState('')
  const client = useQueryClient()
  const [size, setSize] = useState({ width: 390, height: 510 })
  const [expanded, setExpanded] = useState(false)
  const drag = useRef<{ id: number; x: number; y: number; width: number; height: number } | null>(null)
  const panel = useRef<HTMLElement>(null)
  const panelId = useId()
  const launcher = useRef<HTMLButtonElement>(null)
  const minimize = useRef<HTMLButtonElement>(null)
  const rooms = useQuery({
    queryKey: ['chat-rooms', workspaceId],
    queryFn: () => chatApi.rooms(),
    enabled: open,
    refetchInterval: open ? 20000 : false,
  })
  const room = rooms.data?.find(item => item.id === roomId)
  const browsing = showList || !room
  const term = search.trim().toLocaleLowerCase()
  const visibleRooms = (rooms.data || []).filter(item => (!unreadOnly || item.unread_count > 0) && item.name.toLocaleLowerCase().includes(term))
    .sort((a, b) => (b.last_message?.created_at || b.created_at).localeCompare(a.last_message?.created_at || a.created_at))
  const members = useQuery({
    queryKey: ['workspace-members', workspaceId],
    queryFn: () => workspaceApi.members(workspaceId),
    enabled: open && browsing && newChat,
  })
  const openRoom = (id: string) => { setRoomId(id); setShowList(false); setNewChat(false); setSearch('') }
  const createRoom = useMutation({
    mutationFn: (memberId: string) => chatApi.createRoom({ kind: 'DIRECT', participant_ids: [memberId] }),
    onSuccess: next => {
      client.setQueryData<ChatRoom[]>(['chat-rooms', workspaceId], old => [...(old || []).filter(item => item.id !== next.id), next])
      openRoom(next.id)
      void client.invalidateQueries({ queryKey: ['chat-rooms', workspaceId] })
    },
  })
  const visiblePeople = (members.data || []).filter(member => member.state === 'ACTIVE' && member.user_id !== currentUserId
    && (member.full_name + ' ' + member.email).toLocaleLowerCase().includes(term))
  const startChat = () => { setSearch(''); createRoom.reset(); setNewChat(true) }
  const back = () => { setShowList(true); setNewChat(false); setSearch(''); setUnreadOnly(false) }

  useLayoutEffect(() => {
    if (open) minimize.current?.focus()
  }, [open])

  function close() {
    setOpen(false)
    launcher.current?.focus()
  }

  function resize(width: number, height: number) {
    setExpanded(false)
    setSize({
      width: Math.round(Math.min(Math.max(310, window.innerWidth - 28), Math.max(310, width))),
      height: Math.round(Math.min(Math.max(340, window.innerHeight - 94), Math.max(340, height))),
    })
  }

  const panelStyle = { '--chat-width': (expanded ? 650 : size.width) + 'px', '--chat-height': (expanded ? 740 : size.height) + 'px' } as CSSProperties
  return <div className="floating-chat" onKeyDown={event => {
    if (open && event.key === 'Escape' && !event.defaultPrevented) {
      event.stopPropagation()
      close()
    }
  }}>
    <section ref={panel} style={panelStyle} id={panelId} aria-labelledby={panelId + '-title'} role="dialog" className="floating-chat-panel" hidden={!open}>
      <button type="button" className="floating-chat-resize" aria-label="Resize chat window" title="Drag to resize, or use arrow keys"
        onPointerDown={event => {
          if (event.button !== 0 || drag.current || !panel.current) return
          const { width, height } = panel.current.getBoundingClientRect()
          drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, width, height }
          event.currentTarget.setPointerCapture(event.pointerId)
        }}
        onPointerMove={event => {
          const start = drag.current
          if (start?.id === event.pointerId) resize(start.width + start.x - event.clientX, start.height + start.y - event.clientY)
        }}
        onLostPointerCapture={event => { if (drag.current?.id === event.pointerId) drag.current = null }}
        onKeyDown={event => {
          if (!panel.current || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return
          event.preventDefault()
          const { width, height } = panel.current.getBoundingClientRect()
          resize(width + (event.key === 'ArrowLeft' ? 24 : event.key === 'ArrowRight' ? -24 : 0),
            height + (event.key === 'ArrowUp' ? 24 : event.key === 'ArrowDown' ? -24 : 0))
        }}><MoveUpLeft size={13} aria-hidden="true"/></button>
      <header className="floating-chat-header">
        {(!browsing || newChat) ? <button type="button" className="floating-chat-action" onClick={back} aria-label="Back to chats" title="Back to chats"><ArrowLeft size={18}/></button>
          : <MessageSquare size={19} aria-hidden="true"/>}
        <h2 id={panelId + '-title'}>Workspace chat</h2>
        <button type="button" className="floating-chat-action floating-chat-expand" onClick={() => setExpanded(value => !value)}
          aria-label={expanded ? 'Restore chat size' : 'Expand chat window'} title={expanded ? 'Restore chat size' : 'Expand chat window'}>
          {expanded ? <Minimize2 size={17}/> : <Maximize2 size={17}/>}
        </button>
        <Link className="floating-chat-action" to={room ? '/workspace/chat?room=' + encodeURIComponent(room.id) : '/workspace/chat'} aria-label="Open full chat" title="Open full chat"><ArrowUpRight size={18}/></Link>
        <button ref={minimize} type="button" className="floating-chat-action" onClick={close} aria-label="Minimize chat" title="Minimize chat"><Minus size={20}/></button>
      </header>
      {browsing && <div className="floating-chat-inbox">
        <div className="floating-inbox-toolbar">
          <label className="floating-inbox-search"><Search size={16} aria-hidden="true"/>
            <input aria-label={newChat ? 'Search people' : 'Search chats'} placeholder={newChat ? 'Search people' : 'Search chats'} value={search} onChange={event => setSearch(event.target.value)}/>
          </label>
          {!newChat && <button type="button" className="floating-chat-new" onClick={startChat} aria-label="New chat" title="New chat"><Plus size={20}/></button>}
        </div>
        {!newChat && <div className="floating-chat-filters" aria-label="Chat filters">
          <button type="button" aria-pressed={!unreadOnly} onClick={() => setUnreadOnly(false)}>All</button>
          <button type="button" aria-pressed={unreadOnly} onClick={() => setUnreadOnly(true)}>Unread</button>
        </div>}
        <ul className="floating-inbox-list" aria-label={newChat ? 'Workspace members' : 'Conversations'}>
          {!newChat && visibleRooms.map(item => <li key={item.id}><button type="button" className="floating-inbox-row" onClick={() => openRoom(item.id)}>
            <span className="floating-inbox-avatar" aria-hidden="true">{item.kind === 'CHANNEL' ? <Hash size={18}/> : item.kind === 'GROUP' || item.kind === 'TEAM' ? <Users size={17}/> : initials(item.name)}</span>
            <span className="floating-inbox-summary"><b>{item.name}</b><small>{item.last_message?.deleted_at ? 'Message deleted' : readTaskTags(item.last_message?.body || '').text || (item.last_message?.attachments.length ? 'Attachment' : 'No messages yet')}</small></span>
            <span className="floating-inbox-meta">{item.last_message && <time dateTime={item.last_message.created_at}>{inboxTime(item.last_message.created_at)}</time>}
              {item.unread_count > 0 && <span className="floating-inbox-unread" aria-label={item.unread_count + ' unread messages'}>{item.unread_count > 99 ? '99+' : item.unread_count}</span>}</span>
          </button></li>)}
          {newChat && visiblePeople.map(member => <li key={member.user_id}><button type="button" className="floating-inbox-row" disabled={createRoom.isPending} onClick={() => createRoom.mutate(member.user_id)}>
            <span className="floating-inbox-avatar" aria-hidden="true">{initials(member.full_name || member.email)}</span>
            <span className="floating-inbox-summary"><b>{member.full_name || member.email}</b><small>{member.email}</small></span>
          </button></li>)}
        </ul>
        {newChat ? <>
          {members.isPending && <p role="status" className="floating-inbox-notice">Loading people…</p>}
          {members.isError && <p role="alert" className="floating-inbox-notice">Couldn’t load people. <button type="button" onClick={() => void members.refetch()}>Retry</button></p>}
          {members.isSuccess && !visiblePeople.length && <p className="floating-inbox-notice">No matching workspace members.</p>}
          {createRoom.isPending && <p role="status" className="floating-inbox-notice">Opening conversation…</p>}
          {createRoom.isError && <p role="alert" className="floating-inbox-notice">Couldn’t open the chat. Try again.</p>}
        </> : <>
          {rooms.isPending && <p role="status" className="floating-inbox-notice">Loading conversations…</p>}
          {rooms.isError && <p role="alert" className="floating-inbox-notice">Couldn’t load conversations. <button type="button" onClick={() => void rooms.refetch()}>Retry</button></p>}
          {rooms.isSuccess && !visibleRooms.length && <p className="floating-inbox-notice">{term ? 'No matching chats.' : unreadOnly ? 'You’re all caught up.' : 'No chats yet. Use + to start one.'}</p>}
        </>}
      </div>}
      {room && <div className="floating-chat-content" hidden={browsing}>
        <ChatConversation key={room.id} active={open && !browsing} messagingLayout compact workspaceId={workspaceId} currentUserId={currentUserId} target={{ kind: 'room', id: room.id, roomKind: room.kind }} title={room.name} members={[]}/>
      </div>}
    </section>
    <button ref={launcher} type="button" className="floating-chat-launcher" aria-expanded={open} aria-controls={panelId} aria-label={open ? 'Close chat' : 'Open chat'} title={open ? 'Close chat' : 'Open chat'} onClick={() => open ? close() : setOpen(true)}>
      {open ? <Minus size={25} aria-hidden="true"/> : <MessageSquare size={24} aria-hidden="true"/>}
    </button>
  </div>
}

function initials(name: string) {
  return name.trim().split(/\s+/).slice(0, 2).map(word => word[0]?.toUpperCase()).join('')
}
function inboxTime(value: string) {
  const date = new Date(value)
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}
