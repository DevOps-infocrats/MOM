import MockAdapter from 'axios-mock-adapter'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { http } from './http'

describe('workspace request context', () => {
  const mock = new MockAdapter(http)

  beforeEach(() => {
    localStorage.clear()
    mock.reset()
  })

  afterEach(() => mock.reset())

  it('sends the selected workspace id to tenant-scoped APIs', async () => {
    localStorage.setItem('active-workspace-id', 'workspace-42')
    mock.onGet('/home/tasks/').reply(config => [200, config.headers?.['X-Workspace-ID']])
    const response = await http.get('/home/tasks/')
    expect(response.data).toBe('workspace-42')
  })

  it('does not invent a workspace context before one is selected', async () => {
    mock.onGet('/workspaces/').reply(config => [200, config.headers?.['X-Workspace-ID'] ?? null])
    const response = await http.get('/workspaces/')
    expect(response.data).toBeNull()
  })
})
