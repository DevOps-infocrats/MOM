import { useEffect, useRef, useState } from 'react'
import { EditorContent, useEditor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import TaskList from '@tiptap/extension-task-list'
import TaskItem from '@tiptap/extension-task-item'
import { useQueryClient } from '@tanstack/react-query'
import { homeApi, type Meeting } from '../../home/homeService'

export default function MeetingNotesEditor({meeting,workspaceId,writable}:{meeting:Meeting;workspaceId:string;writable:boolean}) {
  const qc=useQueryClient()
  const [status,setStatus]=useState('Saved')
  const [link,setLink]=useState('')
  const [linkOpen,setLinkOpen]=useState(false)
  const [linkError,setLinkError]=useState('')
  const timer=useRef<number|undefined>(undefined)
  const pending=useRef<string|null>(null)
  const active=useRef(true)
  const saving=useRef(false)
  const cacheKey=['home-meetings',workspaceId]
  async function flush() {
    if(saving.current||pending.current===null)return
    window.clearTimeout(timer.current)
    const content=pending.current
    pending.current=null
    saving.current=true
    if(active.current)setStatus('Saving…')
    const before=qc.getQueryData<Meeting[]>(cacheKey)?.find(row=>row.id===meeting.id)?.notes_rich
    qc.setQueryData<Meeting[]>(cacheKey,rows=>rows?.map(row=>row.id===meeting.id?{...row,notes_rich:content}:row))
    try {
      const saved=await homeApi.updateMeeting({id:meeting.id,notes_rich:content})
      qc.setQueryData<Meeting[]>(cacheKey,rows=>rows?.map(row=>row.id===meeting.id?{...row,notes_rich:saved.notes_rich}:row))
      if(active.current)setStatus(pending.current===null?'Saved':'Unsaved changes')
    } catch {
      qc.setQueryData<Meeting[]>(cacheKey,rows=>rows?.map(row=>row.id===meeting.id&&row.notes_rich===content?{...row,notes_rich:before}:row))
      pending.current ??=content
      if(active.current)setStatus('Not saved')
      return
    } finally { saving.current=false }
    if(pending.current!==null)void flush()
  }
  const editor=useEditor({
    extensions:[StarterKit.configure({link:{openOnClick:false}}),TaskList,TaskItem.configure({nested:true})],
    content:meeting.notes_rich||{type:'doc',content:(meeting.notes||'').split('\n').map(text=>({type:'paragraph',content:text?[{type:'text',text}]:[]}))},
    editable:writable,
    editorProps:{attributes:{role:'textbox','aria-label':'Discussion notes','aria-multiline':'true',class:'meeting-rich-content'}},
    onUpdate:({editor})=>{
      pending.current=editor.getHTML()
      queueMicrotask(()=>setStatus('Unsaved changes'))
      window.clearTimeout(timer.current)
      timer.current=window.setTimeout(()=>void flush(),700)
    },
  })
  useEffect(()=>{editor?.setEditable(writable)},[editor,writable])
  useEffect(()=>{
    active.current=true
    return ()=>{active.current=false;window.clearTimeout(timer.current);void flush()}
  },[])
  return <div className="meeting-note-editor">
    <div className="meeting-note-top"><h3>Discussion notes</h3><span role="status">{writable?status:'Read only'}{status==='Not saved'&&<button type="button" onClick={()=>void flush()}>Retry</button>}</span></div>
    {writable&&editor&&<div className="meeting-note-toolbar" aria-label="Format notes">
      <button type="button" onClick={()=>editor.chain().focus().toggleHeading({level:2}).run()}>Heading</button>
      <button type="button" onClick={()=>editor.chain().focus().toggleBold().run()}><b>Bold</b></button>
      <button type="button" onClick={()=>editor.chain().focus().toggleItalic().run()}><i>Italic</i></button>
      <button type="button" onClick={()=>editor.chain().focus().toggleBulletList().run()}>Bullets</button>
      <button type="button" onClick={()=>editor.chain().focus().toggleTaskList().run()}>Checklist</button>
      <button type="button" aria-expanded={linkOpen} onClick={()=>{setLink(editor.getAttributes('link').href||'');setLinkError('');setLinkOpen(!linkOpen)}}>Link</button>
    </div>}
    {linkOpen&&editor&&<form className="meeting-note-toolbar" onSubmit={event=>{
      event.preventDefault()
      try {
        const url=new URL(link.trim())
        if(!['http:','https:','mailto:'].includes(url.protocol))throw Error()
        const {from,to}=editor.state.selection
        if(from===to)editor.chain().focus().insertContent({type:'text',text:url.href,marks:[{type:'link',attrs:{href:url.href}}]}).run()
        else editor.chain().focus().extendMarkRange('link').setLink({href:url.href}).run()
        setLinkOpen(false)
      }catch{setLinkError('Use an https://, http://, or mailto: link.')}
    }}><label>Link URL<input autoFocus value={link} onChange={e=>setLink(e.target.value)} aria-invalid={!!linkError}/></label><button>Insert link</button>{linkError&&<span role="alert">{linkError}</span>}</form>}
    <EditorContent editor={editor}/>
  </div>
}
