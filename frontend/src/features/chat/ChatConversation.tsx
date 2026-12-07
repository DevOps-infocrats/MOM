import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ChangeEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AtSign, Check, Download, FileText, LoaderCircle, MessageSquare, Paperclip, Pencil, Reply, Send, Smile, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import type { WorkspaceMember } from '../workspaces/workspaceService'
import { chatApi, type ChatAttachment, type ChatMentionCandidate, type ChatMessage, type ChatRoom, type ChatRoomKind } from './chatService'
import { useChatSocket, type ChatSocketController, type ChatSocketEvent } from './useChatSocket'
import './chat.css'
import './chatMessaging.css'

type ConversationTarget = { kind: 'room'; id: string; roomKind: ChatRoomKind } | { kind: 'task'; id: string }
type Props = { workspaceId: string; target: ConversationTarget; title: string; currentUserId: string; members: WorkspaceMember[]; compact?: boolean; active?: boolean; messagingLayout?: boolean; socket?: ChatSocketController; onRegisterRealtime?: (handler: (event: ChatSocketEvent) => void) => () => void; onAddPeople?: () => void }
const emojiChoices = ['👍', '❤️', '🎉', '👀', '✅', '🙏', '😂']
const makeClientId = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`

export default function ChatConversation({ workspaceId, target, title, currentUserId, compact = false, active = true, messagingLayout = false, socket: sharedSocket, onRegisterRealtime, onAddPeople }: Props) {
  const queryClient = useQueryClient()
  const fileInput = useRef<HTMLInputElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const composer = useRef<HTMLTextAreaElement>(null)
  const mentionRange = useRef<{ start: number; end: number } | null>(null)
  const typingTimer = useRef<number | undefined>(undefined)
  const olderScroll = useRef<{height:number;top:number}|null>(null)
  const [body, setBody] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [mentionedIds, setMentionedIds] = useState<string[]>([])
  const [mentionOpen, setMentionOpen] = useState(false)
  const [mentionQuery, setMentionQuery] = useState('')
  const [activeMentionIndex, setActiveMentionIndex] = useState(0)
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [editBody, setEditBody] = useState('')
  const [emojiOpen, setEmojiOpen] = useState(false)
  const [typingName, setTypingName] = useState('')
  const [loadingOlder, setLoadingOlder] = useState(false)
  const queryKey = ['chat-messages', workspaceId, target.kind, target.id]
  const subscription = useMemo(() => [{ kind: target.kind, id: target.id } as const], [target.kind, target.id])
  const applyRealtime = useCallback((event: ChatSocketEvent) => {
    const resourceId = target.kind === 'room' ? event.room_id : event.task_id
    if (resourceId !== target.id) return
    if (event.type === 'typing' && event.user_id !== currentUserId) {
      setTypingName(event.name || 'A teammate')
      window.clearTimeout(typingTimer.current)
      typingTimer.current = window.setTimeout(() => setTypingName(''), 2200)
      return
    }
    if (!['message', 'message.updated', 'message.deleted', 'reactions.updated'].includes(event.type)) return
    const realtimeMessage = event.message as ChatMessage | undefined
    if (realtimeMessage) {
      queryClient.setQueryData(queryKey, (old: { results: ChatMessage[]; has_more: boolean } | undefined) => {
        const rows = old?.results || []
        const existing = rows.find(item => item.id === realtimeMessage.id)
        if (!existing && event.type !== 'message') return old
        const updated = existing
          ? { ...realtimeMessage, reactions: realtimeMessage.reactions?.some(reaction => reaction.mine) ? realtimeMessage.reactions : existing.reactions }
          : realtimeMessage
        const next = existing ? rows.map(item => item.id === updated.id ? updated : item) : [...rows, updated]
        next.sort((a, b) => a.created_at.localeCompare(b.created_at))
        return { results: next, has_more: old?.has_more || false }
      })
    }
    if (event.type === 'reactions.updated') {
      // Reaction serialization is actor-independent; reload once to compute this viewer's "mine" state.
      void queryClient.invalidateQueries({ queryKey })
      return
    }
    if (target.kind === 'room') {
      if (event.type === 'message' && realtimeMessage?.author !== currentUserId) void chatApi.markRoomRead(target.id).catch(() => undefined)
      void queryClient.invalidateQueries({ queryKey: ['chat-rooms', workspaceId] })
    } else if (event.type === 'message' && realtimeMessage?.author !== currentUserId) {
      void chatApi.markTaskRead(target.id).catch(() => undefined)
    }
  }, [currentUserId, queryClient, queryKey, target.id, target.kind, workspaceId])
  const ownedSocket = useChatSocket(workspaceId, subscription, applyRealtime, active && !sharedSocket)
  const socket = sharedSocket || ownedSocket
  useEffect(() => onRegisterRealtime?.(applyRealtime), [applyRealtime, onRegisterRealtime])

  const messages = useQuery({
    queryKey,
    queryFn: () => target.kind === 'room' ? chatApi.roomMessages(target.id) : chatApi.taskMessages(target.id),
    enabled: active,
    refetchInterval: !active || socket.connected ? false : 30000,
    staleTime: 2500,
  })
  const mentions = useQuery({
    queryKey: ['chat-mention-candidates', workspaceId, target.kind, target.id],
    queryFn: () => target.kind === 'room' ? chatApi.roomMentionCandidates(target.id) : chatApi.taskMentionCandidates(target.id),
    enabled: active,
    staleTime: 60000,
  })
  const mentionCandidates = mentions.data || []
  const filteredMentionCandidates = mentionCandidates.filter(candidate => `${candidate.full_name} ${candidate.email}`.toLowerCase().includes(mentionQuery.toLowerCase()))
  const rows = messages.data?.results || []

  useEffect(() => {
    if (!active) return
    if (target.kind === 'room') void chatApi.markRoomRead(target.id).then(() => {
      if (messagingLayout) queryClient.setQueryData<ChatRoom[]>(['chat-rooms', workspaceId], rooms =>
        rooms?.map(room => room.id === target.id && room.unread_count ? { ...room, unread_count: 0 } : room))
    }).catch(() => undefined)
    else void chatApi.markTaskRead(target.id).catch(() => undefined)
  }, [active, messagingLayout, queryClient, target.id, target.kind, workspaceId])

  useEffect(() => {
    const node = scroller.current
    if (!node || !active) return
    if (olderScroll.current) {
      node.scrollTop = node.scrollHeight - olderScroll.current.height + olderScroll.current.top
      olderScroll.current = null
    } else node.scrollTop = node.scrollHeight
  }, [active, rows.length, target.id])

  useEffect(() => () => window.clearTimeout(typingTimer.current), [])
  useEffect(() => { if (socket.connected && messages.data) void messages.refetch() }, [socket.connected, target.id])

  const send = useMutation({
    mutationFn: async () => {
      const input = { body: body.trim(), parent: replyTo?.id || null, mentioned_user_ids: mentionedIds, files, client_id: target.kind === 'room' ? makeClientId() : undefined }
      return target.kind === 'room' ? chatApi.sendRoomMessage(target.id, input) : chatApi.sendTaskMessage(target.id, input)
    },
    onSuccess: created => {
      queryClient.setQueryData(queryKey, (old: { results: ChatMessage[]; has_more: boolean } | undefined) => ({ results: [...(old?.results || []).filter(message => message.id !== created.id), created], has_more: old?.has_more || false }))
      if (target.kind === 'room') void queryClient.invalidateQueries({ queryKey: ['chat-rooms', workspaceId] })
      setBody(''); setFiles([]); setMentionedIds([]); setReplyTo(null); setMentionOpen(false)
    },
    onError: () => toast.error('Message was not sent. Check your connection and try again.'),
  })

  const update = useMutation({
    mutationFn: ({ id, value }: { id: string; value: string }) => target.kind === 'room' ? chatApi.updateRoomMessage(id, value) : chatApi.updateTaskMessage(id, value),
    onSuccess: updated => { setEditing(null); setEditBody(''); queryClient.setQueryData(queryKey, (old: { results: ChatMessage[]; has_more: boolean } | undefined) => ({ results: (old?.results || []).map(item => item.id === updated.id ? updated : item), has_more: old?.has_more || false })); toast.success('Message updated') },
    onError: () => toast.error('Could not update this message.'),
  })

  const remove = useMutation({
    mutationFn: (id: string) => target.kind === 'room' ? chatApi.deleteRoomMessage(id) : chatApi.deleteTaskMessage(id),
    onSuccess: (_result, id) => { queryClient.setQueryData(queryKey, (old: { results: ChatMessage[]; has_more: boolean } | undefined) => ({ results: (old?.results || []).map(item => item.id === id ? { ...item, body: 'Message deleted', deleted_at: new Date().toISOString(), attachments: [] } : item), has_more: old?.has_more || false })) },
    onError: () => toast.error('Could not delete this message.'),
  })

  const react = useMutation({
    mutationFn: ({ id, emoji }: { id: string; emoji: string }) => target.kind === 'room' ? chatApi.reactRoomMessage(id, emoji) : chatApi.reactTaskMessage(id, emoji),
    onSuccess: updated => queryClient.setQueryData(queryKey, (old: { results: ChatMessage[]; has_more: boolean } | undefined) => ({ results: (old?.results || []).map(item => item.id === updated.id ? updated : item), has_more: old?.has_more || false })),
    onError: () => toast.error('Could not update the reaction.'),
  })

  const submit = (event: FormEvent) => { event.preventDefault(); if ((body.trim() || files.length) && !send.isPending) send.mutate() }
  const insertMention = (member: ChatMentionCandidate) => {
    const name = member.full_name || member.email
    const range = mentionRange.current || { start: composer.current?.selectionStart ?? body.length, end: composer.current?.selectionStart ?? body.length }
    const token = `@${name} `
    const next = `${body.slice(0, range.start)}${token}${body.slice(range.end)}`
    const cursor = range.start + token.length
    setBody(next)
    setMentionedIds(ids => ids.includes(member.user_id) ? ids : [...ids, member.user_id])
    setMentionOpen(false)
    mentionRange.current = null
    window.requestAnimationFrame(() => { composer.current?.focus(); composer.current?.setSelectionRange(cursor, cursor) })
  }
  const onComposerChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    const value = event.target.value
    const caret = event.target.selectionStart
    setBody(value)
    type()
    const prefix = value.slice(0, caret)
    const match = prefix.match(/(?:^|\s)@([\p{L}\p{N}._-]*)$/u)
    if (match) {
      const start = caret - match[0].length + (match[0].startsWith(' ') ? 1 : 0)
      mentionRange.current = { start, end: caret }
      setMentionQuery(match[1])
      setMentionOpen(true)
      setActiveMentionIndex(0)
    } else {
      mentionRange.current = null
      setMentionOpen(false)
      setMentionQuery('')
    }
    setMentionedIds(ids => ids.filter(id => {
      const candidate = mentionCandidates.find(item => item.user_id === id)
      return !!candidate && value.includes(`@${candidate.full_name || candidate.email}`)
    }))
  }
  const onComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (mentionOpen && filteredMentionCandidates.length && event.key === 'ArrowDown') { event.preventDefault(); setActiveMentionIndex(index => (index + 1) % filteredMentionCandidates.length); return }
    if (mentionOpen && filteredMentionCandidates.length && event.key === 'ArrowUp') { event.preventDefault(); setActiveMentionIndex(index => (index - 1 + filteredMentionCandidates.length) % filteredMentionCandidates.length); return }
    if (mentionOpen && event.key === 'Escape') { event.preventDefault(); setMentionOpen(false); mentionRange.current = null; return }
    if (mentionOpen && filteredMentionCandidates.length && event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); insertMention(filteredMentionCandidates[activeMentionIndex] || filteredMentionCandidates[0]); return }
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); event.currentTarget.form?.requestSubmit() }
  }
  const type = () => socket.send({ type: 'typing', kind: target.kind, id: target.id })
  const chooseFiles = (list: FileList | null) => {
    if (!list) return
    const incoming = Array.from(list)
    const tooLarge = incoming.find(file => file.size > 25 * 1024 * 1024)
    if (tooLarge) { toast.error(`${tooLarge.name} is over the 25 MB attachment limit.`); return }
    setFiles(current => [...current, ...incoming].slice(0, 5))
  }
  const loadOlder = async () => {
    if (loadingOlder || !rows.length || !messages.data?.has_more) return
    const node = scroller.current
    if (node) olderScroll.current = { height: node.scrollHeight, top: node.scrollTop }
    setLoadingOlder(true)
    try {
      const older = target.kind === 'room' ? await chatApi.roomMessages(target.id, rows[0].created_at) : await chatApi.taskMessages(target.id, rows[0].created_at)
      queryClient.setQueryData(queryKey, (current: {results:ChatMessage[];has_more:boolean}|undefined) => {
        const known = new Set((current?.results || []).map(message => message.id))
        return { results: [...older.results.filter(message => !known.has(message.id)), ...(current?.results || [])], has_more: older.has_more }
      })
    } catch {
      olderScroll.current = null
      toast.error('Older messages could not be loaded.')
    } finally { setLoadingOlder(false) }
  }

  return <section className={`chat-conversation ${compact ? 'is-compact' : ''} ${messagingLayout ? 'chat-messaging-layout' : ''}`} aria-label={`${title} conversation`}>
    <header className="chat-conversation-header">
      <div className="chat-conversation-avatar">{target.kind === 'task' ? <MessageSquare size={18}/> : target.roomKind === 'CHANNEL' ? '#' : target.roomKind === 'TEAM' ? 'T' : title.split(/[\s,]+/).slice(0, 2).map(part => part[0]).join('').toUpperCase()}</div>
      <div className="chat-conversation-heading"><h2>{title}</h2><p>{target.kind === 'task' ? 'Task conversation · visible to people who can access this task' : target.roomKind === 'CHANNEL' ? 'Workspace channel' : target.roomKind === 'TEAM' ? 'Team room' : 'Private conversation'}</p></div>
      {onAddPeople && <button className="chat-header-action" onClick={onAddPeople}><AtSign size={14}/> Add people</button>}<span className={`chat-live-indicator ${socket.connected ? 'connected' : ''}`} title={socket.connected ? 'Live connection active' : 'Reconnecting; messages refresh automatically'}><i/>{socket.connected ? 'Live' : 'Syncing'}</span>
    </header>

    <div className="chat-message-list" ref={scroller} aria-live="polite">
      {messages.data?.has_more && <button className="chat-load-older" disabled={loadingOlder} onClick={() => void loadOlder()}>{loadingOlder ? 'Loading older messages…' : 'Load older messages'}</button>}
      {messages.isLoading && <div className="chat-state"><LoaderCircle size={19} className="chat-spin"/>Loading conversation…</div>}
      {messages.isError && <div className="chat-state" role="alert"><b>Messages could not be loaded.</b><button onClick={() => void messages.refetch()}>Retry</button></div>}
      {!messages.isLoading && !messages.isError && rows.length === 0 && <div className="chat-empty"><span><MessageSquare size={24}/></span><b>Start the conversation</b><p>Share an update, ask a question, or attach a file.</p></div>}
      {rows.map((message, index) => {
        const mine = message.author === currentUserId
        const parent = rows.find(item => item.id === message.parent)
        const date = new Date(message.created_at)
        const startsDay = messagingLayout && (index === 0 || date.toDateString() !== new Date(rows[index - 1].created_at).toDateString())
        return <Fragment key={message.id}>
          {startsDay && <div className="chat-day-divider"><time dateTime={message.created_at.slice(0, 10)}>{date.toDateString() === new Date().toDateString() ? 'Today' : date.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })}</time></div>}
          <article className={`chat-message ${mine ? 'mine' : ''} ${message.deleted_at ? 'deleted' : ''}`}>
          <span className="chat-message-avatar">{(message.author_name || 'U').split(/[\s@.]+/).filter(Boolean).slice(0, 2).map(part => part[0].toUpperCase()).join('')}</span>
          <div className="chat-message-content"><header><b>{mine ? 'You' : message.author_name}</b><time dateTime={message.created_at}>{date.toLocaleString(undefined, messagingLayout ? { hour: 'numeric', minute: '2-digit' } : { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</time>{message.edited_at && <small>edited</small>}</header>
            {parent && <button className="chat-reply-context" onClick={() => document.getElementById(`chat-message-${parent.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })}><Reply size={12}/> Replying to {parent.author_name}</button>}
            {editing === message.id ? <form className="chat-edit-form" onSubmit={event => { event.preventDefault(); if (editBody.trim()) update.mutate({ id: message.id, value: editBody.trim() }) }}><textarea aria-label="Edit message" value={editBody} onChange={event => setEditBody(event.target.value)}/><button type="submit" disabled={!editBody.trim() || update.isPending}><Check size={14}/> Save</button><button type="button" onClick={() => setEditing(null)}><X size={14}/> Cancel</button></form> : <p id={`chat-message-${message.id}`}>{message.body}</p>}
            {!!message.attachments.length && <div className="chat-attachments">{message.attachments.map(attachment => <AttachmentChip key={attachment.id} attachment={attachment}/>)}</div>}
            {!message.deleted_at && <footer className="chat-message-tools"><div className="chat-reactions">{message.reactions.map(reaction => <button key={reaction.emoji} className={reaction.mine ? 'selected' : ''} aria-label={`${reaction.emoji} reaction, ${reaction.count}`} onClick={() => react.mutate({ id: message.id, emoji: reaction.emoji })}>{reaction.emoji}<small>{reaction.count}</small></button>)}</div><div className="chat-message-actions"><details className="chat-action-menu"><summary aria-label="Add reaction" title="Add reaction"><Smile size={14}/></summary><div>{emojiChoices.map(emoji => <button type="button" key={emoji} aria-label={`React ${emoji}`} onClick={() => react.mutate({ id: message.id, emoji })}>{emoji}</button>)}</div></details><button aria-label={`Reply to ${message.author_name}`} title="Reply" onClick={() => setReplyTo(message)}><Reply size={14}/>{message.reply_count > 0 && <small>{message.reply_count}</small>}</button>{mine && <button aria-label="Edit message" title="Edit" onClick={() => { setEditing(message.id); setEditBody(message.body) }}><Pencil size={14}/></button>}{mine && <button aria-label="Delete message" title="Delete" onClick={() => remove.mutate(message.id)}><Trash2 size={14}/></button>}</div></footer>}
          </div>
          </article>
        </Fragment>
      })}
      {typingName && <div className="chat-typing"><i/><i/><i/>{typingName} is typing</div>}
    </div>

    <form className="chat-composer" onSubmit={submit}>
      {replyTo && <div className="chat-replying"><span><Reply size={13}/> Replying to <b>{replyTo.author_name}</b> · {replyTo.body.slice(0, 100)}</span><button type="button" aria-label="Cancel reply" onClick={() => setReplyTo(null)}><X size={14}/></button></div>}
      {files.length > 0 && <div className="chat-pending-files">{files.map((file, index) => <span key={`${file.name}-${index}`}><FileText size={13}/>{file.name}<button type="button" aria-label={`Remove ${file.name}`} onClick={() => setFiles(items => items.filter((_, i) => i !== index))}><X size={12}/></button></span>)}</div>}
      <textarea ref={composer} aria-label="Write a message" placeholder={target.kind === 'task' ? 'Write in this task conversation…' : `Message ${target.roomKind === 'CHANNEL' ? '#' : ''}${title}`} value={body} onChange={onComposerChange} onKeyDown={onComposerKeyDown} aria-expanded={mentionOpen} aria-controls={mentionOpen ? 'chat-mention-options' : undefined} aria-activedescendant={mentionOpen && filteredMentionCandidates[activeMentionIndex] ? `chat-mention-${filteredMentionCandidates[activeMentionIndex].user_id}` : undefined}/>
      <div className="chat-composer-footer"><div className="chat-composer-tools">{messagingLayout && <div className="chat-emoji-wrap" onKeyDown={event => {
        if (event.key === 'Escape' && emojiOpen) { event.preventDefault(); setEmojiOpen(false); composer.current?.focus() }
      }}>
        <button type="button" className="chat-emoji-trigger" aria-label="Add emoji" aria-expanded={emojiOpen} onClick={() => setEmojiOpen(value => !value)}><Smile size={17}/></button>
        {emojiOpen && <div className="chat-emoji-popover" aria-label="Message emojis">{emojiChoices.map(emoji => <button type="button" key={emoji} aria-label={emoji} onClick={() => {
          const start = composer.current?.selectionStart ?? body.length
          const end = composer.current?.selectionEnd ?? start
          setBody(value => value.slice(0, start) + emoji + value.slice(end))
          setEmojiOpen(false)
          requestAnimationFrame(() => { composer.current?.focus(); composer.current?.setSelectionRange(start + emoji.length, start + emoji.length) })
        }}>{emoji}</button>)}</div>}
      </div>}<input ref={fileInput} type="file" multiple hidden accept=".png,.jpg,.jpeg,.gif,.webp,.pdf,.txt,.csv,.doc,.docx,.xls,.xlsx,.ppt,.pptx" onChange={event => { chooseFiles(event.target.files); event.currentTarget.value = '' }}/><button type="button" title="Attach files" aria-label="Attach files" disabled={files.length >= 5} onClick={() => fileInput.current?.click()}><Paperclip size={16}/></button><div className="chat-mention-wrap"><button type="button" title="Mention a teammate" aria-label="Mention a teammate" aria-expanded={mentionOpen} onClick={() => { const caret = composer.current?.selectionStart ?? body.length; mentionRange.current = { start: caret, end: caret }; setMentionQuery(''); setMentionOpen(value => !value); setActiveMentionIndex(0) }}><AtSign size={16}/></button>{mentionOpen && <div className="chat-mention-menu" role="listbox" id="chat-mention-options" aria-label="Choose teammate to mention">{mentions.isLoading && <small className="chat-mention-state">Loading people…</small>}{mentions.isError && <small className="chat-mention-state" role="alert">People could not be loaded.</small>}{!mentions.isLoading && !mentions.isError && filteredMentionCandidates.map((candidate, index) => <button type="button" role="option" id={`chat-mention-${candidate.user_id}`} aria-selected={index === activeMentionIndex} key={candidate.user_id} onMouseDown={event => event.preventDefault()} onMouseEnter={() => setActiveMentionIndex(index)} onClick={() => insertMention(candidate)}><span>{(candidate.full_name || candidate.email).split(/[\s@.]+/).slice(0, 2).map(part => part[0]?.toUpperCase()).join('')}</span><b>{candidate.full_name || candidate.email}</b><small>{candidate.email}</small></button>)}{!mentions.isLoading && !mentions.isError && !filteredMentionCandidates.length && <small className="chat-mention-state">No people match “{mentionQuery}”.</small>}</div>}</div><small>Type @ to mention · Enter to send · Shift+Enter for a new line</small></div><button className="chat-send-button" type="submit" disabled={(!body.trim() && !files.length) || send.isPending}>{send.isPending ? <LoaderCircle size={15} className="chat-spin"/> : <Send size={15}/>} Send</button></div>
    </form>
  </section>
}

function AttachmentChip({ attachment }: { attachment: ChatAttachment }) {
  const [loading, setLoading] = useState(false)
  return <button className="chat-attachment" disabled={loading} onClick={async () => { setLoading(true); try { await chatApi.download(attachment) } catch { toast.error('Could not download this attachment.') } finally { setLoading(false) } }}><FileText size={15}/><span><b>{attachment.name}</b><small>{formatSize(attachment.size)}</small></span>{loading ? <LoaderCircle size={14} className="chat-spin"/> : <Download size={14}/>}</button>
}

function formatSize(bytes: number) { return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB` }
