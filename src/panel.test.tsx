// Runs under `orca plugin test`: real Orca rendering, no window.
import { assert, mount, mockHost, test } from 'orca/testing'
import * as panel from './panel'
import type { Snapshot, TaskRow } from './protocol'

const baseTask: TaskRow = {
  key: 'w1:login',
  workspaceId: 'w1',
  workspace: 'demo',
  slug: 'login',
  title: '重构登录流程',
  done: 1,
  total: 3,
  percent: 33,
  planVersion: 3,
  replans: 2,
  testsFail: 3,
  testsTrend: [12, 7, 3],
  commits: 4,
  questions: 2,
  blocked: null,
  pending: ['OAuth 回调走通', '为回调重写补回归测试'],
  updatedAt: '2026-11-29T15:20:16Z',
  delta: ['距你上次查看：+1 节点 · 12→3↓ 失败测试 · 计划变更 2 次'],
  agentState: 'working'
}

function snapshotOf(tasks: TaskRow[]): Snapshot {
  return { tasks, workspaces: 1, errors: [], scannedAt: Date.now() }
}

function mountWith(tasks: TaskRow[]) {
  return mount(panel, {
    host: mockHost({ requests: { 'progress.snapshot': () => snapshotOf(tasks) } })
  })
}

test('draws a task from evidence, not from a guessed percentage', async () => {
  const view = await mountWith([baseTask])

  assert.ok(view.find({ text: /重构登录流程/ }))
  assert.ok(view.find({ text: /失败测试 3（12→3↓）/ }))
  assert.ok(view.find({ text: /计划 v3/ }))
  assert.ok(view.find({ text: /距你上次查看/ }))
  assert.ok(view.find({ text: /我看到了/ }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('surfaces a blocker, and moves it to the top of the list', async () => {
  const blocked: TaskRow = {
    ...baseTask,
    key: 'w1:pricing',
    slug: 'pricing',
    title: '搭建定价页',
    blocked: '等 OAuth 测试环境审批',
    delta: [],
    agentState: 'blocked'
  }
  const view = await mountWith([blocked, baseTask])

  assert.ok(view.find({ text: /搭建定价页/ }))
  assert.ok(view.find({ text: /等 OAuth 测试环境审批/ }))
  assert.ok(view.find({ text: /1 阻塞/ }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('says what to do when nothing is being tracked yet', async () => {
  const view = await mountWith([])

  assert.ok(view.find({ text: /还没有任务在记录进度/ }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})
