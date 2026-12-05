import ChatConversation from './ChatConversation'
import type { WorkspaceMember } from '../workspaces/workspaceService'

export default function TaskConversationPanel({ workspaceId, taskId, taskTitle, currentUserId, members, compact = false }: { workspaceId: string; taskId: string; taskTitle: string; currentUserId: string; members: WorkspaceMember[]; compact?: boolean }) {
  return <ChatConversation workspaceId={workspaceId} target={{ kind: 'task', id: taskId }} title={taskTitle} currentUserId={currentUserId} members={members} compact={compact}/>
}
