import { useEffect, useRef, useState } from 'react'
import { chatApi, chatSocketUrl } from './chatService'

export type ChatSubscription = {kind:'room'|'task';id:string}
export type ChatSocketEvent = {type:string;room_id?:string;task_id?:string;message?:unknown;user_id?:string;name?:string;online?:boolean;kind?:'room'|'task';id?:string}
export type ChatSocketController = {connected:boolean;send:(payload:Record<string,unknown>)=>void}

export function useChatSocket(workspaceId:string, subscriptions:ChatSubscription[], onEvent:(event:ChatSocketEvent)=>void, enabled=true):ChatSocketController {
  const [connected,setConnected]=useState(false)
  const callback=useRef(onEvent)
  const subscriptionRef=useRef(subscriptions)
  const socketRef=useRef<WebSocket|null>(null)
  const subscribedRef=useRef<Map<string,ChatSubscription>>(new Map())
  const serialized=JSON.stringify(subscriptions)
  useEffect(()=>{callback.current=onEvent},[onEvent])
  useEffect(()=>{subscriptionRef.current=subscriptions},[serialized])
  useEffect(()=>{
    if(!workspaceId||!enabled){setConnected(false);return}
    let alive=true, retryTimer=0, delay=800
    const connect=async()=>{
      try{
        const {ticket}=await chatApi.socketTicket()
        if(!alive)return
        const socket=new WebSocket(chatSocketUrl())
        socketRef.current=socket
        subscribedRef.current.clear()
        socket.onopen=()=>socket.send(JSON.stringify({type:'auth',ticket}))
        socket.onmessage=event=>{
          let payload:ChatSocketEvent
          try{payload=JSON.parse(String(event.data))}catch{return}
          if(payload.type==='authenticated'){
            setConnected(true);delay=800
            subscriptionRef.current.forEach(item=>{
              socket.send(JSON.stringify({type:'subscribe',kind:item.kind,id:item.id}))
              subscribedRef.current.set(`${item.kind}:${item.id}`,item)
            })
            return
          }
          callback.current(payload)
        }
        socket.onerror=()=>setConnected(false)
        socket.onclose=()=>{
          if(socketRef.current===socket)socketRef.current=null
          setConnected(false)
          if(alive){retryTimer=window.setTimeout(()=>{delay=Math.min(delay*2,15000);void connect()},delay)}
        }
      }catch{
        if(alive){setConnected(false);retryTimer=window.setTimeout(()=>{delay=Math.min(delay*2,15000);void connect()},delay)}
      }
    }
    void connect()
    return ()=>{alive=false;window.clearTimeout(retryTimer);socketRef.current?.close();socketRef.current=null;subscribedRef.current.clear();setConnected(false)}
  },[workspaceId,enabled])
  useEffect(()=>{
    const socket=socketRef.current
    if(!connected||socket?.readyState!==WebSocket.OPEN)return
    const next=new Map(subscriptions.map(item=>[`${item.kind}:${item.id}`,item]))
    subscribedRef.current.forEach((item,key)=>{
      if(!next.has(key))socket.send(JSON.stringify({type:'unsubscribe',kind:item.kind,id:item.id}))
    })
    next.forEach((item,key)=>{
      if(!subscribedRef.current.has(key))socket.send(JSON.stringify({type:'subscribe',kind:item.kind,id:item.id}))
    })
    subscribedRef.current=next
  },[serialized,connected])
  const send = (payload:Record<string,unknown>) => {
    const socket=socketRef.current
    if(socket?.readyState===WebSocket.OPEN)socket.send(JSON.stringify(payload))
  }
  return {connected,send}
}
