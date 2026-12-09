const tagPattern = /#\[([^\]\r\n]+)\]\(task:([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})\)/gi
export type TaskTag = { start: number; end: number; id: string; title: string }
export const taskHref = (id: string, workspaceId: string) => `/workspace/my-tasks?${new URLSearchParams({view:'all',task:id,workspace:workspaceId})}`
export const taskTagText = (title: string) => '#' + title.replace(/[\r\n]+/g, ' ')

export function readTaskTags(value: string) {
  let text = '', from = 0
  const tags: TaskTag[] = []
  for (const match of value.matchAll(tagPattern)) {
    let title: string
    try { title = decodeURIComponent(match[1]) } catch { continue }
    if (!title.trim()) continue
    text += value.slice(from, match.index)
    const start = text.length
    text += taskTagText(title)
    tags.push({ start, end: text.length, id: match[2], title })
    from = match.index + match[0].length
  }
  return { text: text + value.slice(from), tags }
}

export function writeTaskTags(text: string, tags: TaskTag[]) {
  let encoded = '', from = 0
  for (const tag of [...tags].sort((a,b) => a.start - b.start)) {
    if (tag.start < from || text.slice(tag.start,tag.end) !== taskTagText(tag.title)) continue
    encoded += text.slice(from,tag.start) + `#[${encodeURIComponent(tag.title)}](task:${tag.id})`
    from = tag.end
  }
  return encoded + text.slice(from)
}

export function moveTaskTags(tags: TaskTag[], old: string, next: string): TaskTag[] {
  if (!tags.length || old === next) return tags
  let start = 0, oldEnd = old.length, newEnd = next.length
  while (start < Math.min(oldEnd,newEnd) && old[start] === next[start]) start++
  while (oldEnd > start && newEnd > start && old[oldEnd - 1] === next[newEnd - 1]) { oldEnd--; newEnd-- }
  const delta = newEnd - oldEnd
  return tags.flatMap(tag => tag.end <= start ? [tag] : tag.start >= oldEnd ? [{...tag,start:tag.start + delta,end:tag.end + delta}] : [])
}
