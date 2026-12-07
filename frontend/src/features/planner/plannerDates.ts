export const dateParts=(time:Date,zone:string) => Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(time).map(part=>[part.type,part.value]))
export function localFormTime(instant:string,zone:string) {
  const parts=dateParts(new Date(instant),zone)
  return [parts.year,parts.month,parts.day].join('-')+'T'+parts.hour+':'+parts.minute
}
export function shiftDay(day:string,days:number) {
  const date=new Date(day+'T12:00:00Z')
  date.setUTCDate(date.getUTCDate()+days)
  return date.toISOString().slice(0,10)
}
export function monday(day:string) {return shiftDay(day,-((new Date(day+'T12:00:00Z').getUTCDay()+6)%7))}
export const longDay=(day:string)=>new Intl.DateTimeFormat(undefined,{weekday:'long',month:'long',day:'numeric',timeZone:'UTC'}).format(new Date(day+'T12:00:00Z'))
export const shortDay=(day:string)=>new Intl.DateTimeFormat(undefined,{weekday:'short',month:'short',day:'numeric',timeZone:'UTC'}).format(new Date(day+'T12:00:00Z'))
export const clock=(value:string,zone:string)=>new Intl.DateTimeFormat(undefined,{hour:'numeric',minute:'2-digit',timeZone:zone}).format(new Date(value))
export const dueLabel=(value:string,zone:string)=>new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZone:zone}).format(new Date(value))
export const duration=(minutes:number)=>minutes>=60?Math.floor(minutes/60)+'h'+(minutes%60?' '+minutes%60+'m':''):minutes+'m'
