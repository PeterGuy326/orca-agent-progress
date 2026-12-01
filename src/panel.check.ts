// Check fixtures: `orca plugin check` renders each scenario, and `orca plugin shot --scenario`
// turns one into a PNG. They run against a stand-in host, never the real panel.
import { defineCheck } from 'orca/testing'
import type { Snapshot, TaskRow } from './protocol'

const blocked: TaskRow = {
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
  blocked: '等 OAuth 测试环境审批',
  pending: ['OAuth 回调走通，本地回放返回 200', '为回调重写补回归测试（含失败分支）'],
  deliverables: [
    { kind: 'pr', label: 'PR 512', value: 'https://github.com/PeterGuy326/orca-agent-progress/pull/512' },
    { kind: 'commit', label: '3f2a91c', value: 'https://github.com/PeterGuy326/orca-agent-progress/commit/3f2a91c' }
  ],
  decisions: [
    { text: '确认：OAuth 生产凭证是否由你来配', state: 'pending', at: '2026-11-29T15:20:00Z' }
  ],
  updatedAt: '2026-11-29T15:20:16Z',
  delta: ['距你上次查看：+1 节点 · 失败测试 12→3↓ · 计划变更 2 次'],
  agentState: 'blocked'
}

const running: TaskRow = {
  ...blocked,
  key: 'w1:pricing',
  slug: 'pricing',
  title: '搭建定价页',
  done: 2,
  total: 4,
  percent: 50,
  planVersion: 1,
  replans: 0,
  testsFail: 0,
  testsTrend: [5, 2, 0],
  commits: 7,
  questions: 0,
  blocked: null,
  pending: ['支付回调接入', '三档价格截图核对'],
  deliverables: [
    { kind: 'image', label: '定价页预览', value: 'assets/deliverables/preview.png' },
    { kind: 'commit', label: '88be102', value: 'https://github.com/PeterGuy326/orca-agent-progress/commit/88be102' }
  ],
  decisions: [],
  delta: ['距你上次查看：+2 节点 · 失败测试 2→0↓ · +5 commit'],
  agentState: 'working'
}

function snapshot(tasks: TaskRow[]): Snapshot {
  return { tasks, workspaces: 1, errors: [], scannedAt: Date.UTC(2026, 10, 29, 15, 21) }
}

export default defineCheck({
  populated: {
    requests: { 'progress.snapshot': () => snapshot([blocked, running]) }
  },
  empty: {
    requests: { 'progress.snapshot': () => snapshot([]) }
  }
})
