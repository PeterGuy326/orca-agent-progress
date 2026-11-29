// The worker reads what the CLI wrote: no Orca window, no guessed numbers.
import { assert, test } from 'orca/testing'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
// @ts-expect-error -- the worker is plain JavaScript on purpose: Orca loads it as-is.
import activate from '../worker/main.mjs'

type State = Record<string, unknown>

async function workspaceWith(state: State): Promise<{ root: string, file: string }> {
  const root = await mkdtemp(join(tmpdir(), 'agent-progress-'))
  const dir = join(root, '.progress', 'tasks')
  await mkdir(dir, { recursive: true })
  const file = join(dir, `${String(state.slug)}.json`)
  await writeFile(file, JSON.stringify(state, null, 2), 'utf8')
  return { root, file }
}

/** Just enough of `orca` for the worker: a workspace list, settings, and the panel surface. */
function fakeOrca(
  workspaces: { id: string, name: string, path: string }[],
  settings: Record<string, unknown> = {}
) {
  const handlers = new Map<string, (input: unknown) => unknown>()
  const posted: { event: string, payload: unknown }[] = []
  return {
    posted,
    handlers,
    orca: {
      api: 1,
      commands: { register: () => ({ dispose() {} }) },
      events: { on: () => ({ dispose() {} }) },
      hooks: { on: () => ({ dispose() {} }) },
      host: {
        call: async (method: string) => {
          assert.equal(method, 'workspace.list')
          return { workspaces, truncated: false }
        }
      },
      panels: {
        handle: (name: string, handler: (input: unknown) => unknown) => {
          handlers.set(name, handler)
          return { dispose() {} }
        },
        post: (event: string, payload: unknown) => posted.push({ event, payload })
      },
      storage: { get: async () => null, set: async () => {}, delete: async () => {}, keys: async () => [], onDidChange: () => ({ dispose() {} }) },
      settings: {
        get: async (key: string) => (key === 'stateDir' ? '.progress' : settings[key]),
        set: async (key: string, value: unknown) => {
          settings[key] = value
        },
        onDidChange: () => ({ dispose() {} })
      },
      secrets: { get: async () => null, set: async () => {}, delete: async () => {}, protection: async () => 'none' },
      grantedCapabilities: ['workspace:read', 'agent:read', 'settings:own'],
      log: () => {}
    }
  }
}

function state(overrides: State = {}): State {
  return {
    slug: 'login',
    title: '重构登录流程',
    created: '2026-11-29T15:14:00Z',
    updated: '2026-11-29T15:20:16Z',
    plan: [
      { id: 1, text: '入口定位', done: true, done_at: '2026-11-29T15:14:15Z' },
      { id: 2, text: 'OAuth 回调走通', done: false, done_at: null },
      { id: 3, text: '回归测试补全', done: false, done_at: null }
    ],
    plan_version: 3,
    replans: [
      { at: '2026-11-29T15:16:00Z', reason: '旧会话表要迁移', plan_size: 3 },
      { at: '2026-11-29T15:16:10Z', reason: '砍掉节点：刷新 token 单测', plan_size: 2 }
    ],
    questions: 2,
    blocked: '等 OAuth 测试环境审批',
    tests: { fail: 3, pass: 0, at: '2026-11-29T15:20:00Z' },
    commits: 0,
    git: { base: null },
    last_seen: null,
    seen_seq: 1,
    seen_replans: 0,
    history: [
      { at: '2026-11-29T15:14:15Z', fail: 12, q: 5, commits: 0, done: 1, plan_len: 3 },
      { at: '2026-11-29T15:20:16Z', fail: 3, q: 2, commits: 0, done: 1, plan_len: 3 }
    ],
    log: [],
    ...overrides
  }
}

test('reports verified milestones, the plan version and the failing-test trend', async () => {
  const { root } = await workspaceWith(state())
  try {
    const fake = fakeOrca([{ id: 'w1', name: 'demo', path: root }])
    // @ts-expect-error -- the worker does not need the full host surface in a test.
    await activate(fake.orca)
    const handler = fake.handlers.get('progress.snapshot')
    assert.ok(handler, 'worker should answer progress.snapshot')
    const snapshot = (await handler!({})) as { tasks: Record<string, unknown>[] }

    assert.equal(snapshot.tasks.length, 1)
    const task = snapshot.tasks[0]!
    assert.equal(task.done, 1)
    assert.equal(task.total, 3)
    assert.equal(task.percent, 33)
    assert.equal(task.planVersion, 3)
    assert.equal(task.replans, 2)
    assert.equal(task.testsFail, 3)
    assert.deepEqual(task.testsTrend, [12, 3])
    assert.equal(task.blocked, '等 OAuth 测试环境审批')
    assert.deepEqual(task.pending, ['OAuth 回调走通', '回归测试补全'])
    assert.equal(task.key, 'w1:login')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('the delta line names the plan changes, not just the movement', async () => {
  const { root } = await workspaceWith(state())
  try {
    const fake = fakeOrca([{ id: 'w1', name: 'demo', path: root }])
    // @ts-expect-error -- partial host, as above.
    await activate(fake.orca)
    const snapshot = (await fake.handlers.get('progress.snapshot')!({})) as {
      tasks: { delta: string[] }[]
    }
    const delta = snapshot.tasks[0]!.delta.join(' ')
    assert.match(delta, /距你上次查看/)
    assert.match(delta, /12→3↓/)
    assert.match(delta, /计划变更 2 次/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a root the person added is scanned when the host lists no workspaces', async () => {
  const { root } = await workspaceWith(state())
  try {
    const settings: Record<string, unknown> = { extraRoots: root }
    const fake = fakeOrca([], settings)
    // @ts-expect-error -- partial host, as above.
    await activate(fake.orca)
    const snapshot = (await fake.handlers.get('progress.snapshot')!({})) as {
      tasks: { slug: string }[]
      workspaces: number
    }
    assert.equal(snapshot.tasks.length, 1)
    assert.equal(snapshot.tasks[0]!.slug, 'login')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('adding a root writes it to settings, so the next scan sees it', async () => {
  const { root } = await workspaceWith(state())
  try {
    const settings: Record<string, unknown> = {}
    const fake = fakeOrca([], settings)
    // @ts-expect-error -- partial host, as above.
    await activate(fake.orca)
    await fake.handlers.get('progress.addRoot')!({ path: root })
    assert.equal(settings.extraRoots, root)
    const snapshot = (await fake.handlers.get('progress.snapshot')!({})) as { tasks: unknown[] }
    assert.equal(snapshot.tasks.length, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('marking a task seen moves its baseline instead of faking progress', async () => {
  const { root } = await workspaceWith(state())
  try {
    const fake = fakeOrca([{ id: 'w1', name: 'demo', path: root }])
    // @ts-expect-error -- partial host, as above.
    await activate(fake.orca)
    await fake.handlers.get('progress.snapshot')!({})
    const result = (await fake.handlers.get('progress.markSeen')!({ key: 'w1:login' })) as {
      ok: boolean
    }
    assert.equal(result.ok, true)

    const snapshot = (await fake.handlers.get('progress.snapshot')!({})) as {
      tasks: { delta: string[], done: number }[]
    }
    assert.equal(snapshot.tasks[0]!.done, 1, 'marking seen must not add a milestone')
    assert.match(snapshot.tasks[0]!.delta.join(' '), /无变化/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
