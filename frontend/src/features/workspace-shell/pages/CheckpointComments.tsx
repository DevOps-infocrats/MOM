import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getApiError } from '../../../core/api/http'
import { homeApi, type TaskWorkItemComments } from '../../home/homeService'

export function CheckpointComments({ taskId, workspaceId, checkpointId, title }: {
  taskId: string
  workspaceId: string
  checkpointId: string
  title: string
}) {
  const [body, setBody] = useState('')
  const client = useQueryClient()
  const queryKey = ['work-item-comments', workspaceId, taskId, checkpointId]
  const comments = useQuery({
    queryKey,
    queryFn: () => homeApi.workItemComments(taskId, checkpointId, workspaceId),
    retry: false,
  })
  const post = useMutation({
    mutationFn: () => homeApi.addWorkItemComment(taskId, checkpointId, body.trim(), workspaceId),
    onSuccess: row => {
      client.setQueryData<TaskWorkItemComments>(queryKey, old => old && ({
        ...old, results: [...old.results.filter(item => item.id !== row.id), row],
      }))
      setBody('')
      void client.invalidateQueries({ queryKey })
    },
  })
  return <div id={'checkpoint-comments-' + checkpointId} className="task-checkpoint-comments" role="region" aria-label={'Comments on ' + title}>
    <h3>Checkpoint comments</h3>
    {comments.isPending ? <p role="status">Loading comments...</p>
      : comments.isError ? <p role="alert">Could not load comments. <button type="button" onClick={() => void comments.refetch()}>Retry</button></p>
      : comments.data.results.length > 0 ? <ul>{comments.data.results.map(row => <li key={row.id}>
        <div><strong>{row.author_name}</strong><time dateTime={row.created_at}>{new Date(row.created_at).toLocaleString()}</time></div>
        <p>{row.body}</p>
      </li>)}</ul> : <p>No comments yet.</p>}
    {comments.data?.can_comment && <form onSubmit={event => { event.preventDefault(); if (body.trim() && !post.isPending) post.mutate() }}>
      <textarea aria-label="Checkpoint comment" placeholder="Add a comment..." rows={2} maxLength={4000}
        value={body} disabled={post.isPending} onChange={event => setBody(event.target.value)}/>
      <button type="submit" disabled={!body.trim() || post.isPending}>{post.isPending ? 'Posting...' : 'Post comment'}</button>
      {post.isError && <p role="alert">{getApiError(post.error, 'Could not post this comment.')}</p>}
    </form>}
  </div>
}
