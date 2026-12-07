import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'

export default function ProjectDialog({title,busy,close,children}:{title:string;busy:boolean;close:()=>void;children:ReactNode}) {
  const ref=useRef<HTMLDialogElement>(null)
  useLayoutEffect(()=>{
    const dialog=ref.current!
    const last=document.activeElement as HTMLElement|null
    dialog.showModal()
    return ()=>{dialog.close();last?.focus({preventScroll:true})}
  },[])
  return <dialog className="pp-dialog" ref={ref} aria-label={title} onCancel={e=>{e.preventDefault();if(!busy)close()}}>
    <header><h2>{title}</h2><button type="button" onClick={close} disabled={busy} aria-label="Close dialog"><X size={18}/></button></header>{children}
  </dialog>
}
