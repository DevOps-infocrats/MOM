import { useEffect, useState } from 'react'

export const palettes = {
  violet: { name: 'Violet', base: '#5841c9', strong: '#4531a8', soft: '#efebff', ink: '#3d2996' },
  blue: { name: 'Blue', base: '#1c57b8', strong: '#164694', soft: '#e8f0ff', ink: '#193f88' },
  teal: { name: 'Teal', base: '#087568', strong: '#056052', soft: '#e2f5f0', ink: '#065e54' },
  rose: { name: 'Rose', base: '#ad345b', strong: '#902849', soft: '#faeaf0', ink: '#862049' },
} as const

export type PersonalPreferences = {
  theme: 'system'|'light'|'dark'
  accent: keyof typeof palettes
  sidebarCollapsed: boolean
  teamLayout: 'tree'|'list'
  notificationDot: boolean
}
export const defaultPreferences: PersonalPreferences = {
  theme: 'system', accent: 'violet', sidebarCollapsed: false, teamLayout: 'tree', notificationDot: true,
}

function read(key: string | undefined): PersonalPreferences {
  if (!key) return defaultPreferences
  try {
    const saved = JSON.parse(localStorage.getItem(key)||'null') as Partial<PersonalPreferences>|null
    if (!saved) {
      const previousTheme = localStorage.getItem('home-theme')
      return {
        ...defaultPreferences,
        theme: previousTheme==='light'||previousTheme==='dark'?previousTheme:'system',
        sidebarCollapsed: localStorage.getItem('home-sidebar-collapsed')==='true',
      }
    }
    return {
      theme: saved.theme==='light'||saved.theme==='dark'?saved.theme:'system',
      accent: saved.accent&&Object.prototype.hasOwnProperty.call(palettes,saved.accent)?saved.accent:'violet',
      sidebarCollapsed: saved.sidebarCollapsed===true,
      teamLayout: saved.teamLayout==='list'?'list':'tree',
      notificationDot: saved.notificationDot!==false,
    }
  } catch {
    return defaultPreferences
  }
}

export function usePersonalPreferences(userId: string|undefined) {
  const key=userId?'workboard.personal.'+userId:undefined
  const [saved,setSaved]=useState<{key?:string;value:PersonalPreferences}>(()=>({key,value:read(key)}))
  const preferences=saved.key===key?saved.value:read(key)
  const [systemDark,setSystemDark]=useState(()=>window.matchMedia?.('(prefers-color-scheme: dark)').matches??false)
  useEffect(()=>{
    const media=window.matchMedia?.('(prefers-color-scheme: dark)')
    if(!media)return
    const update=()=>setSystemDark(media.matches)
    media.addEventListener('change',update)
    update()
    return ()=>media.removeEventListener('change',update)
  },[])
  const update=(patch:Partial<PersonalPreferences>)=>{
    const value={...preferences,...patch}
    setSaved({key,value})
    if(key)try{localStorage.setItem(key,JSON.stringify(value))}catch{/* Preferences still apply until reload. */}
  }
  return {preferences,update,darkMode:preferences.theme==='dark'||preferences.theme==='system'&&systemDark}
}
