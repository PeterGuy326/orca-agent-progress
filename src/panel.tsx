// No build step: Orca strips the types, compiles the JSX and resolves local imports when it loads.
// The panel only draws what the worker read; it never estimates progress itself.
import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  EmptyState,
  Input,
  Heading,
  Image,
  Progress,
  Row,
  Spinner,
  Stack,
  Text,
  host,
  plugin,
  read,
  set
} from 'orca'
import type { Decision, Deliverable, Snapshot, TaskRow } from './protocol'

const snapshot = atom<Snapshot | null>(null)
const loading = atom(true)
const failure = atom<string | null>(null)
const busy = atom<string | null>(null)
const rootDraft = atom('')

let refreshing = false

async function refresh(): Promise<void> {
  if (refreshing) {
    return
  }
  refreshing = true
  try {
    const next = await plugin.request('progress.snapshot', {}, { timeoutMs: 20000 })
    set(snapshot, next)
    set(failure, null)
  } catch (error) {
    set(failure, error instanceof Error ? error.message : String(error))
  } finally {
    set(loading, false)
    refreshing = false
  }
}

async function openExternal(url: string): Promise<void> {
  if (!/^https?:\/\//.test(url)) {
    return
  }
  await host.call('shell.openExternal', { url })
}

async function decide(task: TaskRow, decision: Decision, approved: boolean): Promise<void> {
  set(busy, task.key)
  try {
    await plugin.request('progress.decide', { key: task.key, text: decision.text, approved })
    await refresh()
  } finally {
    set(busy, null)
  }
}

async function markSeen(task: TaskRow): Promise<void> {
  set(busy, task.key)
  try {
    await plugin.request('progress.markSeen', { key: task.key })
    await refresh()
  } finally {
    set(busy, null)
  }
}

async function addRoot(path: string): Promise<void> {
  const trimmed = path.trim()
  if (!trimmed) {
    return
  }
  await plugin.request('progress.addRoot', { path: trimmed })
  set(rootDraft, '')
  await refresh()
}

export function setup(): void {
  void refresh()
  // Agents change state far more often than tasks change evidence, so this only re-asks.
  plugin.on('progress.agentsChanged', () => void refresh())
  if (typeof setInterval === 'function') {
    const timer = setInterval(() => void refresh(), 5000)
    if (typeof timer === 'object' && 'unref' in timer) {
      ;(timer as { unref: () => void }).unref()
    }
  }
}

export default function Panel() {
  const data = read(snapshot)
  const error = read(failure)
  const isBusy = read(busy)

  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Heading>进度</Heading>
        <Row gap="xs">
          {data && data.tasks.some((task) => task.blocked) ? (
            <Badge tone="warning">{data.tasks.filter((task) => task.blocked).length} 阻塞</Badge>
          ) : null}
          {data ? <Badge tone="neutral">{data.tasks.length} 任务</Badge> : null}
          <Button variant="ghost" size="sm" icon="refresh" onPress={() => void refresh()}>
            刷新
          </Button>
        </Row>
      </Row>

      {error ? (
        <Callout tone="danger" title="读不到进度">
          <Text size="sm">{error}</Text>
        </Callout>
      ) : null}

      {read(loading) && !data ? (
        <Row gap="sm" align="center">
          <Spinner label="正在扫描工作区" />
          <Text size="sm" muted>
            正在扫描工作区
          </Text>
        </Row>
      ) : null}

      {data && data.tasks.length === 0 ? (
        <Stack gap="sm">
          <EmptyState
            title="还没有任务在记录进度"
            description="先在工作区里跑 cli/progress init，再让 agent 每完成一个可验收节点打一次点；这里就会出现节点、失败测试趋势和计划变更。"
            icon="gauge"
          />
          <Text size="xs" muted>
            如果这个 host 上看不到你的工作区（比如 agent 跑在 WSL 里），把工作区路径贴进来：
          </Text>
          <Input
            label="工作区路径"
            placeholder="\\\\wsl.localhost\\Ubuntu-22.04\\home\\you\\project"
            value={read(rootDraft)}
            onChange={(value) => set(rootDraft, value)}
            onSubmit={(value) => void addRoot(value)}
          />
          <Button variant="outline" size="sm" icon="add" onPress={() => void addRoot(read(rootDraft))}>
            加入这个路径
          </Button>
        </Stack>
      ) : null}

      {data?.tasks.map((task) => (
        <TaskCard key={task.key} task={task} busy={isBusy === task.key} />
      ))}

      {data && data.errors.length > 0 ? (
        <Text size="xs" muted>
          {data.errors.length} 个状态文件读失败：{data.errors[0]}
        </Text>
      ) : null}
    </Stack>
  )
}

function TaskCard({ task, busy }: { task: TaskRow; busy: boolean }) {
  const trend = trendText(task)
  return (
    <Box direction="column" gap="xs" padding="sm" border radius="md" background="card">
      <Row justify="between" align="center">
        <Box direction="row" grow shrink>
          <Text weight="semibold">{task.title}</Text>
        </Box>
        <Row gap="xs">
          {task.blocked ? <Badge tone="warning">阻塞</Badge> : null}
          {task.replans > 0 ? <Badge tone="accent">⟳{task.replans}</Badge> : null}
          <Badge tone={task.total > 0 && task.done === task.total ? 'success' : 'neutral'}>
            {task.done}/{task.total}
          </Badge>
        </Row>
      </Row>

      <Progress label={`${task.title} 节点`} labelHidden value={task.percent} />

      <Text size="xs" muted>
        {metaLine(task, trend)}
      </Text>

      {task.blocked ? (
        <Callout tone="warning" title="等你处理">
          <Text size="sm">{task.blocked}</Text>
        </Callout>
      ) : null}

      {task.pending.map((text) => (
        <Text key={text} size="xs" muted>
          ○ {text}
        </Text>
      ))}

      {task.delta.map((line) => (
        <Text key={line} size="xs" tone={line.includes('计划变更') ? 'warning' : undefined}>
          {line}
        </Text>
      ))}

      {(task.decisions ?? [])
        .filter((decision) => decision.state === 'pending')
        .map((decision) => (
          <Box key={decision.text} direction="column" gap="xs" padding="sm" radius="sm" background="warning">
            <Text size="sm" weight="medium">
              {`需要你决定：${decision.text}`}
            </Text>
            <Row gap="xs">
              <Button
                size="sm"
                variant="solid"
                tone="success"
                disabled={busy}
                onPress={() => void decide(task, decision, true)}
              >
                同意
              </Button>
              <Button
                size="sm"
                variant="outline"
                tone="danger"
                disabled={busy}
                onPress={() => void decide(task, decision, false)}
              >
                驳回
              </Button>
            </Row>
          </Box>
        ))}

      <Evidence items={task.deliverables ?? []} />

      <Row justify="between" align="center">
        <Text size="xs" muted>
          {task.agentState ? agentLabel(task.agentState) : '状态未知'}
        </Text>
        <Button
          variant="ghost"
          size="sm"
          icon="check"
          disabled={busy}
          onPress={() => void markSeen(task)}
        >
          {busy ? '标记中…' : '我看到了'}
        </Button>
      </Row>
    </Box>
  )
}

const CLI_LABEL: Record<Deliverable['kind'], string> = {
  image: '图',
  pr: 'PR',
  commit: 'commit',
  link: '链接'
}

function Evidence({ items }: { items: Deliverable[] }) {
  const images = items.filter((item) => item.kind === 'image').slice(0, 2)
  const others = items.filter((item) => item.kind !== 'image').slice(0, 4)
  if (images.length === 0 && others.length === 0) {
    return null
  }
  return (
    <Stack gap="xs">
      {images.map((item) => (
        <Box key={item.value} direction="column" gap="none">
          <Image src={item.value} alt={item.label} size="full" fit="contain" rounded />
          <Text size="xs" muted>
            {item.label}
          </Text>
        </Box>
      ))}
      {others.length > 0 ? (
        <Box direction="row" gap="xs" wrap>
          {others.map((item) =>
            /^https?:\/\//.test(item.value) ? (
              <Button
                key={item.value}
                size="sm"
                variant="ghost"
                icon={item.kind === 'pr' ? 'branch' : item.kind === 'commit' ? 'file' : 'open-external'}
                onPress={() => void openExternal(item.value)}
              >
                {item.kind === 'commit' ? item.label : item.kind === 'pr' ? item.label : `链接 ${item.label}`}
              </Button>
            ) : (
              <Text key={item.value} size="xs" muted>
                {`${CLI_LABEL[item.kind]} ${item.label}`}
              </Text>
            )
          )}
        </Box>
      ) : null}
    </Stack>
  )
}

function agentLabel(state: NonNullable<TaskRow['agentState']>): string {
  switch (state) {
    case 'working':
      return 'agent 正在工作'
    case 'blocked':
      return 'agent 在等你'
    case 'waiting':
      return 'agent 在等后台任务'
    case 'done':
      return '这一轮做完了'
    default:
      return '状态未知'
  }
}

/** One node, so a screen reader and the panel's own tests read the same sentence. */
function metaLine(task: TaskRow, trend: string): string {
  const parts: string[] = [task.workspace, `计划 v${task.planVersion}`]
  if (trend) {
    parts.push(trend)
  }
  if (task.commits > 0) {
    parts.push(`+${task.commits} commit`)
  }
  if (task.questions > 0) {
    parts.push(`未决 ${task.questions}`)
  }
  return parts.join(' · ')
}

/** The failing-test trend is the one signal that stays honest when the plan is rewritten. */
function trendText(task: TaskRow): string {
  if (task.testsFail === null) {
    return ''
  }
  const values = task.testsTrend
  if (values.length < 2 || values[0] === values[values.length - 1]) {
    return `失败测试 ${task.testsFail}`
  }
  const from = values[0]
  const to = values[values.length - 1]
  return `失败测试 ${task.testsFail}（${from}→${to}${to < from ? '↓' : '↑'}）`
}
